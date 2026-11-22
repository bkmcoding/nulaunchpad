package version

import (
	"regexp"
	"testing"
)

func TestUserAgentCarriesTheAgentVersion(t *testing.T) {
	if want := "nulaunchpad-agent/" + AgentVersion; UserAgent != want {
		t.Fatalf("user agent = %q, want %q", UserAgent, want)
	}

	if !regexp.MustCompile(`^nulaunchpad-agent/\d+\.\d+\.\d+$`).MatchString(UserAgent) {
		t.Fatalf("user agent %q is not a versioned agent identifier", UserAgent)
	}
}
