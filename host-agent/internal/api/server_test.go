package api

import (
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/bkmcoding/nulaunchpad/host-agent/internal/audit"
	"github.com/bkmcoding/nulaunchpad/host-agent/internal/auth"
	"github.com/bkmcoding/nulaunchpad/host-agent/internal/config"
	"github.com/bkmcoding/nulaunchpad/host-agent/internal/health"
	"github.com/bkmcoding/nulaunchpad/host-agent/internal/inventory"
	"github.com/bkmcoding/nulaunchpad/host-agent/internal/launchd"
	"github.com/bkmcoding/nulaunchpad/host-agent/internal/metrics"
	"github.com/bkmcoding/nulaunchpad/host-agent/internal/operations"
)

type testReplay struct {
	seen map[string]bool
}

func (r *testReplay) Accept(keyID, nonce string, _ time.Time) (bool, error) {
	key := keyID + "\x00" + nonce
	if r.seen[key] {
		return false, nil
	}
	r.seen[key] = true

	return true, nil
}

func TestReadOnlyEndpoints(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer backend.Close()

	cfg := config.Config{
		Services: []config.Service{
			{
				ID:      "llm",
				Name:    "Local LLM",
				Kind:    "http",
				Actions: []string{"health"},
				Health: &config.HealthConfig{
					URL:       backend.URL,
					TimeoutMS: 1000,
				},
			},
		},
	}

	server := New(cfg, map[string][]byte{"nlp-test-1": []byte("01234567890123456789012345678901")}, &testReplay{seen: map[string]bool{}}, nil)
	server.Now = func() time.Time { return time.Unix(1763139200, 0).UTC() }
	server.Probe = health.NewProbe()

	httpServer := httptest.NewServer(server.Handler())
	defer httpServer.Close()

	hostResponse := doSignedRequest(t, httpServer.URL, http.MethodGet, "/v1/host", "550e8400-e29b-41d4-a716-446655440000", "4pXr9c2K8mQz7sV1nB6tLw", "")
	if hostResponse.StatusCode != http.StatusOK {
		t.Fatalf("host status = %d", hostResponse.StatusCode)
	}
	if hostResponse.Header.Get(auth.HeaderRequestID) != "550e8400-e29b-41d4-a716-446655440000" {
		t.Fatalf("request id header = %q", hostResponse.Header.Get(auth.HeaderRequestID))
	}
	hostBody := readJSON(t, hostResponse)
	if hostBody["api_version"] != "1.3" || hostBody["signing_revision"] != float64(2) {
		t.Fatalf("host body = %#v", hostBody)
	}
	capabilities := hostBody["capabilities"].([]any)
	if !containsString(capabilities, "metrics.host") {
		t.Fatalf("capabilities = %#v, want metrics.host", capabilities)
	}
	if !strings.Contains(hostBody["capabilities"].([]any)[0].(string), "health.http") {
		t.Fatalf("capabilities = %#v", hostBody["capabilities"])
	}

	servicesResponse := doSignedRequest(t, httpServer.URL, http.MethodGet, "/v1/services", "6ba7b810-9dad-41d1-80b4-00c04fd430c8", "J9mK2pQ7sV4xN8cR1tY6uA", "")
	servicesBody := readJSON(t, servicesResponse)
	services := servicesBody["services"].([]any)
	if len(services) != 1 {
		t.Fatalf("services = %#v", services)
	}
	service := services[0].(map[string]any)
	if service["id"] != "llm" || service["state"] != "unknown" {
		t.Fatalf("service = %#v", service)
	}

	healthResponse := doSignedRequest(t, httpServer.URL, http.MethodPost, "/v1/services/llm/health", "7c9e6679-7425-40de-944b-e07fc1f90ae7", "Q2wE5rT8yU1iO4pA7sD0fG", "")
	healthBody := readJSON(t, healthResponse)
	result := healthBody["health"].(map[string]any)
	if result["state"] != "up" {
		t.Fatalf("health = %#v", result)
	}

	startResponse := doSignedRequest(t, httpServer.URL, http.MethodPost, "/v1/services/llm/start", "9b2f6c1e-3a4d-4e5f-8a7b-1c2d3e4f5a6b", "5tQ2wR8mK4pL9sV3xZ7bCg", "")
	if startResponse.StatusCode != http.StatusBadRequest {
		t.Fatalf("start status = %d, want 400 for a missing idempotency key", startResponse.StatusCode)
	}
}

type fakeLaunchdRunner struct {
	mu      sync.Mutex
	loaded  bool
	running bool
	command []string
}

func (r *fakeLaunchdRunner) Print(_ context.Context, _ string) (string, string, int, error) {
	r.mu.Lock()
	defer r.mu.Unlock()

	if !r.loaded {
		return "", "Could not find service", 113, nil
	}
	if r.running {
		return "state = running\npid = 1234\n", "", 0, nil
	}

	return "state = not running\nlast exit code = 0\n", "", 0, nil
}

func (r *fakeLaunchdRunner) Command(_ context.Context, action, _, _ string) (string, string, int, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	r.command = append(r.command, action)

	switch action {
	case "bootstrap":
		r.loaded = true
	case "kickstart":
		r.loaded = true
		r.running = true
	case "bootout":
		r.loaded = false
		r.running = false
	}

	return "", "", 0, nil
}

