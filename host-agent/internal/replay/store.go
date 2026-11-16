package replay

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"sync"
	"time"
)

const retention = 10 * time.Minute

type entry struct {
	KeyID string `json:"key_id"`
	Nonce string `json:"nonce"`
	Unix  int64  `json:"unix"`
}

type Store struct {
	mu     sync.Mutex
	path   string
	file   *os.File
	seen   map[string]time.Time
	lastGC time.Time
}

func Open(path string) (*Store, error) {
	if path == "" {
		return nil, errors.New("nonce store path is required")
	}

	seen := make(map[string]time.Time)
	file, err := os.OpenFile(path, os.O_CREATE|os.O_RDWR|os.O_APPEND, 0o600)
	if err != nil {
		return nil, fmt.Errorf("open nonce store: %w", err)
	}

	scanner := bufio.NewScanner(file)
	scanner.Buffer(make([]byte, 1024), 64*1024)

	for scanner.Scan() {
		var item entry
		if err := json.Unmarshal(scanner.Bytes(), &item); err != nil {
			continue
		}

		at := time.Unix(item.Unix, 0)
		if time.Since(at) <= retention {
			seen[item.KeyID+"\x00"+item.Nonce] = at
		}
	}

	if err := scanner.Err(); err != nil {
		_ = file.Close()

		return nil, fmt.Errorf("read nonce store: %w", err)
	}

	return &Store{
		path:   path,
		file:   file,
		seen:   seen,
		lastGC: time.Now(),
	}, nil
}

func (s *Store) Close() error {
	s.mu.Lock()
	defer s.mu.Unlock()

	if s.file == nil {
		return nil
	}

	return s.file.Close()
}

func (s *Store) Accept(keyID, nonce string, now time.Time) (bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	if s.file == nil {
		return false, errors.New("nonce store is closed")
	}

	s.prune(now)

	key := keyID + "\x00" + nonce
	if _, exists := s.seen[key]; exists {
		return false, nil
	}

	raw, err := json.Marshal(entry{KeyID: keyID, Nonce: nonce, Unix: now.Unix()})
	if err != nil {
		return false, err
	}

	if _, err := s.file.Write(append(raw, '\n')); err != nil {
		return false, fmt.Errorf("persist nonce: %w", err)
	}

	if err := s.file.Sync(); err != nil {
		return false, fmt.Errorf("sync nonce store: %w", err)
	}

	s.seen[key] = now
	return true, nil
}

func (s *Store) prune(now time.Time) {
	if now.Sub(s.lastGC) < time.Minute {
		return
	}

	for key, at := range s.seen {
		if now.Sub(at) > retention {
			delete(s.seen, key)
		}
	}

	s.lastGC = now
}
