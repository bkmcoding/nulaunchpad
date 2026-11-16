package launchd

import (
	"os"
	"path/filepath"
	"testing"
)

func TestParseCapturedStates(t *testing.T) {
	tests := []struct {
		file     string
		exitCode int
		want     State
		loaded   bool
	}{
		{"running.txt", 0, StateRunning, true},
		{"idle.txt", 0, StateStopped, true},
		{"exit-0.txt", 0, StateStopped, true},
		{"exit-7.txt", 0, StateError, true},
		{"spawn-scheduled.txt", 0, StateStarting, true},
		{"not-found.txt", 113, StateStopped, false},
	}

	for _, test := range tests {
		t.Run(test.file, func(t *testing.T) {
			raw, err := os.ReadFile(filepath.Join("..", "..", "testdata", "launchctl", test.file))
			if err != nil {
				t.Fatal(err)
			}

			result, err := Parse(string(raw), test.exitCode)
			if err != nil {
				t.Fatalf("Parse() error = %v", err)
			}

			if result.State != test.want {
				t.Errorf("state = %q, want %q", result.State, test.want)
			}
			if result.Loaded != test.loaded {
				t.Errorf("loaded = %v, want %v", result.Loaded, test.loaded)
			}
		})
	}
}

func TestParseFailsClosed(t *testing.T) {
	tests := []string{
		"",
		"gui/501/com.example = {\n\tstate = unknown-new-state\n}\n",
		"gui/501/com.example = {\n\tstate = running\n}\n",
		"gui/501/com.example = {\n\tstate = not running\n}\n",
	}

	for _, output := range tests {
		result, err := Parse(output, 0)
		if err == nil {
			t.Errorf("Parse(%q) unexpectedly succeeded with %#v", output, result)
		}
		if result.State != StateUnknown {
			t.Errorf("Parse(%q) state = %q, want unknown", output, result.State)
		}
	}
}