func TestSignedStartStopAndOperationPolling(t *testing.T) {
	home := t.TempDir()
	agents := filepath.Join(home, "Library", "LaunchAgents")
	if err := os.MkdirAll(agents, 0o700); err != nil {
		t.Fatal(err)
	}
	plistPath := filepath.Join(agents, "com.example.llm.plist")
	plist := `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>Label</key><string>com.example.llm</string></dict></plist>`
	if err := os.WriteFile(plistPath, []byte(plist), 0o600); err != nil {
		t.Fatal(err)
	}

	operationPath := filepath.Join(t.TempDir(), "operations.json")
	store, _, err := operations.Open(operationPath)
	if err != nil {
		t.Fatal(err)
	}
	auditPath := filepath.Join(t.TempDir(), "audit.jsonl")
	auditor, err := audit.Open(auditPath)
	if err != nil {
		t.Fatal(err)
	}
	defer auditor.Close()

	cfg := config.Config{Services: []config.Service{{
		ID:      "llm",
		Name:    "Local LLM",
		Kind:    "launchd",
		Actions: []string{"health", "start", "stop"},
		Label:   "com.example.llm",
		Plist:   plistPath,
	}}}
	runner := &fakeLaunchdRunner{}
	server := New(cfg, map[string][]byte{"nlp-test-1": []byte("01234567890123456789012345678901")}, &testReplay{seen: map[string]bool{}}, auditor)
	server.HomeDir = home
	server.UID = os.Getuid()
	server.Operations = store
	server.OperationTimeout = 2 * time.Second
	server.PollInterval = 5 * time.Millisecond
	server.Launchd = launchd.Provider{UID: server.UID, Runner: runner}

	httpServer := httptest.NewServer(server.Handler())
	defer httpServer.Close()

	startID := "9b2f6c1e-3a4d-4e5f-8a7b-1c2d3e4f5a6b"
	start := doSignedControl(t, httpServer.URL, "/v1/services/llm/start", "7c9e6679-7425-40de-944b-e07fc1f90ae7", "Q2wE5rT8yU1iO4pA7sD0fG", startID)
	if start.StatusCode != http.StatusAccepted {
		t.Fatalf("start status = %d: %s", start.StatusCode, readRaw(t, start))
	}
	operation := readJSON(t, start)["operation"].(map[string]any)
	operationID := operation["id"].(string)

	if terminal := waitForOperation(t, httpServer.URL, operationID, 2*time.Second); terminal["state"] != "succeeded" {
		t.Fatalf("start operation = %#v", terminal)
	}
	if len(runner.command) != 2 || runner.command[0] != "bootstrap" || runner.command[1] != "kickstart" {
		t.Fatalf("start commands = %#v", runner.command)
	}

	stopID := "0f1e2d3c-4b5a-4968-8776-5a4b3c2d1e0f"
	stop := doSignedControl(t, httpServer.URL, "/v1/services/llm/stop", "550e8400-e29b-41d4-a716-446655440000", "5tQ2wR8mK4pL9sV3xZ7bCg", stopID)
	if stop.StatusCode != http.StatusAccepted {
		t.Fatalf("stop status = %d: %s", stop.StatusCode, readRaw(t, stop))
	}
	stopOperation := readJSON(t, stop)["operation"].(map[string]any)
	if terminal := waitForOperation(t, httpServer.URL, stopOperation["id"].(string), 2*time.Second); terminal["state"] != "succeeded" {
		t.Fatalf("stop operation = %#v", terminal)
	}
	if len(runner.command) != 3 || runner.command[2] != "bootout" {
		t.Fatalf("stop commands = %#v", runner.command)
	}

	duplicate := doSignedControl(t, httpServer.URL, "/v1/services/llm/start", "6ba7b810-9dad-41d1-80b4-00c04fd430c8", "J9mK2pQ7sV4xN8cR1tY6uA", startID)
	if duplicate.StatusCode != http.StatusAccepted {
		t.Fatalf("duplicate status = %d", duplicate.StatusCode)
	}
	if duplicateOperation := readJSON(t, duplicate)["operation"].(map[string]any); duplicateOperation["id"] != operationID {
		t.Fatalf("duplicate operation = %#v, want %s", duplicateOperation["id"], operationID)
	}

	rawAudit, err := os.ReadFile(auditPath)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(rawAudit), `"result":"accepted"`) || !strings.Contains(string(rawAudit), `"result":"succeeded"`) {
		t.Fatalf("audit log missing accepted/succeeded: %s", rawAudit)
	}
}

func waitForOperation(t *testing.T, base, id string, timeout time.Duration) map[string]any {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		response := doSignedGet(t, base, "/v1/operations/"+id)
		if response.StatusCode != http.StatusOK {
			t.Fatalf("operation status = %d: %s", response.StatusCode, readRaw(t, response))
		}
		operation := readJSON(t, response)["operation"].(map[string]any)
		switch operation["state"] {
		case "succeeded", "failed", "noop", "unknown":
			return operation
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("operation %s did not finish", id)

	return nil
}

// waitForModelOperation polls with the fixed timestamp the model tests use for
// their server clock, unlike waitForOperation which signs with the real clock.
func waitForModelOperation(t *testing.T, base, id string, timeout time.Duration) map[string]any {
	t.Helper()
	deadline := time.Now().Add(timeout)
	for time.Now().Before(deadline) {
		requestID := fmt.Sprintf("%08x-0000-4000-8000-%012x", time.Now().UnixNano()&0xffffffff, time.Now().UnixNano()&0xffffffffffff)
		response := doSignedRequest(t, base, http.MethodGet, "/v1/operations/"+id, requestID, testNonce(t), "")
		if response.StatusCode != http.StatusOK {
			t.Fatalf("operation status = %d: %s", response.StatusCode, readRaw(t, response))
		}
		operation := readJSON(t, response)["operation"].(map[string]any)
		switch operation["state"] {
		case "succeeded", "failed", "noop", "unknown":
			return operation
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("operation %s did not finish", id)

	return nil
}

func doSignedGet(t *testing.T, base, path string) *http.Response {
	t.Helper()

	requestID := fmt.Sprintf("%08x-0000-4000-8000-%012x", time.Now().UnixNano()&0xffffffff, time.Now().UnixNano()&0xffffffffffff)
	nonce := testNonce(t)
	timestamp := time.Now().Unix()
	signature := auth.Sign(http.MethodGet, path, "nlp-test-1", timestamp, nonce, requestID, "", nil, []byte("01234567890123456789012345678901"))
	request, err := http.NewRequest(http.MethodGet, base+path, nil)
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set(auth.HeaderKeyID, "nlp-test-1")
	request.Header.Set(auth.HeaderTimestamp, strconv.FormatInt(timestamp, 10))
	request.Header.Set(auth.HeaderNonce, nonce)
	request.Header.Set(auth.HeaderRequestID, requestID)
	request.Header.Set(auth.HeaderSignature, signature)

	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}

	return response
}

func testNonce(t *testing.T) string {
	t.Helper()
	raw := make([]byte, 16)
	if _, err := rand.Read(raw); err != nil {
		t.Fatal(err)
	}

	return base64.RawURLEncoding.EncodeToString(raw)
}

func doSignedControl(t *testing.T, base, path, requestID, nonce, idempotency string) *http.Response {
	t.Helper()

	timestamp := time.Now().Unix()
	signature := auth.Sign(http.MethodPost, path, "nlp-test-1", timestamp, nonce, requestID, idempotency, nil, []byte("01234567890123456789012345678901"))
	request, err := http.NewRequest(http.MethodPost, base+path, nil)
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set(auth.HeaderKeyID, "nlp-test-1")
	request.Header.Set(auth.HeaderTimestamp, strconv.FormatInt(timestamp, 10))
	request.Header.Set(auth.HeaderNonce, nonce)
	request.Header.Set(auth.HeaderRequestID, requestID)
	request.Header.Set(auth.HeaderSignature, signature)
	request.Header.Set(auth.HeaderIdempotency, idempotency)

	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}

	return response
}

func readRaw(t *testing.T, response *http.Response) string {
	t.Helper()
	defer response.Body.Close()
	raw, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatal(err)
	}

	return string(raw)
}

