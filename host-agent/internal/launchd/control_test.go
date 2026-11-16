package launchd

import (
	"os"
	"path/filepath"
	"testing"
)

func TestValidateTargetAcceptsOwnedPlistUnderLaunchAgents(t *testing.T) {
	home := t.TempDir()
	path := writePlist(t, home, "com.example.llm.plist", "com.example.llm")

	if err := ValidateTarget(os.Getuid(), home, "com.example.llm", path); err != nil {
		t.Fatalf("ValidateTarget() error = %v", err)
	}
}

func TestValidateTargetChecksExitTimeout(t *testing.T) {
	home := t.TempDir()
	path := writePlistWithExtra(t, home, "com.example.llm.plist", "com.example.llm", "<key>ExitTimeOut</key><integer>25</integer>")

	if err := ValidateTarget(os.Getuid(), home, "com.example.llm", path); err != nil {
		t.Fatalf("ValidateTarget() rejected a 25-second ExitTimeOut: %v", err)
	}

	path = writePlistWithExtra(t, home, "com.example.llm.plist", "com.example.llm", "<key>ExitTimeOut</key><integer>26</integer>")
	if err := ValidateTarget(os.Getuid(), home, "com.example.llm", path); err == nil {
		t.Fatal("an out-of-range ExitTimeOut was accepted")
	}
}

func TestValidateTargetRejectsUnsafeFiles(t *testing.T) {
	home := t.TempDir()
	path := writePlist(t, home, "com.example.llm.plist", "com.example.llm")

	if err := ValidateTarget(os.Getuid(), home, "com.example.other", path); err == nil {
		t.Fatal("mismatched Label was accepted")
	}
	if err := os.Chmod(path, 0o666); err != nil {
		t.Fatal(err)
	}
	if err := ValidateTarget(os.Getuid(), home, "com.example.llm", path); err == nil {
		t.Fatal("group/world-writable plist was accepted")
	}

	otherHome := t.TempDir()
	if err := ValidateTarget(os.Getuid(), otherHome, "com.example.llm", path); err == nil {
		t.Fatal("plist outside the service user's LaunchAgents was accepted")
	}

	linkDir := filepath.Join(home, "Library", "LaunchAgents")
	linkPath := filepath.Join(linkDir, "com.example.link.plist")
	if err := os.Symlink(path, linkPath); err != nil {
		t.Fatal(err)
	}
	if err := ValidateTarget(os.Getuid(), home, "com.example.llm", linkPath); err == nil {
		t.Fatal("symlinked plist was accepted")
	}

	agentPath := writePlist(t, home, "com.nulaunchpad.agent.plist", "com.nulaunchpad.agent")
	if err := ValidateTarget(os.Getuid(), home, "com.nulaunchpad.agent", agentPath); err == nil {
		t.Fatal("the agent's own label was accepted")
	}
}

func writePlist(t *testing.T, home, name, label string) string {
	t.Helper()

	return writePlistWithExtra(t, home, name, label, "")
}

func writePlistWithExtra(t *testing.T, home, name, label, extra string) string {
	t.Helper()

	dir := filepath.Join(home, "Library", "LaunchAgents")
	if err := os.MkdirAll(dir, 0o700); err != nil {
		t.Fatal(err)
	}
	path := filepath.Join(dir, name)
	body := `<?xml version="1.0" encoding="UTF-8"?>
	<plist version="1.0"><dict><key>Label</key><string>` + label + `</string>` + extra + `</dict></plist>`
	if err := os.WriteFile(path, []byte(body), 0o600); err != nil {
		t.Fatal(err)
	}
	if err := os.Chmod(path, 0o600); err != nil {
		t.Fatal(err)
	}

	return path
}
