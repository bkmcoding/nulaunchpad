package launchd

import (
	"bytes"
	"context"
	"fmt"
	"os/exec"
	"regexp"
	"strconv"
	"strings"
	"time"
)

type State string

const (
	StateRunning  State = "running"
	StateStarting State = "starting"
	StateStopping State = "stopping"
	StateStopped  State = "stopped"
	StateError    State = "error"
	StateUnknown  State = "unknown"
)

type Result struct {
	State  State
	Loaded bool
}

type Runner interface {
	Print(ctx context.Context, label string) (stdout, stderr string, exitCode int, err error)
}

type ExecRunner struct {
	UID           int
	LaunchctlPath string
}

func (r ExecRunner) Print(ctx context.Context, label string) (string, string, int, error) {
	path := r.LaunchctlPath
	if path == "" {
		path = "/bin/launchctl"
	}

	command := exec.CommandContext(ctx, path, "print", fmt.Sprintf("gui/%d/%s", r.UID, label))
	var stdout, stderr bytes.Buffer
	command.Stdout = &stdout
	command.Stderr = &stderr

	err := command.Run()
	if err == nil {
		return stdout.String(), stderr.String(), 0, nil
	}

	var exitError *exec.ExitError
	if ok := asExitError(err, &exitError); ok {
		return stdout.String(), stderr.String(), exitError.ExitCode(), nil
	}

	return stdout.String(), stderr.String(), -1, err
}

type Provider struct {
	UID    int
	Runner Runner
}

func (p Provider) Read(ctx context.Context, label string) (Result, error) {
	if p.Runner == nil {
		return Result{State: StateUnknown}, fmt.Errorf("launchd runner is not configured")
	}

	timeout := 3 * time.Second
	if deadline, ok := ctx.Deadline(); ok {
		if remaining := time.Until(deadline); remaining < timeout {
			timeout = remaining
		}
	}

	ctx, cancel := context.WithTimeout(ctx, timeout)
	defer cancel()

	stdout, stderr, exitCode, err := p.Runner.Print(ctx, label)
	if err != nil {
		return Result{State: StateUnknown}, fmt.Errorf("read launchd state: %w", err)
	}

	output := stdout + "\n" + stderr
	result, parseErr := Parse(output, exitCode)
	if parseErr != nil {
		return Result{State: StateUnknown}, parseErr
	}

	return result, nil
}

var (
	stateLine    = regexp.MustCompile(`(?m)^[ \t]*state[ \t]*=[ \t]*(.+?)[ \t]*$`)
	pidLine      = regexp.MustCompile(`(?m)^[ \t]*pid[ \t]*=[ \t]*([0-9]+)[ \t]*$`)
	exitCodeLine = regexp.MustCompile(`(?m)^[ \t]*last exit code[ \t]*=[ \t]*(.+?)[ \t]*$`)
	signalLine   = regexp.MustCompile(`(?m)^[ \t]*last terminating signal[ \t]*=[ \t]*(.+?)[ \t]*$`)
	notFoundLine = "Could not find service"
)

func Parse(output string, exitCode int) (Result, error) {
	if strings.Contains(output, notFoundLine) {
		if exitCode == 0 {
			return Result{State: StateUnknown}, fmt.Errorf("launchctl reported a missing service with exit 0")
		}

		return Result{State: StateStopped, Loaded: false}, nil
	}

	if exitCode != 0 {
		return Result{State: StateUnknown}, fmt.Errorf("launchctl exited %d without a recognizable not-found response", exitCode)
	}

	match := stateLine.FindStringSubmatch(output)
	if len(match) != 2 {
		return Result{State: StateUnknown}, fmt.Errorf("launchctl output has no state line")
	}

	rawState := strings.TrimSpace(match[1])
	loaded := true

	switch rawState {
	case "running":
		if len(pidLine.FindStringSubmatch(output)) != 2 {
			return Result{State: StateUnknown, Loaded: loaded}, fmt.Errorf("running launchd job has no pid")
		}

		return Result{State: StateRunning, Loaded: loaded}, nil
	case "waiting":
		return Result{State: StateStopped, Loaded: loaded}, nil
	case "not running":
		return parseNotRunning(output, loaded)
	case "spawn scheduled", "xpcproxy", "starting":
		return Result{State: StateStarting, Loaded: loaded}, nil
	case "exiting":
		return Result{State: StateStopping, Loaded: loaded}, nil
	case "throttled":
		return Result{State: StateError, Loaded: loaded}, nil
	default:
		return Result{State: StateUnknown, Loaded: loaded}, fmt.Errorf("unrecognized launchd state %q", rawState)
	}
}

func parseNotRunning(output string, loaded bool) (Result, error) {
	if signal := signalLine.FindStringSubmatch(output); len(signal) == 2 && strings.TrimSpace(signal[1]) != "" && strings.TrimSpace(signal[1]) != "0" {
		return Result{State: StateError, Loaded: loaded}, nil
	}

	exit := exitCodeLine.FindStringSubmatch(output)
	if len(exit) != 2 {
		return Result{State: StateUnknown, Loaded: loaded}, fmt.Errorf("not-running launchd job has no last exit code")
	}

	raw := strings.TrimSpace(exit[1])
	if raw == "(never exited)" {
		return Result{State: StateStopped, Loaded: loaded}, nil
	}

	code, err := strconv.Atoi(raw)
	if err != nil {
		return Result{State: StateUnknown, Loaded: loaded}, fmt.Errorf("invalid launchd last exit code %q", raw)
	}

	if code == 0 {
		return Result{State: StateStopped, Loaded: loaded}, nil
	}

	return Result{State: StateError, Loaded: loaded}, nil
}

// asExitError exists so the package's parsing tests can use a tiny fake
// runner while production still has a single exit-code path.
func asExitError(err error, target **exec.ExitError) bool {
	exitError, ok := err.(*exec.ExitError)
	if ok {
		*target = exitError
	}

	return ok
}
