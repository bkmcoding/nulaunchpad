package operations

import (
	"crypto/rand"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"sync"
	"time"
)

type State string

const (
	Queued    State = "queued"
	Running   State = "running"
	Succeeded State = "succeeded"
	Failed    State = "failed"
	Noop      State = "noop"
	Unknown   State = "unknown"
)

const retention = 7 * 24 * time.Hour

var (
	ErrNotFound            = errors.New("operation not found")
	ErrIdempotencyConflict = errors.New("idempotency key was used for another request")
	ErrOperationInProgress = errors.New("service already has an operation in progress")
	ErrInvalidTransition   = errors.New("invalid operation transition")
)

type Operation struct {
	ID                string     `json:"id"`
	KeyID             string     `json:"key_id"`
	ServiceID         string     `json:"service_id"`
	Action            string     `json:"action"`
	State             State      `json:"state"`
	AcceptedAt        time.Time  `json:"accepted_at"`
	StartedAt         *time.Time `json:"started_at,omitempty"`
	FinishedAt        *time.Time `json:"finished_at,omitempty"`
	ErrorCode         *string    `json:"error_code,omitempty"`
	Message           *string    `json:"message,omitempty"`
	IdempotencySHA256 string     `json:"idempotency_sha256"`
	RequestID         string     `json:"request_id,omitempty"`
	SourceIP          string     `json:"source_ip,omitempty"`
}

type fileRecord struct {
	Operations []Operation `json:"operations"`
}

type Store struct {
	mu        sync.Mutex
	path      string
	records   map[string]Operation
	idem      map[string]string
	active    map[string]string
	recovered []Operation
}

// Open loads the operation store. A running operation is durably changed to
// unknown because the agent cannot prove its outcome after a restart. Queued
// operations were never dispatched and are returned so the caller can resume
// them.
func Open(path string) (*Store, []Operation, error) {
	if path == "" {
		return nil, nil, errors.New("operation file path is required")
	}
	if !filepath.IsAbs(path) {
		return nil, nil, errors.New("operation file path must be absolute")
	}

	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, nil, fmt.Errorf("create operation directory: %w", err)
	}
	if directory, err := os.Stat(filepath.Dir(path)); err != nil {
		return nil, nil, fmt.Errorf("inspect operation directory: %w", err)
	} else if directory.Mode().Perm()&0o022 != 0 {
		return nil, nil, errors.New("operation directory must not be group or world writable")
	}

	store := &Store{
		path:    path,
		records: map[string]Operation{},
		idem:    map[string]string{},
		active:  map[string]string{},
	}

	info, err := os.Lstat(path)
	if err == nil {
		if info.Mode()&os.ModeSymlink != 0 {
			return nil, nil, errors.New("operation file must not be a symlink")
		}
		if !info.Mode().IsRegular() {
			return nil, nil, errors.New("operation file must be a regular file")
		}
		if info.Mode().Perm()&0o022 != 0 {
			return nil, nil, errors.New("operation file must not be group or world writable")
		}

		raw, readErr := os.ReadFile(path)
		if readErr != nil {
			return nil, nil, fmt.Errorf("read operation file: %w", readErr)
		}
		if len(raw) > 0 {
			var data fileRecord
			if err := json.Unmarshal(raw, &data); err != nil {
				return nil, nil, fmt.Errorf("parse operation file: %w", err)
			}
			for _, operation := range data.Operations {
				store.records[operation.ID] = operation
			}
		}
	} else if !errors.Is(err, os.ErrNotExist) {
		return nil, nil, fmt.Errorf("inspect operation file: %w", err)
	}

	now := time.Now().UTC()
	pending := make([]Operation, 0)
	for id, operation := range store.records {
		store.idem[idempotencyIndex(operation.KeyID, operation.IdempotencySHA256)] = id

		switch operation.State {
		case Running:
			message := "The agent restarted before this operation completed."
			code := "operation_interrupted"
			finished := now
			operation.State = Unknown
			operation.ErrorCode = &code
			operation.Message = &message
			operation.FinishedAt = &finished
			store.records[id] = operation
			store.recovered = append(store.recovered, operation)
		case Queued:
			pending = append(pending, operation)
			store.active[operation.ServiceID] = id
		case Succeeded, Failed, Noop, Unknown:
		default:
			message := "The recorded operation state was not recognized."
			code := "operation_interrupted"
			finished := now
			operation.State = Unknown
			operation.ErrorCode = &code
			operation.Message = &message
			operation.FinishedAt = &finished
			store.records[id] = operation
			store.recovered = append(store.recovered, operation)
		}
	}

	store.pruneLocked(now)
	if err := store.persistLocked(); err != nil {
		return nil, nil, err
	}

	return store, pending, nil
}

