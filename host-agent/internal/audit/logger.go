package audit

import (
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"
)

type Logger struct {
	mu   sync.Mutex
	file *os.File
}

func Open(path string) (*Logger, error) {
	if path == "" {
		return nil, errors.New("audit path is required")
	}

	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, fmt.Errorf("create audit directory: %w", err)
	}
	if directory, err := os.Stat(filepath.Dir(path)); err != nil {
		return nil, fmt.Errorf("inspect audit directory: %w", err)
	} else if directory.Mode().Perm()&0o022 != 0 {
		return nil, errors.New("audit directory must not be group or world writable")
	}
	if info, err := os.Lstat(path); err == nil {
		if info.Mode()&os.ModeSymlink != 0 || !info.Mode().IsRegular() {
			return nil, errors.New("audit log must be a regular non-symlink file")
		}
		if info.Mode().Perm()&0o022 != 0 {
			return nil, errors.New("audit log must not be group or world writable")
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, fmt.Errorf("inspect audit log: %w", err)
	}

	file, err := os.OpenFile(path, os.O_CREATE|os.O_WRONLY|os.O_APPEND, 0o600)
	if err != nil {
		return nil, fmt.Errorf("open audit log: %w", err)
	}
	if err := file.Chmod(0o600); err != nil {
		_ = file.Close()
		return nil, fmt.Errorf("secure audit log: %w", err)
	}

	return &Logger{file: file}, nil
}

func (l *Logger) Close() error {
	if l == nil || l.file == nil {
		return nil
	}

	l.mu.Lock()
	defer l.mu.Unlock()

	return l.file.Close()
}

func (l *Logger) Write(event string, fields map[string]any) {
	_ = l.WriteStrict(event, fields)
}

// WriteStrict appends and fsyncs one audit record. Control dispatch is allowed
// only when this returns nil.
func (l *Logger) WriteStrict(event string, fields map[string]any) error {
	if l == nil || l.file == nil {
		return errors.New("audit log is unavailable")
	}

	record := map[string]any{
		"ts":    time.Now().UTC().Format(time.RFC3339),
		"event": event,
	}
	for key, value := range fields {
		record[key] = value
	}

	raw, err := json.Marshal(record)
	if err != nil {
		return fmt.Errorf("encode audit record: %w", err)
	}

	l.mu.Lock()
	defer l.mu.Unlock()

	if _, err := l.file.Write(append(raw, '\n')); err != nil {
		return fmt.Errorf("write audit record: %w", err)
	}
	if err := l.file.Sync(); err != nil {
		return fmt.Errorf("flush audit record: %w", err)
	}

	return nil
}