func TestRejectsInvalidSignatureAndEchoesRequestID(t *testing.T) {
	cfg := config.Config{}
	server := New(cfg, map[string][]byte{"nlp-test-1": []byte("01234567890123456789012345678901")}, &testReplay{seen: map[string]bool{}}, nil)
	server.Now = func() time.Time { return time.Unix(1763139200, 0).UTC() }
	httpServer := httptest.NewServer(server.Handler())
	defer httpServer.Close()

	request, err := http.NewRequest(http.MethodGet, httpServer.URL+"/v1/host", nil)
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set(auth.HeaderKeyID, "nlp-test-1")
	request.Header.Set(auth.HeaderTimestamp, "1763139200")
	request.Header.Set(auth.HeaderNonce, "4pXr9c2K8mQz7sV1nB6tLw")
	request.Header.Set(auth.HeaderRequestID, "550e8400-e29b-41d4-a716-446655440000")
	request.Header.Set(auth.HeaderSignature, "not-a-valid-signature")

	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()

	if response.StatusCode != http.StatusUnauthorized {
		t.Fatalf("status = %d, want 401", response.StatusCode)
	}
	if response.Header.Get(auth.HeaderRequestID) != "550e8400-e29b-41d4-a716-446655440000" {
		t.Fatalf("request id header = %q", response.Header.Get(auth.HeaderRequestID))
	}

	body := readJSON(t, response)
	errorBody := body["error"].(map[string]any)
	if errorBody["request_id"] != "550e8400-e29b-41d4-a716-446655440000" {
		t.Fatalf("error request id = %#v", errorBody["request_id"])
	}
}

func TestRejectsNonEmptyBody(t *testing.T) {
	cfg := config.Config{}
	server := New(cfg, map[string][]byte{"nlp-test-1": []byte("01234567890123456789012345678901")}, &testReplay{seen: map[string]bool{}}, nil)
	server.Now = func() time.Time { return time.Unix(1763139200, 0).UTC() }
	httpServer := httptest.NewServer(server.Handler())
	defer httpServer.Close()

	request, err := http.NewRequest(http.MethodPost, httpServer.URL+"/v1/services/llm/health", strings.NewReader("{}"))
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set(auth.HeaderKeyID, "nlp-test-1")
	request.Header.Set(auth.HeaderTimestamp, "1763139200")
	request.Header.Set(auth.HeaderNonce, "4pXr9c2K8mQz7sV1nB6tLw")
	request.Header.Set(auth.HeaderRequestID, "550e8400-e29b-41d4-a716-446655440000")

	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}
	defer response.Body.Close()

	if response.StatusCode != http.StatusBadRequest {
		t.Fatalf("status = %d, want 400", response.StatusCode)
	}
}

type stubCommandRunner struct {
	outputs map[string]string
}

func (s stubCommandRunner) Output(_ context.Context, name string, _ ...string) ([]byte, error) {
	if output, ok := s.outputs[name]; ok {
		return []byte(output), nil
	}

	return nil, errors.New("command unavailable")
}

func containsString(values []any, want string) bool {
	for _, value := range values {
		if candidate, ok := value.(string); ok && candidate == want {
			return true
		}
	}

	return false
}

func TestHostMetricsEndpoint(t *testing.T) {
	cfg := config.Config{Services: []config.Service{{
		ID:      "llm",
		Name:    "Local LLM",
		Kind:    "http",
		Actions: []string{"health"},
		Health:  &config.HealthConfig{URL: "http://127.0.0.1:9/health", TimeoutMS: 1000},
	}}}

	server := New(cfg, map[string][]byte{"nlp-test-1": []byte("01234567890123456789012345678901")}, &testReplay{seen: map[string]bool{}}, nil)
	server.Now = func() time.Time { return time.Unix(1763139200, 0).UTC() }
	server.Metrics = &metrics.Sampler{
		Runner: stubCommandRunner{outputs: map[string]string{
			"/usr/bin/top":     "Load Avg: 1.00, 2.00, 3.00\nCPU usage: 10.0% user, 10.0% sys, 80.0% idle\nPhysMem: 8G used (1G wired), 8G unused.\n",
			"/usr/sbin/sysctl": "17179869184\n8\ntotal = 0.00M  used = 0.00M  free = 0.00M\n{ sec = 1763135600, usec = 0 } Fri Nov 14 00:00:00 2026\n",
			"/usr/sbin/ioreg":  "\"Device Utilization %\"=42,\"In use system memory\"=1048576,\"model\" = \"Example GPU\"\n",
			"/usr/bin/sw_vers": "27.2\n",
		}},
		TTL: time.Minute,
		Now: func() time.Time { return time.Unix(1763139200, 0) },
	}

	httpServer := httptest.NewServer(server.Handler())
	defer httpServer.Close()

	response := doSignedRequest(t, httpServer.URL, http.MethodGet, "/v1/host/metrics", "550e8400-e29b-41d4-a716-446655440000", "Q2wE5rT8yU1iO4pA7sD0fG", "")
	if response.StatusCode != http.StatusOK {
		t.Fatalf("metrics status = %d", response.StatusCode)
	}

	body := readJSON(t, response)
	reading := body["metrics"].(map[string]any)
	cpu := reading["cpu"].(map[string]any)
	if cpu["usage_percent"] != 20.0 {
		t.Fatalf("cpu = %#v", cpu)
	}
	gpu := reading["gpu"].(map[string]any)
	if gpu["utilization_percent"] != 42.0 || gpu["model"] != "Example GPU" {
		t.Fatalf("gpu = %#v", gpu)
	}
	memory := reading["memory"].(map[string]any)
	if memory["total_bytes"] != float64(17179869184) {
		t.Fatalf("memory = %#v", memory)
	}
}

