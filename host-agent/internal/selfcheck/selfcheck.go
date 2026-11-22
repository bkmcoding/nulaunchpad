// Package selfcheck contains the checks the installer runs without starting a
// second server: configuration validation before stopping the old agent and a
// signed GET /v1/host after bootstrapping the replacement.
package selfcheck

import (
	"context"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
	"time"

	"github.com/bkmcoding/nulaunchpad/host-agent/internal/auth"
	"github.com/bkmcoding/nulaunchpad/host-agent/internal/config"
	"github.com/bkmcoding/nulaunchpad/host-agent/internal/launchd"
	"github.com/bkmcoding/nulaunchpad/host-agent/internal/version"
)

const (
	hostPath             = "/v1/host"
	maxHostResponseBytes = 1 << 20
)

// Host is the allowlisted part of the signed host response used by the
// installer. The installer only needs to know that the replacement speaks the
// expected protocol and is the agent it just installed.
type Host struct {
	APIVersion      string `json:"api_version"`
	AgentVersion    string `json:"agent_version"`
	SigningRevision int    `json:"signing_revision"`
}

// Load parses and validates a configuration and its key files, then checks the
// TLS pair and any launchd control targets. It does not bind a listener or
// create the nonce/audit/operation files.
func Load(path string) (config.Config, []config.LoadedKey, error) {
	cfg, err := config.Load(path)
	if err != nil {
		return config.Config{}, nil, fmt.Errorf("invalid configuration: %w", err)
	}

	keys, err := config.LoadKeys(cfg)
	if err != nil {
		return config.Config{}, nil, fmt.Errorf("invalid keys: %w", err)
	}

	pair, err := tls.LoadX509KeyPair(cfg.TLSCertFile, cfg.TLSKeyFile)
	if err != nil {
		return config.Config{}, nil, fmt.Errorf("invalid TLS certificate or key: %w", err)
	}
	leaf, err := x509.ParseCertificate(pair.Certificate[0])
	if err != nil {
		return config.Config{}, nil, fmt.Errorf("invalid TLS certificate: %w", err)
	}
	now := time.Now()
	if now.Before(leaf.NotBefore) || now.After(leaf.NotAfter) {
		return config.Config{}, nil, fmt.Errorf(
			"TLS certificate is outside its validity window (%s to %s)",
			leaf.NotBefore.Format(time.RFC3339), leaf.NotAfter.Format(time.RFC3339),
		)
	}

	home, err := os.UserHomeDir()
	if err != nil {
		return config.Config{}, nil, fmt.Errorf("home directory: %w", err)
	}
	for _, service := range cfg.Services {
		if !service.HasAction("start") && !service.HasAction("stop") {
			continue
		}
		if err := launchd.ValidateTarget(os.Getuid(), home, service.Label, service.Plist); err != nil {
			return config.Config{}, nil, fmt.Errorf("control target %q is invalid: %w", service.ID, err)
		}
	}

	return cfg, keys, nil
}

