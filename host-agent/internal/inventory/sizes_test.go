package inventory

import (
	"context"
	"errors"
	"os"
	"path/filepath"
	"strings"
	"testing"
)

type fakeCommandRunner struct {
	output string
	err    error
	calls  int
	name   string
	args   []string
}

func (f *fakeCommandRunner) Output(_ context.Context, name string, args ...string) ([]byte, error) {
	f.calls++
	f.name = name
	f.args = args

	return []byte(f.output), f.err
}

func (f *fakeCommandRunner) CombinedOutput(_ context.Context, name string, args ...string) ([]byte, error) {
	f.calls++
	f.name = name
	f.args = args

	return []byte(f.output), f.err
}

func sizesFixture(t *testing.T) string {
	t.Helper()
	path := filepath.Join(t.TempDir(), "lms")
	if err := os.WriteFile(path, []byte("#!/bin/sh\n"), 0o700); err != nil {
		t.Fatal(err)
	}

	return path
}

func TestModelSizesMapsCLIEntries(t *testing.T) {
	runner := &fakeCommandRunner{output: `[
		{"modelKey":"local-llm","indexedModelIdentifier":"org/local-llm","sizeBytes":22573892384},
		{"modelKey":"local-tts","sizeBytes":0},
		{"modelKey":"no-size"}
	]`}
	source := Source{Commands: runner, LMSPath: sizesFixture(t)}

	sizes := source.ModelSizes(context.Background())

	if sizes["local-llm"] != 22573892384 || sizes["org/local-llm"] != 22573892384 {
		t.Fatalf("unexpected sizes: %#v", sizes)
	}
	if _, ok := sizes["local-tts"]; ok {
		t.Fatalf("zero-byte model should be omitted: %#v", sizes)
	}
	if runner.calls != 1 {
		t.Fatalf("expected one CLI call, got %d", runner.calls)
	}
}

func TestModelSizesSkipsUnavailableCLI(t *testing.T) {
	runner := &fakeCommandRunner{err: errors.New("missing")}
	source := Source{Commands: runner, LMSPath: sizesFixture(t)}

	if sizes := source.ModelSizes(context.Background()); sizes != nil {
		t.Fatalf("expected no sizes, got %#v", sizes)
	}

	source = Source{Commands: nil, LMSPath: sizesFixture(t)}
	if sizes := source.ModelSizes(context.Background()); sizes != nil {
		t.Fatalf("expected no sizes without a runner, got %#v", sizes)
	}
}

func TestModelSizesRejectsMalformedIndex(t *testing.T) {
	runner := &fakeCommandRunner{output: strings.Repeat("not json", 10)}
	source := Source{Commands: runner, LMSPath: sizesFixture(t)}

	if sizes := source.ModelSizes(context.Background()); sizes != nil {
		t.Fatalf("expected no sizes, got %#v", sizes)
	}
}