func TestModelControlForwardsLoadAndUnload(t *testing.T) {
	var paths []string
	var bodies []map[string]string

	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]string
		_ = json.NewDecoder(r.Body).Decode(&body)
		paths = append(paths, r.URL.Path)
		bodies = append(bodies, body)

		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"instance_id":"local-llm","status":"loaded","load_time_seconds":12.5}`))
	}))
	defer backend.Close()

	cfg := config.Config{Services: []config.Service{{
		ID:      "lmstudio",
		Name:    "LM Studio",
		Kind:    "http",
		Actions: []string{"models", "load", "unload"},
		Models:  &config.ModelsConfig{URL: backend.URL + "/api/v0/models", TimeoutMS: 1000, LoadTimeoutMS: 5000},
	}}}

	server := New(cfg, map[string][]byte{"nlp-test-1": []byte("01234567890123456789012345678901")}, &testReplay{seen: map[string]bool{}}, nil)
	server.Now = func() time.Time { return time.Unix(1763139200, 0).UTC() }
	store, _, err := operations.Open(filepath.Join(t.TempDir(), "operations.json"))
	if err != nil {
		t.Fatal(err)
	}
	server.Operations = store

	httpServer := httptest.NewServer(server.Handler())
	defer httpServer.Close()

	load := doSignedModelControl(t, httpServer.URL, "/v1/services/lmstudio/models/load", "550e8400-e29b-41d4-a716-446655440000", "Q2wE5rT8yU1iO4pA7sD0fG", "8f14e45f-ceea-467f-a8d3-1b1f0f0b7a01", `{"model":"local-llm"}`)
	if load.StatusCode != http.StatusAccepted {
		t.Fatalf("load status = %d", load.StatusCode)
	}
	loadID := readJSON(t, load)["operation"].(map[string]any)["id"].(string)
	if terminal := waitForModelOperation(t, httpServer.URL, loadID, 2*time.Second); terminal["state"] != "succeeded" {
		t.Fatalf("load operation = %#v", terminal)
	}

	unload := doSignedModelControl(t, httpServer.URL, "/v1/services/lmstudio/models/unload", "6ba7b810-9dad-41d1-80b4-00c04fd430c8", "J9mK2pQ7sV4xN8cR1tY6uA", "c9f0f895-fb98-4c3b-8f0d-2f0b1c1c1c02", `{"instance_id":"local-llm"}`)
	if unload.StatusCode != http.StatusAccepted {
		t.Fatalf("unload status = %d", unload.StatusCode)
	}
	unloadID := readJSON(t, unload)["operation"].(map[string]any)["id"].(string)
	if terminal := waitForModelOperation(t, httpServer.URL, unloadID, 2*time.Second); terminal["state"] != "succeeded" {
		t.Fatalf("unload operation = %#v", terminal)
	}

	if len(paths) != 2 || paths[0] != "/api/v1/models/load" || paths[1] != "/api/v1/models/unload" {
		t.Fatalf("upstream paths = %#v", paths)
	}
	if bodies[0]["model"] != "local-llm" || bodies[1]["instance_id"] != "local-llm" {
		t.Fatalf("upstream bodies = %#v", bodies)
	}
}

func TestModelSwapUnloadsBeforeLoading(t *testing.T) {
	var paths []string
	var bodies []map[string]any

	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		_ = json.NewDecoder(r.Body).Decode(&body)
		paths = append(paths, r.URL.Path)
		bodies = append(bodies, body)

		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"instance_id":"local-tts","status":"loaded"}`))
	}))
	defer backend.Close()

	cfg := config.Config{Services: []config.Service{{
		ID:      "lmstudio",
		Name:    "LM Studio",
		Kind:    "http",
		Actions: []string{"models", "load", "unload"},
		Models:  &config.ModelsConfig{URL: backend.URL + "/api/v0/models", TimeoutMS: 1000, LoadTimeoutMS: 5000},
	}}}

	server := New(cfg, map[string][]byte{"nlp-test-1": []byte("01234567890123456789012345678901")}, &testReplay{seen: map[string]bool{}}, nil)
	server.Now = func() time.Time { return time.Unix(1763139200, 0).UTC() }
	store, _, err := operations.Open(filepath.Join(t.TempDir(), "operations.json"))
	if err != nil {
		t.Fatal(err)
	}
	server.Operations = store

	httpServer := httptest.NewServer(server.Handler())
	defer httpServer.Close()

	swap := doSignedModelControl(t, httpServer.URL, "/v1/services/lmstudio/models/swap", "550e8400-e29b-41d4-a716-446655440040", testNonce(t), "8f14e45f-ceea-467f-a8d3-1b1f0f0b7a40", `{"model":"local-tts","instance_id":"local-llm","context_length":8192,"flash_attention":true}`)
	if swap.StatusCode != http.StatusAccepted {
		t.Fatalf("swap status = %d: %s", swap.StatusCode, readRaw(t, swap))
	}
	accepted := readJSON(t, swap)["operation"].(map[string]any)
	if accepted["action"] != "swap" {
		t.Fatalf("swap operation action = %#v", accepted["action"])
	}
	swapID := accepted["id"].(string)

	terminal := waitForModelOperation(t, httpServer.URL, swapID, 3*time.Second)
	if terminal["state"] != "succeeded" {
		t.Fatalf("swap operation = %#v", terminal)
	}
	if len(paths) != 2 || paths[0] != "/api/v1/models/unload" || paths[1] != "/api/v1/models/load" {
		t.Fatalf("swap upstream paths = %#v, want unload then load", paths)
	}
	if bodies[0]["instance_id"] != "local-llm" {
		t.Fatalf("swap unload body = %#v", bodies[0])
	}
	if bodies[1]["model"] != "local-tts" ||
		bodies[1]["context_length"] != float64(8192) ||
		bodies[1]["flash_attention"] != true {
		t.Fatalf("swap load body = %#v", bodies[1])
	}
}

func TestModelSwapStopsWhenUnloadFails(t *testing.T) {
	loaded := false
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/api/v1/models/load" {
			loaded = true
		}
		w.WriteHeader(http.StatusInternalServerError)
	}))
	defer backend.Close()

	cfg := config.Config{Services: []config.Service{{
		ID:      "lmstudio",
		Name:    "LM Studio",
		Kind:    "http",
		Actions: []string{"models", "load", "unload"},
		Models:  &config.ModelsConfig{URL: backend.URL + "/api/v0/models", TimeoutMS: 1000, LoadTimeoutMS: 5000},
	}}}

	server := New(cfg, map[string][]byte{"nlp-test-1": []byte("01234567890123456789012345678901")}, &testReplay{seen: map[string]bool{}}, nil)
	server.Now = func() time.Time { return time.Unix(1763139200, 0).UTC() }
	store, _, err := operations.Open(filepath.Join(t.TempDir(), "operations.json"))
	if err != nil {
		t.Fatal(err)
	}
	server.Operations = store

	httpServer := httptest.NewServer(server.Handler())
	defer httpServer.Close()

	swap := doSignedModelControl(t, httpServer.URL, "/v1/services/lmstudio/models/swap", "550e8400-e29b-41d4-a716-446655440041", testNonce(t), "8f14e45f-ceea-467f-a8d3-1b1f0f0b7a41", `{"model":"local-tts","instance_id":"local-llm"}`)
	if swap.StatusCode != http.StatusAccepted {
		t.Fatalf("swap status = %d: %s", swap.StatusCode, readRaw(t, swap))
	}
	swapID := readJSON(t, swap)["operation"].(map[string]any)["id"].(string)

	terminal := waitForModelOperation(t, httpServer.URL, swapID, 3*time.Second)
	if terminal["state"] != "failed" {
		t.Fatalf("swap operation = %#v", terminal)
	}
	if loaded {
		t.Fatal("the target was loaded even though the current model did not unload")
	}
}

func TestModelSwapRequiresBothControlActions(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer backend.Close()

	cfg := config.Config{Services: []config.Service{{
		ID:      "lmstudio",
		Name:    "LM Studio",
		Kind:    "http",
		Actions: []string{"models", "load"},
		Models:  &config.ModelsConfig{URL: backend.URL + "/api/v0/models", TimeoutMS: 1000, LoadTimeoutMS: 5000},
	}}}

	server := New(cfg, map[string][]byte{"nlp-test-1": []byte("01234567890123456789012345678901")}, &testReplay{seen: map[string]bool{}}, nil)
	server.Now = func() time.Time { return time.Unix(1763139200, 0).UTC() }

	httpServer := httptest.NewServer(server.Handler())
	defer httpServer.Close()

	swap := doSignedModelControl(t, httpServer.URL, "/v1/services/lmstudio/models/swap", "550e8400-e29b-41d4-a716-446655440042", testNonce(t), "8f14e45f-ceea-467f-a8d3-1b1f0f0b7a42", `{"model":"local-tts","instance_id":"local-llm"}`)
	if swap.StatusCode != http.StatusForbidden {
		t.Fatalf("swap without unload status = %d, want 403: %s", swap.StatusCode, readRaw(t, swap))
	}
}

