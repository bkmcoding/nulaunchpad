package main

import (
	"bytes"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"encoding/base64"
	"encoding/json"
	"flag"
	"fmt"
	"io"
	"net/http"
	"os"
	"strings"
	"time"

	"github.com/bkmcoding/nulaunchpad/host-agent/internal/auth"
)

const maxResponseBytes = 1 << 20

func main() {
	baseURL := flag.String("base", "", "agent base URL, without a path")
	caFile := flag.String("ca", "", "certificate authority bundle")
	keyID := flag.String("key-id", "", "HMAC key ID")
	secretFile := flag.String("secret-file", "", "unpadded base64url HMAC secret")
	httpService := flag.String("http-service", "", "HTTP service ID")
	launchdService := flag.String("launchd-service", "", "launchd service ID")
	flag.Parse()

	if *baseURL == "" || *caFile == "" || *keyID == "" || *secretFile == "" || *httpService == "" || *launchdService == "" {
		flag.Usage()
		os.Exit(2)
	}

	secretRaw, err := os.ReadFile(*secretFile)
	if err != nil {
		fatalf("read secret: %v", err)
	}
	secret, err := base64.RawURLEncoding.DecodeString(string(secretRaw))
	if err != nil {
		fatalf("decode secret: %v", err)
	}

	caPEM, err := os.ReadFile(*caFile)
	if err != nil {
		fatalf("read CA: %v", err)
	}
	roots := x509.NewCertPool()
	if !roots.AppendCertsFromPEM(caPEM) {
		fatalf("CA bundle has no certificates")
	}

	client := &http.Client{
		Timeout: 5 * time.Second,
		Transport: &http.Transport{
			TLSClientConfig: &tls.Config{
				MinVersion: tls.VersionTLS12,
				RootCAs:    roots,
			},
		},
	}

	hostBody, err := signedRequest(client, *baseURL, *keyID, secret, http.MethodGet, "/v1/host")
	if err != nil {
		fatalf("host: %v", err)
	}
	var host struct {
		APIVersion      string   `json:"api_version"`
		SigningRevision int      `json:"signing_revision"`
		Capabilities    []string `json:"capabilities"`
	}
	if err := json.Unmarshal(hostBody, &host); err != nil {
		fatalf("decode host: %v", err)
	}
	if host.APIVersion != "1.1" || host.SigningRevision != 2 {
		fatalf("unexpected host version: api=%q signing_revision=%d", host.APIVersion, host.SigningRevision)
	}
	if !contains(host.Capabilities, "health.http") || !contains(host.Capabilities, "health.launchd") {
		fatalf("agent did not advertise both health capabilities: %v", host.Capabilities)
	}

	servicesBody, err := signedRequest(client, *baseURL, *keyID, secret, http.MethodGet, "/v1/services")
	if err != nil {
		fatalf("services: %v", err)
	}
	var services struct {
		Services []struct {
			ID      string   `json:"id"`
			Kind    string   `json:"kind"`
			Actions []string `json:"actions"`
		} `json:"services"`
	}
	if err := json.Unmarshal(servicesBody, &services); err != nil {
		fatalf("decode services: %v", err)
	}
	serviceKinds := make(map[string]string, len(services.Services))
	for _, service := range services.Services {
		serviceKinds[service.ID] = service.Kind
		if len(service.Actions) != 1 || service.Actions[0] != "health" {
			fatalf("service %q did not advertise health-only actions: %v", service.ID, service.Actions)
		}
	}
	if serviceKinds[*httpService] != "http" || serviceKinds[*launchdService] != "launchd" {
		fatalf("unexpected service kinds: http=%q launchd=%q", serviceKinds[*httpService], serviceKinds[*launchdService])
	}

	for _, service := range []string{*httpService, *launchdService} {
		body, err := signedRequest(client, *baseURL, *keyID, secret, http.MethodPost, "/v1/services/"+service+"/health")
		if err != nil {
			fatalf("health %s: %v", service, err)
		}
		var result struct {
			ServiceID string `json:"service_id"`
			Health    struct {
				State     string `json:"state"`
				CheckedAt string `json:"checked_at"`
			} `json:"health"`
		}
		if err := json.Unmarshal(body, &result); err != nil {
			fatalf("decode health %s: %v", service, err)
		}
		if result.ServiceID != service || result.Health.State != "up" || result.Health.CheckedAt == "" {
			fatalf("unexpected health %s: service=%q state=%q checked_at=%q", service, result.ServiceID, result.Health.State, result.Health.CheckedAt)
		}
	}

	fmt.Printf("agent TLS smoke: OK (host=%q, services=%q, health=http and launchd)\n", host.APIVersion, "health-only")
}

func signedRequest(client *http.Client, baseURL, keyID string, secret []byte, method, requestTarget string) ([]byte, error) {
	timestamp := time.Now().Unix()
	nonce, err := randomValue(24)
	if err != nil {
		return nil, fmt.Errorf("nonce: %w", err)
	}
	requestID, err := newRequestID()
	if err != nil {
		return nil, fmt.Errorf("request ID: %w", err)
	}
	signature := auth.Sign(method, requestTarget, keyID, timestamp, nonce, requestID, "", nil, secret)

	req, err := http.NewRequest(method, strings.TrimRight(baseURL, "/")+requestTarget, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("X-NLP-Key-Id", keyID)
	req.Header.Set("X-NLP-Timestamp", fmt.Sprintf("%d", timestamp))
	req.Header.Set("X-NLP-Nonce", nonce)
	req.Header.Set("X-NLP-Request-Id", requestID)
	req.Header.Set("X-NLP-Signature", signature)

	resp, err := client.Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes+1))
	if err != nil {
		return nil, fmt.Errorf("read response: %w", err)
	}
	if len(body) > maxResponseBytes {
		return nil, fmt.Errorf("response exceeds %d bytes", maxResponseBytes)
	}
	values := resp.Header.Values("X-NLP-Request-Id")
	if len(values) != 1 || values[0] != requestID {
		return nil, fmt.Errorf("request ID echo mismatch: %v (want %q)", values, requestID)
	}
	if resp.StatusCode != http.StatusOK {
		return nil, fmt.Errorf("HTTP %d: %s", resp.StatusCode, bytes.TrimSpace(body))
	}
	if !strings.HasPrefix(resp.Header.Get("Content-Type"), "application/json") {
		return nil, fmt.Errorf("unexpected content type %q", resp.Header.Get("Content-Type"))
	}

	return body, nil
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

func randomValue(size int) (string, error) {
	raw := make([]byte, size)
	if _, err := rand.Read(raw); err != nil {
		return "", err
	}

	return base64.RawURLEncoding.EncodeToString(raw), nil
}

func contains(values []string, value string) bool {
	for _, existing := range values {
		if existing == value {
			return true
		}
	}

	return false
}

func fatalf(format string, args ...any) {
	fmt.Fprintf(os.Stderr, "agent TLS smoke: "+format+"\n", args...)
	os.Exit(1)
}