// VerifyHost makes one signed GET /v1/host request. The request is signed with
// the first configured key, the same key the Panel uses for the first key in
// the config. The response must be a successful signed agent response, not just
// any HTTPS listener.
func VerifyHost(ctx context.Context, cfg config.Config, keys []config.LoadedKey, baseURL, caFile string) (Host, error) {
	if len(keys) == 0 {
		return Host{}, fmt.Errorf("no signing keys are configured")
	}

	endpoint, err := hostEndpoint(cfg, baseURL)
	if err != nil {
		return Host{}, err
	}
	roots, err := trustRoots(cfg.TLSCertFile, caFile)
	if err != nil {
		return Host{}, err
	}

	timestamp := time.Now().Unix()
	nonce, err := randomValue(24)
	if err != nil {
		return Host{}, fmt.Errorf("create nonce: %w", err)
	}
	requestID, err := newRequestID()
	if err != nil {
		return Host{}, fmt.Errorf("create request ID: %w", err)
	}

	key := keys[0]
	signature := auth.Sign(http.MethodGet, hostPath, key.ID, timestamp, nonce, requestID, "", nil, key.Secret)

	request, err := http.NewRequestWithContext(ctx, http.MethodGet, endpoint, nil)
	if err != nil {
		return Host{}, fmt.Errorf("create signed request: %w", err)
	}
	request.Header.Set(auth.HeaderKeyID, key.ID)
	request.Header.Set(auth.HeaderTimestamp, strconv.FormatInt(timestamp, 10))
	request.Header.Set(auth.HeaderNonce, nonce)
	request.Header.Set(auth.HeaderRequestID, requestID)
	request.Header.Set(auth.HeaderSignature, signature)

	client := &http.Client{
		Timeout: 5 * time.Second,
		Transport: &http.Transport{
			TLSClientConfig: &tls.Config{
				MinVersion: tls.VersionTLS12,
				RootCAs:    roots,
			},
		},
	}

	response, err := client.Do(request)
	if err != nil {
		return Host{}, fmt.Errorf("request signed /v1/host: %w", err)
	}
	defer response.Body.Close()

	body, err := io.ReadAll(io.LimitReader(response.Body, maxHostResponseBytes+1))
	if err != nil {
		return Host{}, fmt.Errorf("read signed /v1/host response: %w", err)
	}
	if len(body) > maxHostResponseBytes {
		return Host{}, fmt.Errorf("signed /v1/host response is too large")
	}
	if response.StatusCode != http.StatusOK {
		return Host{}, fmt.Errorf("signed /v1/host returned HTTP %d: %s", response.StatusCode, strings.TrimSpace(string(body)))
	}
	values := response.Header.Values(auth.HeaderRequestID)
	if len(values) != 1 || values[0] != requestID {
		return Host{}, fmt.Errorf("signed /v1/host request ID echo mismatch: %v (want %q)", values, requestID)
	}
	if !strings.HasPrefix(response.Header.Get("Content-Type"), "application/json") {
		return Host{}, fmt.Errorf("signed /v1/host returned content type %q", response.Header.Get("Content-Type"))
	}

	var host Host
	if err := json.Unmarshal(body, &host); err != nil {
		return Host{}, fmt.Errorf("decode signed /v1/host response: %w", err)
	}
	if !apiVersionAtLeast(host.APIVersion, 1, 1) || host.SigningRevision != 2 {
		return Host{}, fmt.Errorf(
			"signed /v1/host reported an unsupported protocol (api=%q signing_revision=%d)",
			host.APIVersion, host.SigningRevision,
		)
	}
	if host.AgentVersion == "" {
		return Host{}, fmt.Errorf("signed /v1/host did not report an agent version")
	}
	if host.AgentVersion != version.AgentVersion {
		return Host{}, fmt.Errorf(
			"signed /v1/host reported agent version %q, want %q: the listener is not the installed agent",
			host.AgentVersion, version.AgentVersion,
		)
	}

	return host, nil
}

func hostEndpoint(cfg config.Config, baseURL string) (string, error) {
	baseURL = strings.TrimSpace(baseURL)
	if baseURL == "" {
		if strings.TrimSpace(cfg.Listen) == "" {
			return "", fmt.Errorf("listen is empty and no verify URL was provided")
		}
		baseURL = "https://" + cfg.Listen
	}

	parsed, err := url.Parse(baseURL)
	if err != nil {
		return "", fmt.Errorf("invalid verify URL: %w", err)
	}
	if parsed.Scheme != "https" || parsed.Host == "" || parsed.User != nil || parsed.RawQuery != "" || parsed.Fragment != "" {
		return "", fmt.Errorf("verify URL must be an HTTPS origin without credentials, query, or fragment")
	}
	if parsed.Path != "" && parsed.Path != "/" {
		return "", fmt.Errorf("verify URL must not include a path")
	}

	return strings.TrimRight(baseURL, "/") + hostPath, nil
}

func trustRoots(configuredCert, caFile string) (*x509.CertPool, error) {
	roots, err := x509.SystemCertPool()
	if err != nil || roots == nil {
		roots = x509.NewCertPool()
	}

	for _, path := range []string{configuredCert, caFile} {
		if path == "" {
			continue
		}
		pemBytes, err := os.ReadFile(path)
		if err != nil {
			return nil, fmt.Errorf("read CA %s: %w", path, err)
		}
		if !roots.AppendCertsFromPEM(pemBytes) {
			return nil, fmt.Errorf("CA bundle %s has no certificates", path)
		}
	}

	return roots, nil
}

func randomValue(size int) (string, error) {
	raw := make([]byte, size)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}

	return base64.RawURLEncoding.EncodeToString(raw), nil
}

func newRequestID() (string, error) {
	raw := make([]byte, 16)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}
	raw[6] = (raw[6] & 0x0f) | 0x40
	raw[8] = (raw[8] & 0x3f) | 0x80

	return fmt.Sprintf("%08x-%04x-%04x-%04x-%012x",
		raw[0:4], raw[4:6], raw[6:8], raw[8:10], raw[10:16]), nil
}

func apiVersionAtLeast(value string, major, minor int) bool {
	parts := strings.SplitN(value, ".", 3)
	if len(parts) < 2 {
		return false
	}
	gotMajor, err := strconv.Atoi(parts[0])
	if err != nil {
		return false
	}
	gotMinor, err := strconv.Atoi(parts[1])
	if err != nil {
		return false
	}

	return gotMajor > major || (gotMajor == major && gotMinor >= minor)
}