func TestModelControlRecordsALoadTimeout(t *testing.T) {
	release := make(chan struct{})
	backend := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		select {
		case <-release:
		case <-r.Context().Done():
		}
	}))
	defer backend.Close()
	defer close(release)

	cfg := config.Config{Services: []config.Service{{
		ID:      "lmstudio",
		Name:    "LM Studio",
		Kind:    "http",
		Actions: []string{"models", "load"},
		Models:  &config.ModelsConfig{URL: backend.URL + "/api/v0/models", TimeoutMS: 1000, LoadTimeoutMS: 500},
	}}}

	server := New(cfg, map[string][]byte{"nlp-test-1": []byte("01234567890123456789012345678901")}, &testReplay{seen: map[string]bool{}}, nil)
	server.Now = func() time.Time { return time.Unix(1763139200, 0).UTC() }
	store, _, err := operations.Open(filepath.Join(t.TempDir(), "operations.json"))
	if err != nil {
		t.Fatal(err)
	}
	server.Operations = store

	httpServer := httptest.NewServer(server.Handler())
	defer httpServer.Close()

	load := doSignedModelControl(t, httpServer.URL, "/v1/services/lmstudio/models/load", "550e8400-e29b-41d4-a716-446655440020", testNonce(t), "8f14e45f-ceea-467f-a8d3-1b1f0f0b7a20", `{"model":"local-llm"}`)
	if load.StatusCode != http.StatusAccepted {
		t.Fatalf("load status = %d: %s", load.StatusCode, readRaw(t, load))
	}
	loadID := readJSON(t, load)["operation"].(map[string]any)["id"].(string)

	terminal := waitForModelOperation(t, httpServer.URL, loadID, 3*time.Second)
	if terminal["state"] != "failed" {
		t.Fatalf("load operation = %#v", terminal)
	}
	if terminal["error_code"] != "upstream_timeout" {
		t.Fatalf("error code = %#v, want upstream_timeout", terminal["error_code"])
	}
	if terminal["message"] != inventory.LoadTimeoutMessage {
		t.Fatalf("message = %#v, want the load timeout message", terminal["message"])
	}
}

func TestModelControlRecordsAnUnloadTimeout(t *testing.T) {
	release := make(chan struct{})
	backend := httptest.NewServer(http.HandlerFunc(func(_ http.ResponseWriter, r *http.Request) {
		select {
		case <-release:
		case <-r.Context().Done():
		}
	}))
	defer backend.Close()
	defer close(release)

	cfg := config.Config{Services: []config.Service{{
		ID:      "lmstudio",
		Name:    "LM Studio",
		Kind:    "http",
		Actions: []string{"models", "unload"},
		Models:  &config.ModelsConfig{URL: backend.URL + "/api/v0/models", TimeoutMS: 1000, LoadTimeoutMS: 500},
	}}}

	server := New(cfg, map[string][]byte{"nlp-test-1": []byte("01234567890123456789012345678901")}, &testReplay{seen: map[string]bool{}}, nil)
	server.Now = func() time.Time { return time.Unix(1763139200, 0).UTC() }
	store, _, err := operations.Open(filepath.Join(t.TempDir(), "operations.json"))
	if err != nil {
		t.Fatal(err)
	}
	server.Operations = store

	httpServer := httptest.NewServer(server.Handler())
	defer httpServer.Close()

	unload := doSignedModelControl(t, httpServer.URL, "/v1/services/lmstudio/models/unload", "550e8400-e29b-41d4-a716-446655440021", testNonce(t), "8f14e45f-ceea-467f-a8d3-1b1f0f0b7a21", `{"instance_id":"local-llm"}`)
	if unload.StatusCode != http.StatusAccepted {
		t.Fatalf("unload status = %d: %s", unload.StatusCode, readRaw(t, unload))
	}
	unloadID := readJSON(t, unload)["operation"].(map[string]any)["id"].(string)

	terminal := waitForModelOperation(t, httpServer.URL, unloadID, 3*time.Second)
	if terminal["state"] != "failed" {
		t.Fatalf("unload operation = %#v", terminal)
	}
	if terminal["error_code"] != "upstream_timeout" {
		t.Fatalf("error code = %#v, want upstream_timeout", terminal["error_code"])
	}
	if terminal["message"] != inventory.UnloadTimeoutMessage {
		t.Fatalf("message = %#v, want the unload timeout message", terminal["message"])
	}
}

