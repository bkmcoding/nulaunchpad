package launchd

import (
	"bytes"
	"context"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
)

const maxPlistBytes = 1 << 20

var ErrInvalidTarget = errors.New("invalid launchd target")

type Commander interface {
	Command(ctx context.Context, action, label, plist string) (stdout, stderr string, exitCode int, err error)
}

func (r ExecRunner) Command(ctx context.Context, action, label, plist string) (string, string, int, error) {
	path := r.LaunchctlPath
	if path == "" {
		path = "/bin/launchctl"
	}

	var args []string
	switch action {
	case "bootstrap":
		args = []string{"bootstrap", fmt.Sprintf("gui/%d", r.UID), plist}
	case "kickstart":
		args = []string{"kickstart", fmt.Sprintf("gui/%d/%s", r.UID, label)}
	case "bootout":
		args = []string{"bootout", fmt.Sprintf("gui/%d/%s", r.UID, label)}
	default:
		return "", "", -1, fmt.Errorf("unsupported launchd action %q", action)
	}

	command := exec.CommandContext(ctx, path, args...)
	var stdout, stderr bytes.Buffer
	command.Stdout = &stdout
	command.Stderr = &stderr

	err := command.Run()
	if err == nil {
		return stdout.String(), stderr.String(), 0, nil
	}

	var exitError *exec.ExitError
	if errors.As(err, &exitError) {
		return stdout.String(), stderr.String(), exitError.ExitCode(), nil
	}

	return stdout.String(), stderr.String(), -1, err
}

func (p Provider) Command(ctx context.Context, action, label, plist string) (string, string, int, error) {
	commander, ok := p.Runner.(Commander)
	if !ok {
		return "", "", -1, errors.New("launchd runner does not support control commands")
	}

	return commander.Command(ctx, action, label, plist)
}

// ValidateTarget enforces the launchd allowlist boundary before a control
// action. The label and plist are local configuration and are never supplied
// by a request.
func ValidateTarget(uid int, home, label, plist string) error {
	if home == "" {
		return fmt.Errorf("%w: the service user's home directory is unknown", ErrInvalidTarget)
	}
	if !labelPattern.MatchString(label) {
		return fmt.Errorf("%w: invalid label", ErrInvalidTarget)
	}
	if strings.EqualFold(label, "com.nulaunchpad.agent") {
		return fmt.Errorf("%w: the agent's own label cannot be controlled", ErrInvalidTarget)
	}
	if !filepath.IsAbs(plist) {
		return fmt.Errorf("%w: the plist path must be absolute", ErrInvalidTarget)
	}

	clean := filepath.Clean(plist)
	dir := filepath.Join(home, "Library", "LaunchAgents")
	if filepath.Dir(clean) != dir {
		return fmt.Errorf("%w: the plist must live directly under ~/Library/LaunchAgents", ErrInvalidTarget)
	}
	if filepath.Base(clean) == "com.nulaunchpad.agent.plist" {
		return fmt.Errorf("%w: the agent's own plist cannot be controlled", ErrInvalidTarget)
	}

	info, err := os.Lstat(clean)
	if err != nil {
		return fmt.Errorf("%w: the plist is not readable", ErrInvalidTarget)
	}
	if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
		return fmt.Errorf("%w: the plist must be a regular non-symlink file", ErrInvalidTarget)
	}
	if info.Mode().Perm()&0o022 != 0 {
		return fmt.Errorf("%w: the plist must not be group or world writable", ErrInvalidTarget)
	}
	if owner, ok := fileOwner(info); !ok || owner != uid {
		return fmt.Errorf("%w: the plist must be owned by the agent user", ErrInvalidTarget)
	}

	file, err := os.Open(clean)
	if err != nil {
		return fmt.Errorf("%w: the plist is not readable", ErrInvalidTarget)
	}
	defer file.Close()

	parsed, err := plistMetadata(io.LimitReader(file, maxPlistBytes+1))
	if err != nil {
		return fmt.Errorf("%w: the plist is not a readable XML property list", ErrInvalidTarget)
	}
	if parsed.label != label {
		return fmt.Errorf("%w: the plist Label does not match the configured label", ErrInvalidTarget)
	}
	if parsed.exitTimeout != nil && (*parsed.exitTimeout < 20 || *parsed.exitTimeout > 25) {
		return fmt.Errorf("%w: the plist ExitTimeOut must be between 20 and 25 seconds", ErrInvalidTarget)
	}

	return nil
}

var labelPattern = regexpMustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`)

type plistInfo struct {
	label       string
	exitTimeout *int
}

func plistMetadata(reader io.Reader) (plistInfo, error) {
	decoder := xml.NewDecoder(reader)
	var info plistInfo
	expectKey := ""

	for {
		token, err := decoder.Token()
		if errors.Is(err, io.EOF) {
			if info.label == "" {
				return plistInfo{}, errors.New("plist has no Label")
			}

			return info, nil
		}
		if err != nil {
			return plistInfo{}, err
		}

		switch value := token.(type) {
		case xml.StartElement:
			switch value.Name.Local {
			case "dict", "plist":
				continue
			case "key":
				var key string
				if err := decoder.DecodeElement(&key, &value); err != nil {
					return plistInfo{}, err
				}
				expectKey = strings.TrimSpace(key)
			case "string":
				var text string
				if err := decoder.DecodeElement(&text, &value); err != nil {
					return plistInfo{}, err
				}
				if expectKey == "Label" {
					info.label = strings.TrimSpace(text)
				}
				expectKey = ""
			case "integer":
				var text string
				if err := decoder.DecodeElement(&text, &value); err != nil {
					return plistInfo{}, err
				}
				if expectKey == "ExitTimeOut" {
					seconds, err := strconv.Atoi(strings.TrimSpace(text))
					if err != nil {
						return plistInfo{}, errors.New("plist ExitTimeOut is not an integer")
					}
					info.exitTimeout = &seconds
				}
				expectKey = ""
			}
		}
	}
}
