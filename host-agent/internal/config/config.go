package config

import (
	"encoding/base64"
	"errors"
	"fmt"
	"net"
	"net/url"
	"os"
	"path/filepath"
	"regexp"
	"strings"

	"github.com/BurntSushi/toml"
)

const (
	DefaultHealthTimeoutMS    = 3000
	MaxHealthTimeoutMS        = 5000
	DefaultModelsTimeoutMS    = 4000
	MaxModelsTimeoutMS        = 5000
	DefaultModelLoadTimeoutMS = 180000
	MaxModelLoadTimeoutMS     = 600000
	MaxServices               = 100
)

var (
	serviceIDPattern = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,63}$`)
	keyIDPattern     = regexp.MustCompile(`^[a-z0-9][a-z0-9._-]{0,63}$`)
	labelPattern     = regexp.MustCompile(`^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$`)
)

type Config struct {
	Listen        string    `toml:"listen"`
	TLSCertFile   string    `toml:"tls_cert_file"`
	TLSKeyFile    string    `toml:"tls_key_file"`
	NonceFile     string    `toml:"nonce_file"`
	OperationFile string    `toml:"operation_file"`
	AuditFile     string    `toml:"audit_file"`
	Keys          []Key     `toml:"keys"`
	Services      []Service `toml:"services"`
}

type Key struct {
	ID         string `toml:"id"`
	SecretFile string `toml:"secret_file"`
}

type Service struct {
	ID      string        `toml:"id"`
	Name    string        `toml:"name"`
	Kind    string        `toml:"kind"`
	Actions []string      `toml:"actions"`
	Label   string        `toml:"label"`
	Plist   string        `toml:"plist"`
	Health  *HealthConfig `toml:"health"`
	Models  *ModelsConfig `toml:"models"`
}

type HealthConfig struct {
	URL            string `toml:"url"`
	ExpectedStatus *int   `toml:"expected_status"`
	TimeoutMS      int    `toml:"timeout_ms"`
}

// ModelsConfig points at LM Studio's fixed model-inventory endpoint. The URL
// path is validated so the models action can never become a general proxy.
type ModelsConfig struct {
	URL       string `toml:"url"`
	TimeoutMS int    `toml:"timeout_ms"`
	// LoadTimeoutMS bounds a model load. Loading a large local model takes
	// far longer than listing the catalog, so it has its own budget.
	LoadTimeoutMS int `toml:"load_timeout_ms"`
}

type LoadedKey struct {
	ID     string
	Secret []byte
}

func Load(path string) (Config, error) {
	var cfg Config

	if _, err := toml.DecodeFile(path, &cfg); err != nil {
		return Config{}, fmt.Errorf("read config: %w", err)
	}

	if err := cfg.Validate(); err != nil {
		return Config{}, err
	}

	return cfg, nil
}

func (c Config) Validate() error {
	if strings.TrimSpace(c.Listen) == "" {
		return errors.New("listen must be set")
	}

	host, port, err := net.SplitHostPort(c.Listen)
	if err != nil || host == "" || port == "" {
		return errors.New("listen must be an explicit IP address and port")
	}

	ip := net.ParseIP(host)
	if ip == nil {
		return errors.New("listen must use a literal IP address, not a hostname")
	}
	if ip.IsUnspecified() || ip.IsMulticast() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() {
		return errors.New("listen must not use an unspecified, multicast or link-local address")
	}
	if !ip.IsLoopback() && !ip.IsPrivate() && !isTailscaleAddress(ip) {
		return errors.New("listen must be a loopback, private or Tailscale address")
	}

	if strings.TrimSpace(c.TLSCertFile) == "" || strings.TrimSpace(c.TLSKeyFile) == "" {
		return errors.New("tls_cert_file and tls_key_file are required; the agent is HTTPS-only")
	}

	if !filepath.IsAbs(c.TLSCertFile) || !filepath.IsAbs(c.TLSKeyFile) {
		return errors.New("TLS certificate and key paths must be absolute")
	}

	for _, path := range []string{c.TLSCertFile, c.TLSKeyFile, c.NonceFile, c.AuditFile} {
		if path == "" {
			return errors.New("nonce_file and audit_file are required")
		}
		if !filepath.IsAbs(path) {
			return fmt.Errorf("%s must be an absolute path", path)
		}
	}
	if c.OperationFile != "" && !filepath.IsAbs(c.OperationFile) {
		return errors.New("operation_file must be an absolute path")
	}
	if c.OperationFile != "" {
		for _, other := range []string{c.NonceFile, c.AuditFile, c.TLSCertFile, c.TLSKeyFile} {
			if filepath.Clean(c.OperationFile) == filepath.Clean(other) {
				return errors.New("operation_file must be a distinct path")
			}
		}
	}

	if len(c.Keys) == 0 {
		return errors.New("at least one key is required")
	}

	keyIDs := make(map[string]struct{}, len(c.Keys))
	for _, key := range c.Keys {
		if !keyIDPattern.MatchString(key.ID) {
			return fmt.Errorf("invalid key id %q", key.ID)
		}
		if _, exists := keyIDs[key.ID]; exists {
			return fmt.Errorf("duplicate key id %q", key.ID)
		}
		keyIDs[key.ID] = struct{}{}

		if key.SecretFile == "" || !filepath.IsAbs(key.SecretFile) {
			return fmt.Errorf("key %q needs an absolute secret_file", key.ID)
		}
	}

	if len(c.Services) == 0 || len(c.Services) > MaxServices {
		return fmt.Errorf("services must contain between 1 and %d entries", MaxServices)
	}

	serviceIDs := make(map[string]struct{}, len(c.Services))
	labels := make(map[string]struct{})
	plists := make(map[string]struct{})
	control := false
	for _, service := range c.Services {
		if err := service.Validate(); err != nil {
			return err
		}
		if _, exists := serviceIDs[service.ID]; exists {
			return fmt.Errorf("duplicate service id %q", service.ID)
		}
		serviceIDs[service.ID] = struct{}{}
		if service.Kind == "launchd" {
			if strings.EqualFold(service.Label, "com.nulaunchpad.agent") {
				return fmt.Errorf("service %q must not target the agent's own label", service.ID)
			}
			if filepath.Base(service.Plist) == "com.nulaunchpad.agent.plist" {
				return fmt.Errorf("service %q must not target the agent's own plist", service.ID)
			}
			if _, exists := labels[service.Label]; exists {
				return fmt.Errorf("duplicate launchd label %q", service.Label)
			}
			labels[service.Label] = struct{}{}
			if _, exists := plists[service.Plist]; exists {
				return fmt.Errorf("duplicate launchd plist %q", service.Plist)
			}
			plists[service.Plist] = struct{}{}
		}
		if service.HasAction("start") || service.HasAction("stop") {
			control = true
		}
	}

	if control && c.OperationFile == "" {
		return errors.New("operation_file is required when a service allows start or stop")
	}

	return nil
}

func (s Service) Validate() error {
	if !serviceIDPattern.MatchString(s.ID) {
		return fmt.Errorf("invalid service id %q", s.ID)
	}
	if strings.TrimSpace(s.Name) == "" || len(s.Name) > 100 {
		return fmt.Errorf("service %q needs a name of at most 100 characters", s.ID)
	}

	if s.Kind != "http" && s.Kind != "launchd" {
		return fmt.Errorf("service %q has unsupported kind %q", s.ID, s.Kind)
	}

	if len(s.Actions) == 0 {
		return fmt.Errorf("service %q must list at least one action", s.ID)
	}

	seen := make(map[string]struct{}, len(s.Actions))
	for _, action := range s.Actions {
		if action != "health" && action != "start" && action != "stop" && action != "models" && action != "load" && action != "unload" {
			return fmt.Errorf("service %q has unsupported action %q", s.ID, action)
		}
		if _, exists := seen[action]; exists {
			return fmt.Errorf("service %q lists action %q more than once", s.ID, action)
		}
		seen[action] = struct{}{}
	}

	if (s.HasAction("start") || s.HasAction("stop")) && s.Kind != "launchd" {
		return fmt.Errorf("service %q can start/stop only a launchd target", s.ID)
	}

	if s.HasAction("load") || s.HasAction("unload") {
		if s.Kind != "http" {
			return fmt.Errorf("service %q can load or unload models only on an http target", s.ID)
		}
	}

	wantsModels := s.HasAction("models") || s.HasAction("load") || s.HasAction("unload")
	if wantsModels {
		if s.Kind != "http" {
			return fmt.Errorf("service %q can read models only from an http target", s.ID)
		}
		if s.Models == nil {
			return fmt.Errorf("service %q needs a models block for the models action", s.ID)
		}
	} else if s.Models != nil {
		return fmt.Errorf("service %q must not set a models block without the models action", s.ID)
	}

	if s.Kind == "http" && (s.Label != "" || s.Plist != "") {
		return fmt.Errorf("http service %q must not set label or plist", s.ID)
	}

	if s.Kind == "launchd" {
		if !labelPattern.MatchString(s.Label) {
			return fmt.Errorf("launchd service %q has invalid label %q", s.ID, s.Label)
		}
		if s.Plist == "" || !filepath.IsAbs(s.Plist) {
			return fmt.Errorf("launchd service %q needs an absolute plist path", s.ID)
		}
		if (s.HasAction("start") || s.HasAction("stop")) && filepath.Ext(s.Plist) != ".plist" {
			return fmt.Errorf("launchd service %q plist must end in .plist", s.ID)
		}
	}

	if s.Health == nil && s.Kind == "http" && s.HasAction("health") {
		return fmt.Errorf("http service %q needs a health block for the health action", s.ID)
	}

	if s.Health != nil {
		if err := s.Health.Validate(); err != nil {
			return fmt.Errorf("service %q: %w", s.ID, err)
		}
	}

	if s.Models != nil {
		if err := s.Models.Validate(); err != nil {
			return fmt.Errorf("service %q: %w", s.ID, err)
		}
	}

	return nil
}

func (h HealthConfig) Validate() error {
	parsed, err := url.Parse(h.URL)
	if err != nil || parsed.Scheme == "" || parsed.Host == "" {
		return errors.New("health.url must be an absolute HTTP or HTTPS URL")
	}

	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return errors.New("health.url must use HTTP or HTTPS")
	}

	if parsed.User != nil {
		return errors.New("health.url must not contain credentials")
	}

	if parsed.Fragment != "" {
		return errors.New("health.url must not contain a fragment")
	}

	timeout := h.EffectiveTimeoutMS()
	if timeout < 500 || timeout > MaxHealthTimeoutMS {
		return fmt.Errorf("health.timeout_ms must be between 500 and %d", MaxHealthTimeoutMS)
	}

	if h.ExpectedStatus != nil && (*h.ExpectedStatus < 100 || *h.ExpectedStatus > 599) {
		return errors.New("health.expected_status must be between 100 and 599")
	}

	return nil
}

func (h HealthConfig) EffectiveTimeoutMS() int {
	if h.TimeoutMS == 0 {
		return DefaultHealthTimeoutMS
	}

	return h.TimeoutMS
}

func (m ModelsConfig) Validate() error {
	parsed, err := url.Parse(m.URL)
	if err != nil || parsed.Scheme == "" || parsed.Host == "" {
		return errors.New("models.url must be an absolute HTTP or HTTPS URL")
	}

	if parsed.Scheme != "http" && parsed.Scheme != "https" {
		return errors.New("models.url must use HTTP or HTTPS")
	}

	if parsed.User != nil || parsed.Fragment != "" || parsed.RawQuery != "" {
		return errors.New("models.url must not contain credentials, a query, or a fragment")
	}

	if parsed.Path != "/api/v0/models" {
		return errors.New("models.url must point at /api/v0/models")
	}

	timeout := m.EffectiveTimeoutMS()
	if timeout < 500 || timeout > MaxModelsTimeoutMS {
		return fmt.Errorf("models.timeout_ms must be between 500 and %d", MaxModelsTimeoutMS)
	}

	loadTimeout := m.EffectiveLoadTimeoutMS()
	if loadTimeout < 5000 || loadTimeout > MaxModelLoadTimeoutMS {
		return fmt.Errorf("models.load_timeout_ms must be between 5000 and %d", MaxModelLoadTimeoutMS)
	}

	return nil
}

func (m ModelsConfig) EffectiveTimeoutMS() int {
	if m.TimeoutMS == 0 {
		return DefaultModelsTimeoutMS
	}

	return m.TimeoutMS
}

func (m ModelsConfig) EffectiveLoadTimeoutMS() int {
	if m.LoadTimeoutMS == 0 {
		return DefaultModelLoadTimeoutMS
	}

	return m.LoadTimeoutMS
}

func LoadKeys(cfg Config) ([]LoadedKey, error) {
	keys := make([]LoadedKey, 0, len(cfg.Keys))

	for _, key := range cfg.Keys {
		raw, err := os.ReadFile(key.SecretFile)
		if err != nil {
			return nil, fmt.Errorf("read key %q: %w", key.ID, err)
		}

		if len(raw) == 0 || raw[len(raw)-1] == '\n' || raw[len(raw)-1] == '\r' {
			return nil, fmt.Errorf("key %q secret must be base64url without a trailing newline", key.ID)
		}

		decoded, err := base64.RawURLEncoding.DecodeString(string(raw))
		if err != nil {
			return nil, fmt.Errorf("key %q secret is not unpadded base64url", key.ID)
		}

		if len(decoded) < 32 {
			return nil, fmt.Errorf("key %q secret must contain at least 256 bits", key.ID)
		}

		keys = append(keys, LoadedKey{ID: key.ID, Secret: decoded})
	}

	return keys, nil
}

func KeySecrets(keys []LoadedKey) map[string][]byte {
	secrets := make(map[string][]byte, len(keys))
	for _, key := range keys {
		secrets[key.ID] = key.Secret
	}

	return secrets
}

func isTailscaleAddress(ip net.IP) bool {
	ip4 := ip.To4()
	if ip4 == nil {
		return false
	}

	// RFC 6598 carrier-grade NAT range used by Tailscale.
	return ip4[0] == 100 && ip4[1]&0xc0 == 0x40
}

func (c Config) Capabilities() []string {
	capabilities := make([]string, 0, 8)

	for _, service := range c.Services {
		switch service.Kind {
		case "http":
			if service.HasAction("health") {
				capabilities = appendUnique(capabilities, "health.http")
			}
			if service.HasAction("models") {
				capabilities = appendUnique(capabilities, "inventory.http")
			}
			if service.HasAction("load") || service.HasAction("unload") {
				capabilities = appendUnique(capabilities, "models.control")
			}
			if service.HasAction("load") && service.HasAction("unload") {
				capabilities = appendUnique(capabilities, "models.swap")
			}
		case "launchd":
			if service.HasAction("health") {
				capabilities = appendUnique(capabilities, "health.launchd")
			}
			if service.HasAction("start") || service.HasAction("stop") {
				capabilities = appendUnique(capabilities, "control.launchd")
			}
		}
	}

	// Host metrics need no per-service configuration: they describe the Mac the
	// agent runs on.
	capabilities = appendUnique(capabilities, "metrics.host")

	return capabilities
}

func (s Service) HasAction(action string) bool {
	for _, configured := range s.Actions {
		if configured == action {
			return true
		}
	}

	return false
}

func appendUnique(values []string, value string) []string {
	for _, existing := range values {
		if existing == value {
			return values
		}
	}

	return append(values, value)
}