func TestModelControlPassesLoadOptions(t *testing.T) {
	requests := make(chan map[string]any, 1)
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		var body map[string]any
		if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
			t.Errorf("decode load body: %v", err)
		}
		requests <- body

		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"instance_id":"local-llm","status":"loaded"}`))
	}))
	defer backend.Close()

	cfg := config.Config{Services: []config.Service{{
		ID:      "lmstudio",
		Name:    "LM Studio",
		Kind:    "http",
		Actions: []string{"models", "load"},
		Models:  &config.ModelsConfig{URL: backend.URL + "/api/v0/models", TimeoutMS: 1000, LoadTimeoutMS: 5000},
	}}}

	server := New(cfg, map[string][]byte{"nlp-test-1": []byte("01234567890123456789012345678901")}, &testReplay{seen: map[string]bool{}}, nil)
	server.Now = func() time.Time { return time.Unix(1763139200, 0).UTC() }
	store, _, err := operations.Open(filepath.Join(t.TempDir(), "operations.json"))
	if err != nil {
		t.Fatal(err)
	}
	server.Operations = store

	httpServer := httptest.NewServer(server.Handler())
	defer httpServer.Close()

	load := doSignedModelControl(t, httpServer.URL, "/v1/services/lmstudio/models/load", "550e8400-e29b-41d4-a716-446655440030", testNonce(t), "8f14e45f-ceea-467f-a8d3-1b1f0f0b7a30", `{"model":"local-llm","context_length":32768,"flash_attention":true,"eval_batch_size":512,"num_experts":8,"offload_kv_cache_to_gpu":false}`)
	if load.StatusCode != http.StatusAccepted {
		t.Fatalf("load status = %d: %s", load.StatusCode, readRaw(t, load))
	}
	loadID := readJSON(t, load)["operation"].(map[string]any)["id"].(string)

	terminal := waitForModelOperation(t, httpServer.URL, loadID, 3*time.Second)
	if terminal["state"] != "succeeded" {
		t.Fatalf("load operation = %#v", terminal)
	}

	select {
	case body := <-requests:
		if body["model"] != "local-llm" ||
			body["context_length"] != float64(32768) ||
			body["flash_attention"] != true ||
			body["eval_batch_size"] != float64(512) ||
			body["num_experts"] != float64(8) ||
			body["offload_kv_cache_to_gpu"] != false {
			t.Fatalf("upstream load body = %#v", body)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("the backend never saw the load request")
	}
}

type estimateRunner struct {
	name   string
	args   []string
	output []byte
	err    error
}

func (r *estimateRunner) Output(context.Context, string, ...string) ([]byte, error) {
	return r.output, r.err
}

func (r *estimateRunner) CombinedOutput(_ context.Context, name string, args ...string) ([]byte, error) {
	r.name = name
	r.args = args

	return r.output, r.err
}

func TestModelEstimateReturnsLMStudioResult(t *testing.T) {
	binary := filepath.Join(t.TempDir(), "lms")
	if err := os.WriteFile(binary, []byte("#!/bin/sh\n"), 0o700); err != nil {
		t.Fatal(err)
	}
	runner := &estimateRunner{output: []byte("Model: local-llm\n" +
		"Context Length: 32,768\n" +
		"Estimated GPU Memory:   1.00 GiB\n" +
		"Estimated Total Memory: 2.00 GiB\n" +
		"Confidence: LOW\n" +
		"Estimate: This model may be loaded based on your resource guardrails settings.\n")}

	cfg := config.Config{Services: []config.Service{{
		ID:      "lmstudio",
		Name:    "LM Studio",
		Kind:    "http",
		Actions: []string{"models"},
		Models:  &config.ModelsConfig{URL: "http://127.0.0.1:1/api/v0/models", TimeoutMS: 1000, LoadTimeoutMS: 5000},
	}}}

	server := New(cfg, map[string][]byte{"nlp-test-1": []byte("01234567890123456789012345678901")}, &testReplay{seen: map[string]bool{}}, nil)
	server.Now = func() time.Time { return time.Unix(1763139200, 0).UTC() }
	server.Inventory.LMSPath = binary
	server.Inventory.Commands = runner

	httpServer := httptest.NewServer(server.Handler())
	defer httpServer.Close()

	response := doSignedRequest(t, httpServer.URL, http.MethodPost, "/v1/services/lmstudio/models/estimate", "8f14e45f-ceea-467f-a8d3-1b1f0f0b7a40", testNonce(t), `{"model":"local-llm","context_length":32768}`)
	if response.StatusCode != http.StatusOK {
		t.Fatalf("estimate status = %d: %s", response.StatusCode, readRaw(t, response))
	}
	body := readJSON(t, response)
	estimate, ok := body["estimate"].(map[string]any)
	if !ok {
		t.Fatalf("estimate response = %#v", body)
	}
	if estimate["total_memory_bytes"] != float64(2<<30) || estimate["gpu_memory_bytes"] != float64(1<<30) {
		t.Fatalf("estimate memory = %#v", estimate)
	}
	if estimate["context_length"] != float64(32768) || estimate["confidence"] != "LOW" {
		t.Fatalf("estimate = %#v", estimate)
	}
	if runner.name != binary || strings.Join(runner.args, " ") != "load --estimate-only --yes --context-length 32768 local-llm" {
		t.Fatalf("estimate command = %q %#v", runner.name, runner.args)
	}

	invalid := doSignedRequest(t, httpServer.URL, http.MethodPost, "/v1/services/lmstudio/models/estimate", "8f14e45f-ceea-467f-a8d3-1b1f0f0b7a41", testNonce(t), `{"model":"local-llm","context_length":0}`)
	if invalid.StatusCode != http.StatusUnprocessableEntity {
		t.Fatalf("invalid estimate status = %d, want 422: %s", invalid.StatusCode, readRaw(t, invalid))
	}
}

func TestModelControlRejectsInvalidLoadOptions(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"instance_id":"local-llm","status":"loaded"}`))
	}))
	defer backend.Close()

	cfg := config.Config{Services: []config.Service{{
		ID:      "lmstudio",
		Name:    "LM Studio",
		Kind:    "http",
		Actions: []string{"models", "load"},
		Models:  &config.ModelsConfig{URL: backend.URL + "/api/v0/models", TimeoutMS: 1000, LoadTimeoutMS: 5000},
	}}}

	server := New(cfg, map[string][]byte{"nlp-test-1": []byte("01234567890123456789012345678901")}, &testReplay{seen: map[string]bool{}}, nil)
	server.Now = func() time.Time { return time.Unix(1763139200, 0).UTC() }
	store, _, err := operations.Open(filepath.Join(t.TempDir(), "operations.json"))
	if err != nil {
		t.Fatal(err)
	}
	server.Operations = store

	httpServer := httptest.NewServer(server.Handler())
	defer httpServer.Close()

	for index, body := range []string{
		`{"model":"local-llm","context_length":0}`,
		`{"model":"local-llm","context_length":10000001}`,
		`{"model":"local-llm","eval_batch_size":0}`,
		`{"model":"local-llm","num_experts":0}`,
	} {
		requestID := fmt.Sprintf("8f14e45f-ceea-467f-a8d3-1b1f0f0b7a3%d", index)
		response := doSignedModelControl(t, httpServer.URL, "/v1/services/lmstudio/models/load", "550e8400-e29b-41d4-a716-446655440031", testNonce(t), requestID, body)
		if response.StatusCode != http.StatusUnprocessableEntity {
			t.Fatalf("body %s status = %d, want 422: %s", body, response.StatusCode, readRaw(t, response))
		}
	}
}

func TestModelControlRejectsInvalidRequests(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusOK)
	}))
	defer backend.Close()

	cfg := config.Config{Services: []config.Service{
		{
			ID:      "lmstudio",
			Name:    "LM Studio",
			Kind:    "http",
			Actions: []string{"models", "load"},
			Models:  &config.ModelsConfig{URL: backend.URL + "/api/v0/models", TimeoutMS: 1000, LoadTimeoutMS: 5000},
		},
		{
			ID:      "llm",
			Name:    "Local LLM",
			Kind:    "http",
			Actions: []string{"health"},
			Health:  &config.HealthConfig{URL: backend.URL, TimeoutMS: 1000},
		},
	}}

	server := New(cfg, map[string][]byte{"nlp-test-1": []byte("01234567890123456789012345678901")}, &testReplay{seen: map[string]bool{}}, nil)
	server.Now = func() time.Time { return time.Unix(1763139200, 0).UTC() }

	httpServer := httptest.NewServer(server.Handler())
	defer httpServer.Close()

	empty := doSignedModelControl(t, httpServer.URL, "/v1/services/lmstudio/models/load", "550e8400-e29b-41d4-a716-446655440000", "Q2wE5rT8yU1iO4pA7sD0fG", "9b2f0c1e-6d3a-4e5f-8a7b-0c1d2e3f4a05", `{"model":""}`)
	if empty.StatusCode != http.StatusUnprocessableEntity {
		t.Fatalf("empty model status = %d", empty.StatusCode)
	}

	forbidden := doSignedModelControl(t, httpServer.URL, "/v1/services/llm/models/load", "6ba7b810-9dad-41d1-80b4-00c04fd430c8", "J9mK2pQ7sV4xN8cR1tY6uA", "d4c0a2b6-1e7f-4a3c-9b8d-5e6f7a8b9c06", `{"model":"local-llm"}`)
	if forbidden.StatusCode != http.StatusForbidden {
		t.Fatalf("forbidden status = %d", forbidden.StatusCode)
	}
}

