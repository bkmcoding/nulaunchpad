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
	"strconv"
	"strings"
	"time"

	"github.com/bkmcoding/nulaunchpad/host-agent/internal/auth"
	"github.com/bkmcoding/nulaunchpad/host-agent/internal/inventory"
)

const maxResponseBytes = 1 << 20

func main() {
	baseURL := flag.String("base", "", "agent base URL, without a path")
	caFile := flag.String("ca", "", "certificate authority bundle")
	keyID := flag.String("key-id", "", "HMAC key ID")
	secretFile := flag.String("secret-file", "", "unpadded base64url HMAC secret")
	httpService := flag.String("http-service", "", "HTTP service ID")
	launchdService := flag.String("launchd-service", "", "launchd service ID")
	modelsService := flag.String("models-service", "", "LM Studio models/load service ID")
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
		AgentVersion    string   `json:"agent_version"`
		SigningRevision int      `json:"signing_revision"`
		Capabilities    []string `json:"capabilities"`
	}
	if err := json.Unmarshal(hostBody, &host); err != nil {
		fatalf("decode host: %v", err)
	}
	if !apiVersionAtLeast(host.APIVersion, 1, 1) || host.SigningRevision != 2 {
		fatalf("unexpected host version: api=%q signing_revision=%d", host.APIVersion, host.SigningRevision)
	}
	if host.AgentVersion == "" {
		fatalf("host did not report an agent version")
	}
	if !contains(host.Capabilities, "health.http") || !contains(host.Capabilities, "health.launchd") {
		fatalf("agent did not advertise both health capabilities: %v", host.Capabilities)
	}
	if *modelsService != "" && !contains(host.Capabilities, "models.control") {
		fatalf("agent did not advertise models.control: %v", host.Capabilities)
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

		switch service.ID {
		case *httpService, *launchdService:
			if !contains(service.Actions, "health") {
				fatalf("service %q did not advertise health: %v", service.ID, service.Actions)
			}
		case *modelsService:
			if !contains(service.Actions, "models") || !contains(service.Actions, "load") {
				fatalf("service %q did not advertise models and load: %v", service.ID, service.Actions)
			}
		default:
			fatalf("unexpected service %q", service.ID)
		}
	}
	if serviceKinds[*httpService] != "http" || serviceKinds[*launchdService] != "launchd" {
		fatalf("unexpected service kinds: http=%q launchd=%q", serviceKinds[*httpService], serviceKinds[*launchdService])
	}
	if *modelsService != "" && serviceKinds[*modelsService] != "http" {
		fatalf("unexpected models service kind: %q", serviceKinds[*modelsService])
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

	if *modelsService != "" {
		assertLoadTimeout(client, *baseURL, *keyID, secret, *modelsService)
	}

	fmt.Printf("agent TLS smoke: OK (api=%q agent=%q, health=http/launchd, models=%t)\n", host.APIVersion, host.AgentVersion, *modelsService != "")
}

func signedRequest(client *http.Client, baseURL, keyID string, secret []byte, method, requestTarget string) ([]byte, error) {
	status, body, err := signedCall(client, baseURL, keyID, secret, method, requestTarget, "", nil)
	if err != nil {
		return nil, err
	}
	if status != http.StatusOK {
		return nil, fmt.Errorf("HTTP %d: %s", status, bytes.TrimSpace(body))
	}

	return body, nil
}

