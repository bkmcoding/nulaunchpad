package config

import (
	"path/filepath"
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

func TestConfigAcceptsHTTPModelsInventory(t *testing.T) {
	cfg := validConfig()
	cfg.Services[0].Actions = []string{"health", "models"}
	cfg.Services[0].Models = &ModelsConfig{URL: "http://127.0.0.1:1234/api/v0/models"}

	if err := cfg.Validate(); err != nil {
		t.Fatalf("expected a models inventory config: %v", err)
	}

	found := false
	for _, capability := range cfg.Capabilities() {
		if capability == "inventory.http" {
			found = true
		}
	}
	if !found {
		t.Fatalf("capabilities = %v", cfg.Capabilities())
	}
}

func TestConfigAdvertisesSwapOnlyWithLoadAndUnload(t *testing.T) {
	cfg := validConfig()
	cfg.Services[0].Actions = []string{"models", "load"}
	cfg.Services[0].Models = &ModelsConfig{URL: "http://127.0.0.1:1234/api/v0/models"}

	if hasCapability(cfg.Capabilities(), "models.swap") {
		t.Fatalf("load without unload advertised models.swap: %v", cfg.Capabilities())
	}

	cfg.Services[0].Actions = []string{"models", "load", "unload"}
	if !hasCapability(cfg.Capabilities(), "models.swap") {
		t.Fatalf("load and unload did not advertise models.swap: %v", cfg.Capabilities())
	}
}

func hasCapability(capabilities []string, want string) bool {
	for _, capability := range capabilities {
		if capability == want {
			return true
		}
	}

	return false
}

func TestExampleConfigValidates(t *testing.T) {
	cfg, err := Load(filepath.Join("..", "..", "config.example.toml"))
	if err != nil {
		t.Fatalf("config.example.toml: %v", err)
	}

	foundInventory := false
	for _, capability := range cfg.Capabilities() {
		if capability == "inventory.http" {
			foundInventory = true
		}
	}
	if !foundInventory {
		t.Fatalf("capabilities = %v", cfg.Capabilities())
	}
}

func TestConfigAcceptsModelsOnlyHTTPInventory(t *testing.T) {
	cfg := validConfig()
	cfg.Services = []Service{{
		ID:      "lmstudio-inventory",
		Name:    "LM Studio inventory",
		Kind:    "http",
		Actions: []string{"models"},
		Models:  &ModelsConfig{URL: "http://127.0.0.1:1234/api/v0/models"},
	}}

	if err := cfg.Validate(); err != nil {
		t.Fatalf("expected a models-only inventory config: %v", err)
	}

	foundInventory := false
	foundHealth := false
	for _, capability := range cfg.Capabilities() {
		switch capability {
		case "inventory.http":
			foundInventory = true
		case "health.http":
			foundHealth = true
		}
	}
	if !foundInventory || foundHealth {
		t.Fatalf("capabilities = %v", cfg.Capabilities())
	}
}

func TestConfigRequiresHealthBlockForTheHealthAction(t *testing.T) {
	cfg := validConfig()
	cfg.Services[0].Health = nil

	if err := cfg.Validate(); err == nil || !strings.Contains(err.Error(), "health block") {
		t.Fatalf("expected a health block requirement, got %v", err)
	}
}

func TestConfigValidatesModelsWithoutAHealthBlock(t *testing.T) {
	cfg := validConfig()
	cfg.Services = []Service{{
		ID:      "lmstudio-inventory",
		Name:    "LM Studio inventory",
		Kind:    "http",
		Actions: []string{"models"},
		Models:  &ModelsConfig{URL: "http://127.0.0.1:1234/v1/chat/completions"},
	}}

	if err := cfg.Validate(); err == nil || !strings.Contains(err.Error(), "models.url") {
		t.Fatalf("expected a models.url rejection, got %v", err)
	}
}

func TestConfigRejectsUnsafeModelsInventory(t *testing.T) {
	cases := map[string]func(*Service){
		"launchd target": func(service *Service) {
			service.Kind = "launchd"
			service.Label = "com.example.llm"
			service.Plist = "/Users/test/Library/LaunchAgents/com.example.llm.plist"
		},
		"arbitrary path": func(service *Service) {
			service.Models.URL = "http://127.0.0.1:1234/v1/chat/completions"
		},
		"credentials": func(service *Service) {
			service.Models.URL = "http://user:pass@127.0.0.1:1234/api/v0/models"
		},
		"query": func(service *Service) {
			service.Models.URL = "http://127.0.0.1:1234/api/v0/models?size=1"
		},
		"missing models block": func(service *Service) {
			service.Models = nil
		},
	}

	for name, mutate := range cases {
		t.Run(name, func(t *testing.T) {
			cfg := validConfig()
			cfg.Services[0].Actions = []string{"health", "models"}
			cfg.Services[0].Models = &ModelsConfig{URL: "http://127.0.0.1:1234/api/v0/models"}
			mutate(&cfg.Services[0])

			if err := cfg.Validate(); err == nil {
				t.Fatal("expected the config to be rejected")
			}
		})
	}
}