func doSignedRequest(t *testing.T, base, method, path, requestID, nonce, body string) *http.Response {
	t.Helper()

	timestamp := int64(1763139200)
	signature := auth.Sign(method, path, "nlp-test-1", timestamp, nonce, requestID, "", []byte(body), []byte("01234567890123456789012345678901"))

	request, err := http.NewRequest(method, base+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set(auth.HeaderKeyID, "nlp-test-1")
	request.Header.Set(auth.HeaderTimestamp, "1763139200")
	request.Header.Set(auth.HeaderNonce, nonce)
	request.Header.Set(auth.HeaderRequestID, requestID)
	request.Header.Set(auth.HeaderSignature, signature)

	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}

	return response
}

func doSignedModelControl(t *testing.T, base, path, requestID, nonce, idempotency, body string) *http.Response {
	t.Helper()

	timestamp := int64(1763139200)
	signature := auth.Sign(http.MethodPost, path, "nlp-test-1", timestamp, nonce, requestID, idempotency, []byte(body), []byte("01234567890123456789012345678901"))

	request, err := http.NewRequest(http.MethodPost, base+path, strings.NewReader(body))
	if err != nil {
		t.Fatal(err)
	}
	request.Header.Set(auth.HeaderKeyID, "nlp-test-1")
	request.Header.Set(auth.HeaderTimestamp, "1763139200")
	request.Header.Set(auth.HeaderNonce, nonce)
	request.Header.Set(auth.HeaderRequestID, requestID)
	request.Header.Set(auth.HeaderSignature, signature)
	if idempotency != "" {
		request.Header.Set(auth.HeaderIdempotency, idempotency)
	}

	response, err := http.DefaultClient.Do(request)
	if err != nil {
		t.Fatal(err)
	}

	return response
}

func TestModelControlAcceptsThePanelIdempotencyKey(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"instance_id":"local-llm","status":"loaded"}`))
	}))
	defer backend.Close()

	cfg := config.Config{Services: []config.Service{{
		ID:      "lmstudio",
		Name:    "LM Studio",
		Kind:    "http",
		Actions: []string{"models", "load", "unload"},
		Models:  &config.ModelsConfig{URL: backend.URL + "/api/v0/models", TimeoutMS: 1000, LoadTimeoutMS: 5000},
	}}}

	server := New(cfg, map[string][]byte{"nlp-test-1": []byte("01234567890123456789012345678901")}, &testReplay{seen: map[string]bool{}}, nil)
	server.Now = func() time.Time { return time.Unix(1763139200, 0).UTC() }
	store, _, err := operations.Open(filepath.Join(t.TempDir(), "operations.json"))
	if err != nil {
		t.Fatal(err)
	}
	server.Operations = store

	httpServer := httptest.NewServer(server.Handler())
	defer httpServer.Close()

	accepted := doSignedModelControl(t, httpServer.URL, "/v1/services/lmstudio/models/load", "550e8400-e29b-41d4-a716-446655440000", testNonce(t), "6ba7b810-9dad-41d1-80b4-00c04fd430c8", `{"model":"local-llm"}`)
	if accepted.StatusCode != http.StatusAccepted {
		t.Fatalf("signed control status = %d, want 202", accepted.StatusCode)
	}

	missing := doSignedModelControl(t, httpServer.URL, "/v1/services/lmstudio/models/load", "6ba7b811-9dad-41d1-80b4-00c04fd430c9", testNonce(t), "", `{"model":"local-llm"}`)
	if missing.StatusCode != http.StatusBadRequest {
		t.Fatalf("missing idempotency status = %d, want 400", missing.StatusCode)
	}
}

func TestModelControlRejectsConcurrentOperations(t *testing.T) {
	started := make(chan struct{}, 1)
	release := make(chan struct{})

	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		started <- struct{}{}
		<-release

		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"instance_id":"local-llm","status":"loaded"}`))
	}))
	defer backend.Close()

	cfg := config.Config{Services: []config.Service{{
		ID:      "lmstudio",
		Name:    "LM Studio",
		Kind:    "http",
		Actions: []string{"models", "load", "unload"},
		Models:  &config.ModelsConfig{URL: backend.URL + "/api/v0/models", TimeoutMS: 1000, LoadTimeoutMS: 5000},
	}}}

	server := New(cfg, map[string][]byte{"nlp-test-1": []byte("01234567890123456789012345678901")}, &testReplay{seen: map[string]bool{}}, nil)
	server.Now = func() time.Time { return time.Unix(1763139200, 0).UTC() }
	store, _, err := operations.Open(filepath.Join(t.TempDir(), "operations.json"))
	if err != nil {
		t.Fatal(err)
	}
	server.Operations = store

	httpServer := httptest.NewServer(server.Handler())
	defer httpServer.Close()

	first := doSignedModelControl(t, httpServer.URL, "/v1/services/lmstudio/models/load", "550e8400-e29b-41d4-a716-446655440010", testNonce(t), "8f14e45f-ceea-467f-a8d3-1b1f0f0b7a10", `{"model":"local-llm"}`)
	if first.StatusCode != http.StatusAccepted {
		t.Fatalf("first load status = %d: %s", first.StatusCode, readRaw(t, first))
	}
	firstID := readJSON(t, first)["operation"].(map[string]any)["id"].(string)
	<-started

	conflict := doSignedModelControl(t, httpServer.URL, "/v1/services/lmstudio/models/load", "6ba7b810-9dad-41d1-80b4-00c04fd430c9", testNonce(t), "c9f0f895-fb98-4c3b-8f0d-2f0b1c1c1c11", `{"model":"local-llm"}`)
	if conflict.StatusCode != http.StatusConflict {
		t.Fatalf("concurrent load status = %d: %s", conflict.StatusCode, readRaw(t, conflict))
	}
	if errorBody, _ := readJSON(t, conflict)["error"].(map[string]any); errorBody["code"] != "control_in_progress" {
		t.Fatalf("concurrent load body = %#v", errorBody)
	}

	close(release)
	if terminal := waitForModelOperation(t, httpServer.URL, firstID, 2*time.Second); terminal["state"] != "succeeded" {
		t.Fatalf("first load operation = %#v", terminal)
	}

	second := doSignedModelControl(t, httpServer.URL, "/v1/services/lmstudio/models/load", "6ba7b811-9dad-41d1-80b4-00c04fd430c9", testNonce(t), "c9f0f895-fb98-4c3b-8f0d-2f0b1c1c1c12", `{"model":"local-llm"}`)
	if second.StatusCode != http.StatusAccepted {
		t.Fatalf("load after completion status = %d: %s", second.StatusCode, readRaw(t, second))
	}
}

func readJSON(t *testing.T, response *http.Response) map[string]any {
	t.Helper()
	defer response.Body.Close()

	raw, err := io.ReadAll(response.Body)
	if err != nil {
		t.Fatal(err)
	}

	var body map[string]any
	if err := json.Unmarshal(raw, &body); err != nil {
		t.Fatalf("invalid JSON %q: %v", string(raw), err)
	}

	return body
}