func signedCall(
	client *http.Client,
	baseURL, keyID string,
	secret []byte,
	method, requestTarget, idempotency string,
	payload []byte,
) (int, []byte, error) {
	timestamp := time.Now().Unix()
	nonce, err := randomValue(24)
	if err != nil {
		return 0, nil, fmt.Errorf("nonce: %w", err)
	}
	requestID, err := newRequestID()
	if err != nil {
		return 0, nil, fmt.Errorf("request ID: %w", err)
	}
	signature := auth.Sign(method, requestTarget, keyID, timestamp, nonce, requestID, idempotency, payload, secret)

	var requestBody io.Reader
	if payload != nil {
		requestBody = bytes.NewReader(payload)
	}
	req, err := http.NewRequest(method, strings.TrimRight(baseURL, "/")+requestTarget, requestBody)
	if err != nil {
		return 0, nil, err
	}
	req.Header.Set(auth.HeaderKeyID, keyID)
	req.Header.Set(auth.HeaderTimestamp, fmt.Sprintf("%d", timestamp))
	req.Header.Set(auth.HeaderNonce, nonce)
	req.Header.Set(auth.HeaderRequestID, requestID)
	req.Header.Set(auth.HeaderSignature, signature)
	if idempotency != "" {
		req.Header.Set(auth.HeaderIdempotency, idempotency)
	}
	if payload != nil {
		req.Header.Set("Content-Type", "application/json")
	}

	resp, err := client.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()

	body, err := io.ReadAll(io.LimitReader(resp.Body, maxResponseBytes+1))
	if err != nil {
		return 0, nil, fmt.Errorf("read response: %w", err)
	}
	if len(body) > maxResponseBytes {
		return 0, nil, fmt.Errorf("response exceeds %d bytes", maxResponseBytes)
	}
	values := resp.Header.Values(auth.HeaderRequestID)
	if len(values) != 1 || values[0] != requestID {
		return 0, nil, fmt.Errorf("request ID echo mismatch: %v (want %q)", values, requestID)
	}
	if !strings.HasPrefix(resp.Header.Get("Content-Type"), "application/json") {
		return 0, nil, fmt.Errorf("unexpected content type %q", resp.Header.Get("Content-Type"))
	}

	return resp.StatusCode, body, nil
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

func assertLoadTimeout(client *http.Client, baseURL, keyID string, secret []byte, serviceID string) {
	idempotency, err := newRequestID()
	if err != nil {
		fatalf("idempotency key: %v", err)
	}

	payload := []byte(`{"model":"smoke-delayed-model"}`)
	status, body, err := signedCall(
		client, baseURL, keyID, secret, http.MethodPost,
		"/v1/services/"+serviceID+"/models/load", idempotency, payload,
	)
	if err != nil {
		fatalf("load: %v", err)
	}
	if status != http.StatusAccepted {
		fatalf("load status = %d: %s", status, bytes.TrimSpace(body))
	}

	var accepted struct {
		Operation struct {
			ID string `json:"id"`
		} `json:"operation"`
	}
	if err := json.Unmarshal(body, &accepted); err != nil || accepted.Operation.ID == "" {
		fatalf("decode load operation: %v (%s)", err, bytes.TrimSpace(body))
	}

	deadline := time.Now().Add(30 * time.Second)
	for time.Now().Before(deadline) {
		body, err := signedRequest(client, baseURL, keyID, secret, http.MethodGet, "/v1/operations/"+accepted.Operation.ID)
		if err != nil {
			fatalf("read load operation: %v", err)
		}

		var operation struct {
			Operation struct {
				State     string `json:"state"`
				ErrorCode string `json:"error_code"`
				Message   string `json:"message"`
			} `json:"operation"`
		}
		if err := json.Unmarshal(body, &operation); err != nil {
			fatalf("decode load operation: %v", err)
		}

		switch operation.Operation.State {
		case "failed":
			if operation.Operation.ErrorCode != "upstream_timeout" {
				fatalf("load error code = %q, want upstream_timeout", operation.Operation.ErrorCode)
			}
			if operation.Operation.Message != inventory.LoadTimeoutMessage {
				fatalf("load message = %q, want the timeout message", operation.Operation.Message)
			}

			fmt.Printf("agent load timeout smoke: OK (state=failed, code=%s)\n", operation.Operation.ErrorCode)
			return
		case "succeeded", "noop", "unknown":
			fatalf("load operation = %s, want a timeout failure", operation.Operation.State)
		}

		time.Sleep(100 * time.Millisecond)
	}

	fatalf("load operation did not finish before the smoke deadline")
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