// Recovered returns operations that were running when the store was opened and
// were durably marked unknown. The caller can write their terminal audit rows.
func (s *Store) Recovered() []Operation {
	s.mu.Lock()
	defer s.mu.Unlock()

	return append([]Operation(nil), s.recovered...)
}

func NewID() (string, error) {
	raw := make([]byte, 16)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}

	return "op_" + hex.EncodeToString(raw), nil
}

func HashIdempotencyKey(key string) string {
	sum := sha256.Sum256([]byte(key))
	return hex.EncodeToString(sum[:])
}

func (s *Store) Lookup(keyID, idempotencyHash, serviceID, action string) (Operation, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	id, ok := s.idem[idempotencyIndex(keyID, idempotencyHash)]
	if !ok {
		return Operation{}, false, nil
	}

	operation, exists := s.records[id]
	if !exists {
		return Operation{}, false, nil
	}

	if operation.ServiceID != serviceID || operation.Action != action {
		return Operation{}, false, ErrIdempotencyConflict
	}

	return operation, true, nil
}

func (s *Store) Claim(keyID, idempotencyHash, serviceID, action, requestID, sourceIP string, now time.Time) (Operation, bool, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	index := idempotencyIndex(keyID, idempotencyHash)
	if id, ok := s.idem[index]; ok {
		operation, exists := s.records[id]
		if !exists {
			return Operation{}, false, ErrNotFound
		}
		if operation.ServiceID != serviceID || operation.Action != action {
			return Operation{}, false, ErrIdempotencyConflict
		}

		return operation, false, nil
	}

	if id, ok := s.active[serviceID]; ok {
		if operation, exists := s.records[id]; exists && !terminal(operation.State) {
			return Operation{}, false, ErrOperationInProgress
		}
		delete(s.active, serviceID)
	}

	id, err := NewID()
	if err != nil {
		return Operation{}, false, err
	}

	operation := Operation{
		ID:                id,
		KeyID:             keyID,
		ServiceID:         serviceID,
		Action:            action,
		State:             Queued,
		AcceptedAt:        now.UTC(),
		IdempotencySHA256: idempotencyHash,
		RequestID:         requestID,
		SourceIP:          sourceIP,
	}

	s.records[id] = operation
	s.idem[index] = id
	s.active[serviceID] = id
	s.pruneLocked(now)

	if err := s.persistLocked(); err != nil {
		delete(s.records, id)
		delete(s.idem, index)
		delete(s.active, serviceID)
		return Operation{}, false, err
	}

	return operation, true, nil
}

func (s *Store) Cancel(id string) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	operation, ok := s.records[id]
	if !ok {
		return ErrNotFound
	}
	if operation.State != Queued {
		return ErrInvalidTransition
	}

	delete(s.records, id)
	delete(s.idem, idempotencyIndex(operation.KeyID, operation.IdempotencySHA256))
	if s.active[operation.ServiceID] == id {
		delete(s.active, operation.ServiceID)
	}

	return s.persistLocked()
}

func (s *Store) Start(id string, now time.Time) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	operation, ok := s.records[id]
	if !ok {
		return ErrNotFound
	}
	if operation.State != Queued {
		return ErrInvalidTransition
	}

	started := now.UTC()
	operation.State = Running
	operation.StartedAt = &started
	s.records[id] = operation

	return s.persistLocked()
}

