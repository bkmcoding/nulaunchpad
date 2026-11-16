package operations

import (
	"os"
	"path/filepath"
	"testing"
	"time"
)

func TestStoreClaimsIdempotencyAndServiceLock(t *testing.T) {
	store := openTestStore(t)
	now := time.Unix(1763139200, 0).UTC()
	hash := HashIdempotencyKey("8f14e45f-ceea-4b3e-9d2a-1c6a7b8d9e0f")

	first, created, err := store.Claim("nlp-test-1", hash, "llm", "start", "request-id", "127.0.0.1", now)
	if err != nil || !created {
		t.Fatalf("first claim = %#v, created=%v, err=%v", first, created, err)
	}

	duplicate, created, err := store.Claim("nlp-test-1", hash, "llm", "start", "request-id", "127.0.0.1", now)
	if err != nil || created || duplicate.ID != first.ID {
		t.Fatalf("duplicate claim = %#v, created=%v, err=%v", duplicate, created, err)
	}

	other := HashIdempotencyKey("0f1e2d3c-4b5a-4968-8776-5a4b3c2d1e0f")
	if _, _, err := store.Claim("nlp-test-1", other, "llm", "stop", "request-id", "127.0.0.1", now); err != ErrOperationInProgress {
		t.Fatalf("service lock error = %v", err)
	}
	if _, _, err := store.Claim("nlp-test-1", hash, "other", "start", "request-id", "127.0.0.1", now); err != ErrIdempotencyConflict {
		t.Fatalf("idempotency conflict error = %v", err)
	}
}

func TestStoreMarksRunningInterruptedAndResumesQueued(t *testing.T) {
	path := filepath.Join(t.TempDir(), "operations.json")
	store, _, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Unix(1763139200, 0).UTC()

	running, _, err := store.Claim("k", HashIdempotencyKey("a"), "llm", "start", "request-id", "127.0.0.1", now)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Start(running.ID, now); err != nil {
		t.Fatal(err)
	}
	queued, _, err := store.Claim("k", HashIdempotencyKey("b"), "voice", "stop", "request-id", "127.0.0.1", now)
	if err != nil {
		t.Fatal(err)
	}

	reopened, pending, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	if len(pending) != 1 || pending[0].ID != queued.ID || pending[0].State != Queued {
		t.Fatalf("pending = %#v", pending)
	}

	interrupted, ok := reopened.GetAny(running.ID)
	if !ok || interrupted.State != Unknown || interrupted.ErrorCode == nil || *interrupted.ErrorCode != "operation_interrupted" {
		t.Fatalf("running operation after restart = %#v", interrupted)
	}

	if _, ok := reopened.Get(running.ID, "wrong-key"); ok {
		t.Fatal("operation lookup ignored the key scope")
	}
}

func TestStorePrunesExpiredTerminalOperations(t *testing.T) {
	path := filepath.Join(t.TempDir(), "operations.json")
	store, _, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Unix(1763139200, 0).UTC()
	operation, _, err := store.Claim("k", HashIdempotencyKey("a"), "llm", "start", "request-id", "127.0.0.1", now)
	if err != nil {
		t.Fatal(err)
	}
	if err := store.Finish(operation.ID, Succeeded, nil, nil, now); err != nil {
		t.Fatal(err)
	}

	reopened, _, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}
	afterRetention := now.Add(8 * 24 * time.Hour)
	if err := reopened.pruneForTest(afterRetention); err != nil {
		t.Fatal(err)
	}
	if _, ok := reopened.GetAny(operation.ID); ok {
		t.Fatal("terminal operation survived the retention window")
	}
}

func openTestStore(t *testing.T) *Store {
	t.Helper()
	store, _, err := Open(filepath.Join(t.TempDir(), "operations.json"))
	if err != nil {
		t.Fatal(err)
	}

	return store
}

func (s *Store) pruneForTest(now time.Time) error {
	s.mu.Lock()
	defer s.mu.Unlock()
	s.pruneLocked(now)

	return s.persistLocked()
}

func TestStoreRejectsUnsafeFile(t *testing.T) {
	dir := t.TempDir()
	path := filepath.Join(dir, "operations.json")
	if err := os.WriteFile(path, []byte(`{}`), 0o666); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, 0o666); err != nil {
		t.Fatal(err)
	}
	if _, _, err := Open(path); err == nil {
		t.Fatal("group/world-writable operation file was accepted")
	}
}
