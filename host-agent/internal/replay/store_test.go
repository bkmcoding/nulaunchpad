package replay

import (
	"path/filepath"
	"testing"
	"time"
)

func TestNonceSurvivesRestart(t *testing.T) {
	path := filepath.Join(t.TempDir(), "nonces.jsonl")
	now := time.Now().UTC().Truncate(time.Second)

	store, err := Open(path)
	if err != nil {
		t.Fatal(err)
	}

	accepted, err := store.Accept("nlp-test-1", "nonce-one", now)
	if err != nil || !accepted {
		t.Fatalf("first Accept() = %v, %v; want true, nil", accepted, err)
	}
	if err := store.Close(); err != nil {
		t.Fatal(err)
	}

	store, err = Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer store.Close()

	accepted, err = store.Accept("nlp-test-1", "nonce-one", now)
	if err != nil {
		t.Fatal(err)
	}
	if accepted {
		t.Fatal("reopened store accepted a replayed nonce")
	}

	accepted, err = store.Accept("nlp-test-1", "nonce-two", now)
	if err != nil || !accepted {
		t.Fatalf("new nonce Accept() = %v, %v; want true, nil", accepted, err)
	}
}