func (s *Store) Finish(id string, state State, code, message *string, now time.Time) error {
	s.mu.Lock()
	defer s.mu.Unlock()

	operation, ok := s.records[id]
	if !ok {
		return ErrNotFound
	}
	if terminal(operation.State) {
		return ErrInvalidTransition
	}
	if state != Succeeded && state != Failed && state != Noop && state != Unknown {
		return ErrInvalidTransition
	}

	finished := now.UTC()
	operation.State = state
	operation.FinishedAt = &finished
	operation.ErrorCode = code
	operation.Message = message
	s.records[id] = operation

	if s.active[operation.ServiceID] == id {
		delete(s.active, operation.ServiceID)
	}

	return s.persistLocked()
}

func (s *Store) Get(id, keyID string) (Operation, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()

	operation, ok := s.records[id]
	if !ok || operation.KeyID != keyID {
		return Operation{}, false
	}

	return operation, true
}

func (s *Store) GetAny(id string) (Operation, bool) {
	s.mu.Lock()
	defer s.mu.Unlock()

	operation, ok := s.records[id]
	return operation, ok
}

// InterruptRunning is called during graceful shutdown. Any operation that was
// already dispatching is indeterminate, so it becomes terminal unknown and is
// never re-dispatched.
func (s *Store) InterruptRunning(now time.Time) ([]Operation, error) {
	s.mu.Lock()
	defer s.mu.Unlock()

	changed := false
	interrupted := make([]Operation, 0)
	for id, operation := range s.records {
		if operation.State != Running {
			continue
		}

		message := "The agent stopped before this operation completed."
		code := "operation_interrupted"
		finished := now.UTC()
		operation.State = Unknown
		operation.ErrorCode = &code
		operation.Message = &message
		operation.FinishedAt = &finished
		s.records[id] = operation
		interrupted = append(interrupted, operation)
		if s.active[operation.ServiceID] == id {
			delete(s.active, operation.ServiceID)
		}
		changed = true
	}

	if !changed {
		return nil, nil
	}

	return interrupted, s.persistLocked()
}

func (s *Store) pruneLocked(now time.Time) {
	for id, operation := range s.records {
		if operation.FinishedAt == nil || now.Sub(*operation.FinishedAt) < retention {
			continue
		}

		delete(s.records, id)
		delete(s.idem, idempotencyIndex(operation.KeyID, operation.IdempotencySHA256))
		if s.active[operation.ServiceID] == id {
			delete(s.active, operation.ServiceID)
		}
	}
}

func (s *Store) persistLocked() error {
	records := make([]Operation, 0, len(s.records))
	for _, operation := range s.records {
		records = append(records, operation)
	}

	raw, err := json.Marshal(fileRecord{Operations: records})
	if err != nil {
		return fmt.Errorf("encode operation file: %w", err)
	}

	temp, err := os.CreateTemp(filepath.Dir(s.path), ".operations-*")
	if err != nil {
		return fmt.Errorf("create operation temp file: %w", err)
	}
	tempName := temp.Name()
	defer os.Remove(tempName)

	if err := temp.Chmod(0o600); err != nil {
		_ = temp.Close()
		return fmt.Errorf("secure operation temp file: %w", err)
	}
	if _, err := temp.Write(raw); err != nil {
		_ = temp.Close()
		return fmt.Errorf("write operation temp file: %w", err)
	}
	if err := temp.Sync(); err != nil {
		_ = temp.Close()
		return fmt.Errorf("flush operation temp file: %w", err)
	}
	if err := temp.Close(); err != nil {
		return fmt.Errorf("close operation temp file: %w", err)
	}
	if err := os.Rename(tempName, s.path); err != nil {
		return fmt.Errorf("replace operation file: %w", err)
	}
	if directory, err := os.Open(filepath.Dir(s.path)); err == nil {
		_ = directory.Sync()
		_ = directory.Close()
	}

	return nil
}

func terminal(state State) bool {
	return state == Succeeded || state == Failed || state == Noop || state == Unknown
}

func idempotencyIndex(keyID, hash string) string {
	return keyID + "\x00" + hash
}
