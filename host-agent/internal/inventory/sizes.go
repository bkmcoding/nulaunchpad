package inventory

import (
	"context"
	"encoding/json"
	"os"
	"os/exec"
	"path/filepath"
	"time"
)

const (
	sizeCommandTimeout = 5 * time.Second
	maxSizesBytes      = 8 * 1024 * 1024
)

// CommandRunner executes one read-only command. It exists so tests never need
// the LM Studio CLI.
type CommandRunner interface {
	Output(ctx context.Context, name string, args ...string) ([]byte, error)
	CombinedOutput(ctx context.Context, name string, args ...string) ([]byte, error)
}

type ExecRunner struct{}

func (ExecRunner) Output(ctx context.Context, name string, args ...string) ([]byte, error) {
	return exec.CommandContext(ctx, name, args...).Output()
}

func (ExecRunner) CombinedOutput(ctx context.Context, name string, args ...string) ([]byte, error) {
	return exec.CommandContext(ctx, name, args...).CombinedOutput()
}

// lmsBinary resolves the LM Studio CLI path and confirms it is executable.
func (s Source) lmsBinary() (string, bool) {
	path := s.LMSPath
	if path == "" {
		home, err := os.UserHomeDir()
		if err != nil {
			return "", false
		}
		path = filepath.Join(home, ".lmstudio", "bin", "lms")
	}
	if info, err := os.Stat(path); err != nil || info.IsDir() {
		return "", false
	}

	return path, true
}

// ModelSizes reads the LM Studio CLI's local index, which is the only place
// that knows how large each downloaded model is. The server's HTTP API does
// not expose sizes. A missing CLI or unreadable index returns nil, and the
// inventory simply omits size_bytes.
func (s Source) ModelSizes(ctx context.Context) map[string]int64 {
	if s.Commands == nil {
		return nil
	}

	path, ok := s.lmsBinary()
	if !ok {
		return nil
	}

	ctx, cancel := context.WithTimeout(ctx, sizeCommandTimeout)
	defer cancel()

	output, err := s.Commands.Output(ctx, path, "ls", "--json")
	if err != nil || len(output) > maxSizesBytes {
		return nil
	}

	var entries []struct {
		ModelKey  string `json:"modelKey"`
		Indexed   string `json:"indexedModelIdentifier"`
		SizeBytes *int64 `json:"sizeBytes"`
	}
	if err := json.Unmarshal(output, &entries); err != nil {
		return nil
	}

	sizes := make(map[string]int64, len(entries))
	for _, entry := range entries {
		if entry.SizeBytes == nil || *entry.SizeBytes <= 0 {
			continue
		}
		if entry.ModelKey != "" {
			sizes[entry.ModelKey] = *entry.SizeBytes
		}
		if entry.Indexed != "" {
			sizes[entry.Indexed] = *entry.SizeBytes
		}
	}

	if len(sizes) == 0 {
		return nil
	}

	return sizes
}