func TestModelsInventoryIsSignedAuditedAndAllowlisted(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v0/models" {
			t.Errorf("path = %q, want /api/v0/models", r.URL.Path)
		}

		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":[
			{"id":"google/gemma-4-e4b","type":"vlm","state":"not-loaded","quantization":"8bit","path":"/Users/private/models/gemma"},
			{"id":"text-embedding-nomic-embed-text-v1.5","type":"embeddings","state":"loaded","quantization":"Q4_K_M"},
			{"id":"google/gemma-4-e4b","type":"vlm","state":"not-loaded"}
		]}`))
	}))
	defer backend.Close()

	auditPath := filepath.Join(t.TempDir(), "audit.jsonl")
	auditor, err := audit.Open(auditPath)
	if err != nil {
		t.Fatal(err)
	}
	defer auditor.Close()

	cfg := config.Config{Services: []config.Service{{
		ID:      "lmstudio",
		Name:    "LM Studio",
		Kind:    "http",
		Actions: []string{"health", "models"},
		Health:  &config.HealthConfig{URL: backend.URL, TimeoutMS: 1000},
		Models:  &config.ModelsConfig{URL: backend.URL + "/api/v0/models", TimeoutMS: 1000, LoadTimeoutMS: 5000},
	}}}

	server := New(cfg, map[string][]byte{"nlp-test-1": []byte("01234567890123456789012345678901")}, &testReplay{seen: map[string]bool{}}, auditor)
	server.Now = func() time.Time { return time.Unix(1763139200, 0).UTC() }

	httpServer := httptest.NewServer(server.Handler())
	defer httpServer.Close()

	response := doSignedRequest(t, httpServer.URL, http.MethodGet, "/v1/services/lmstudio/models", "550e8400-e29b-41d4-a716-446655440000", "4pXr9c2K8mQz7sV1nB6tLw", "")
	raw := readRaw(t, response)
	if response.StatusCode != http.StatusOK {
		t.Fatalf("status = %d: %s", response.StatusCode, raw)
	}
	if strings.Contains(raw, "/Users/private") || strings.Contains(raw, `"path"`) {
		t.Fatalf("response leaked an upstream field: %s", raw)
	}

	var body map[string]any
	if err := json.Unmarshal([]byte(raw), &body); err != nil {
		t.Fatalf("invalid JSON %q: %v", raw, err)
	}
	if body["service_id"] != "lmstudio" || body["message"] != nil {
		t.Fatalf("body = %#v", body)
	}
	if body["load_timeout_ms"] != float64(5000) {
		t.Fatalf("load timeout = %#v, want 5000", body["load_timeout_ms"])
	}

	models := body["models"].([]any)
	if len(models) != 2 {
		t.Fatalf("models = %#v", models)
	}
	first := models[0].(map[string]any)
	if first["id"] != "google/gemma-4-e4b" || first["type"] != "vlm" || first["state"] != "not-loaded" || first["quantization"] != "8bit" {
		t.Fatalf("first model = %#v", first)
	}
	second := models[1].(map[string]any)
	if second["state"] != "loaded" {
		t.Fatalf("second model = %#v", second)
	}

	auditRaw, err := os.ReadFile(auditPath)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(auditRaw), `"event":"models"`) || !strings.Contains(string(auditRaw), `"model_count":2`) {
		t.Fatalf("audit = %s", auditRaw)
	}
}

func TestModelsInventoryReportsUpstreamFailuresAsMessages(t *testing.T) {
	backend := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusServiceUnavailable)
	}))
	defer backend.Close()

	auditPath := filepath.Join(t.TempDir(), "audit.jsonl")
	auditor, err := audit.Open(auditPath)
	if err != nil {
		t.Fatal(err)
	}
	defer auditor.Close()

	cfg := config.Config{Services: []config.Service{{
		ID:      "lmstudio",
		Name:    "LM Studio",
		Kind:    "http",
		Actions: []string{"health", "models"},
		Health:  &config.HealthConfig{URL: backend.URL, TimeoutMS: 1000},
		Models:  &config.ModelsConfig{URL: backend.URL + "/api/v0/models", TimeoutMS: 1000},
	}}}

	server := New(cfg, map[string][]byte{"nlp-test-1": []byte("01234567890123456789012345678901")}, &testReplay{seen: map[string]bool{}}, auditor)
	server.Now = func() time.Time { return time.Unix(1763139200, 0).UTC() }

	httpServer := httptest.NewServer(server.Handler())
	defer httpServer.Close()

	response := doSignedRequest(t, httpServer.URL, http.MethodGet, "/v1/services/lmstudio/models", "7c9e6679-7425-40de-944b-e07fc1f90ae7", "Q2wE5rT8yU1iO4pA7sD0fG", "")
	raw := readRaw(t, response)
	if response.StatusCode != http.StatusOK {
		t.Fatalf("status = %d: %s", response.StatusCode, raw)
	}

	var body map[string]any
	if err := json.Unmarshal([]byte(raw), &body); err != nil {
		t.Fatalf("invalid JSON %q: %v", raw, err)
	}

	message, ok := body["message"].(string)
	if !ok || !strings.Contains(message, "HTTP 503") {
		t.Fatalf("message = %#v", body["message"])
	}
	if models, ok := body["models"].([]any); !ok || len(models) != 0 {
		t.Fatalf("models = %#v", body["models"])
	}

	auditRaw, err := os.ReadFile(auditPath)
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(string(auditRaw), `"result":"error"`) {
		t.Fatalf("audit = %s", auditRaw)
	}
}

func TestModelsActionRequiresAnAllowlistedService(t *testing.T) {
	cfg := config.Config{Services: []config.Service{{
		ID:      "llm",
		Name:    "Local LLM",
		Kind:    "http",
		Actions: []string{"health"},
		Health:  &config.HealthConfig{URL: "http://127.0.0.1:9931/health"},
	}}}

	server := New(cfg, map[string][]byte{"nlp-test-1": []byte("01234567890123456789012345678901")}, &testReplay{seen: map[string]bool{}}, nil)
	server.Now = func() time.Time { return time.Unix(1763139200, 0).UTC() }
	httpServer := httptest.NewServer(server.Handler())
	defer httpServer.Close()

	forbidden := doSignedRequest(t, httpServer.URL, http.MethodGet, "/v1/services/llm/models", "6ba7b810-9dad-41d1-80b4-00c04fd430c8", "J9mK2pQ7sV4xN8cR1tY6uA", "")
	if forbidden.StatusCode != http.StatusForbidden {
		t.Fatalf("status = %d, want 403", forbidden.StatusCode)
	}
	forbidden.Body.Close()

	missing := doSignedRequest(t, httpServer.URL, http.MethodGet, "/v1/services/missing/models", "7c9e6679-7425-40de-944b-e07fc1f90ae7", "Q2wE5rT8yU1iO4pA7sD0fG", "")
	if missing.StatusCode != http.StatusNotFound {
		t.Fatalf("status = %d, want 404", missing.StatusCode)
	}
	missing.Body.Close()
}
