package config

import (
	"strings"
	"testing"
)

func validConfig() Config {
	return Config{
		Listen:        "127.0.0.1:9443",
		TLSCertFile:   "/etc/nulaunchpad/agent.crt",
		TLSKeyFile:    "/etc/nulaunchpad/agent.key",
		NonceFile:     "/var/lib/nulaunchpad/nonces.jsonl",
		OperationFile: "/var/lib/nulaunchpad/operations.json",
		AuditFile:     "/var/log/nulaunchpad/audit.jsonl",
		Keys: []Key{{
			ID:         "nlp-test",
			SecretFile: "/etc/nulaunchpad/keys/nlp-test",
		}},
		Services: []Service{{
			ID:      "llm",
			Name:    "Local LLM",
			Kind:    "http",
			Actions: []string{"health"},
			Health:  &HealthConfig{URL: "http://127.0.0.1:9931/health"},
		}},
	}
}

func TestReadOnlyConfigAcceptsLoopback(t *testing.T) {
	if err := validConfig().Validate(); err != nil {
		t.Fatalf("expected a valid read-only config: %v", err)
	}
}

func TestConfigAcceptsLaunchdControlActions(t *testing.T) {
	cfg := validConfig()
	cfg.Services = []Service{{
		ID:      "llm",
		Name:    "Local LLM",
		Kind:    "launchd",
		Actions: []string{"health", "start", "stop"},
		Label:   "com.example.llm",
		Plist:   "/Users/test/Library/LaunchAgents/com.example.llm.plist",
		Health:  &HealthConfig{URL: "http://127.0.0.1:9931/health"},
	}}

	if err := cfg.Validate(); err != nil {
		t.Fatalf("expected launchd control config to validate: %v", err)
	}
}

func TestConfigRequiresOperationStoreForControl(t *testing.T) {
	cfg := validConfig()
	cfg.OperationFile = ""
	cfg.Services = []Service{{
		ID:      "llm",
		Name:    "Local LLM",
		Kind:    "launchd",
		Actions: []string{"health", "start"},
		Label:   "com.example.llm",
		Plist:   "/Users/test/Library/LaunchAgents/com.example.llm.plist",
	}}

	if err := cfg.Validate(); err == nil || !strings.Contains(err.Error(), "operation_file") {
		t.Fatalf("expected operation_file requirement, got %v", err)
	}
}

func TestConfigRejectsControlForHTTPAndAgentOwnTargets(t *testing.T) {
	cfg := validConfig()
	cfg.Services[0].Actions = []string{"health", "start"}
	if err := cfg.Validate(); err == nil || !strings.Contains(err.Error(), "launchd target") {
		t.Fatalf("expected HTTP control rejection, got %v", err)
	}

	cfg = validConfig()
	cfg.Services = []Service{{
		ID:      "agent",
		Name:    "Agent",
		Kind:    "launchd",
		Actions: []string{"start"},
		Label:   "com.nulaunchpad.agent",
		Plist:   "/Users/test/Library/LaunchAgents/com.nulaunchpad.agent.plist",
	}}
	if err := cfg.Validate(); err == nil || !strings.Contains(err.Error(), "own label") {
		t.Fatalf("expected agent self-target rejection, got %v", err)
	}
}

func TestConfigRejectsPublicOrUnspecifiedListenAddresses(t *testing.T) {
	for _, address := range []string{"0.0.0.0:9443", "8.8.8.8:9443", "agent.test:9443"} {
		cfg := validConfig()
		cfg.Listen = address

		if err := cfg.Validate(); err == nil {
			t.Fatalf("expected listen address %q to be rejected", address)
		}
	}
}

func TestConfigAcceptsPrivateAndTailscaleListenAddresses(t *testing.T) {
	for _, address := range []string{"10.0.0.5:9443", "100.64.0.5:9443", "[fd7a:115c:a1e0::1]:9443"} {
		cfg := validConfig()
		cfg.Listen = address

		if err := cfg.Validate(); err != nil {
			t.Fatalf("expected listen address %q to be accepted: %v", address, err)
		}
	}
}
