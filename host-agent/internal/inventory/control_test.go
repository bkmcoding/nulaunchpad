package inventory

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"

	"github.com/bkmcoding/nulaunchpad/host-agent/internal/config"
	"github.com/bkmcoding/nulaunchpad/host-agent/internal/version"
)

func TestLoadWaitsForASlowModelResponse(t *testing.T) {
	target := controlTarget(t, func(w http.ResponseWriter, _ *http.Request) {
		time.Sleep(250 * time.Millisecond)
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"instance_id":"local-llm","status":"loaded"}`))
	})
	target.LoadTimeoutMS = 1000

	source := NewSource()
	source.Client = &http.Client{
		Transport: &http.Transport{ResponseHeaderTimeout: 100 * time.Millisecond},
	}

	result, message := source.Load(context.Background(), target, "local-llm")

	if message != "" {
		t.Fatalf("unexpected message: %s", message)
	}
	if result.Status != "loaded" {
		t.Fatalf("unexpected result: %#v", result)
	}
}

func TestLoadReportsALoadTimeoutInsteadOfAnUnreachableServer(t *testing.T) {
	release := make(chan struct{})
	target := controlTarget(t, func(_ http.ResponseWriter, r *http.Request) {
		select {
		case <-release:
		case <-r.Context().Done():
		}
	})
	defer close(release)
	target.LoadTimeoutMS = 500

	_, message := NewSource().Load(context.Background(), target, "local-llm")

	if message != LoadTimeoutMessage {
		t.Fatalf("message = %q, want the load timeout message", message)
	}
}

func TestUnloadReportsAnUnloadTimeoutInsteadOfALoadMessage(t *testing.T) {
	release := make(chan struct{})
	target := controlTarget(t, func(_ http.ResponseWriter, r *http.Request) {
		select {
		case <-release:
		case <-r.Context().Done():
		}
	})
	defer close(release)
	target.LoadTimeoutMS = 500

	_, message := NewSource().Unload(context.Background(), target, "local-llm")

	if message != UnloadTimeoutMessage {
		t.Fatalf("message = %q, want the unload timeout message", message)
	}
	if message == LoadTimeoutMessage {
		t.Fatal("unload timeout reused the load timeout message")
	}
}

func TestLoadStillReportsAnUnreachableServer(t *testing.T) {
	target := config.ModelsConfig{
		URL:           "http://127.0.0.1:1/api/v0/models",
		TimeoutMS:     1000,
		LoadTimeoutMS: 5000,
	}

	_, message := NewSource().Load(context.Background(), target, "local-llm")

	if message != "The LM Studio server could not be reached." {
		t.Fatalf("message = %q", message)
	}
}

func controlTarget(t *testing.T, handler http.HandlerFunc) config.ModelsConfig {
	t.Helper()

	backend := httptest.NewServer(handler)
	t.Cleanup(backend.Close)

	return config.ModelsConfig{
		URL:           backend.URL + "/api/v0/models",
		TimeoutMS:     1000,
		LoadTimeoutMS: 5000,
	}
}

func TestLoadSetsTheAgentUserAgent(t *testing.T) {
	var header string
	target := controlTarget(t, func(w http.ResponseWriter, r *http.Request) {
		header = r.Header.Get("User-Agent")
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"instance_id":"local-llm","status":"loaded"}`))
	})

	_, message := NewSource().Load(context.Background(), target, "local-llm")

	if message != "" {
		t.Fatalf("unexpected message: %s", message)
	}
	if header != version.UserAgent {
		t.Fatalf("user agent = %q, want %q", header, version.UserAgent)
	}
}

func TestLoadMapsADownloadedModelAndReturnsItsInstance(t *testing.T) {
	target := controlTarget(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/api/v1/models/load" {
			t.Errorf("path = %q", r.URL.Path)
		}

		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"instance_id":"local-llm","status":"loaded","load_time_seconds":4.5}`))
	})

	result, message := NewSource().Load(context.Background(), target, "local-llm")

	if message != "" {
		t.Fatalf("unexpected message: %s", message)
	}
	if result.Status != "loaded" || result.InstanceID != "local-llm" || result.Model != "local-llm" {
		t.Fatalf("unexpected result: %#v", result)
	}
	if result.LoadTimeSeconds == nil || *result.LoadTimeSeconds != 4.5 {
		t.Fatalf("unexpected load time: %v", result.LoadTimeSeconds)
	}
}

func TestLoadReportsAnUnknownModelWithoutBlamingTheVersion(t *testing.T) {
	target := controlTarget(t, func(w http.ResponseWriter, _ *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.WriteHeader(http.StatusNotFound)
		_, _ = w.Write([]byte(`{"error":{"type":"model_not_found","message":"Model definitely/not-a-model not found in downloaded models"}}`))
	})

	_, message := NewSource().Load(context.Background(), target, "definitely/not-a-model")

	if !strings.Contains(message, "could not find") {
		t.Fatalf("message = %q, want a missing-model message", message)
	}
	if strings.Contains(message, "0.4.0") {
		t.Fatalf("message = %q, want no version guidance for a known endpoint", message)
	}
}

func TestLoadReportsAnOldBuildForABare404(t *testing.T) {
	target := controlTarget(t, func(w http.ResponseWriter, _ *http.Request) {
		w.WriteHeader(http.StatusNotFound)
	})

	_, message := NewSource().Load(context.Background(), target, "local-llm")

	if !strings.Contains(message, "0.4.0") {
		t.Fatalf("message = %q, want version guidance", message)
	}
}

func TestUnloadSendsTheInstanceAndDefaultsTheStatus(t *testing.T) {
	var body string
	target := controlTarget(t, func(w http.ResponseWriter, r *http.Request) {
		buffer := make([]byte, 128)
		read, _ := r.Body.Read(buffer)
		body = string(buffer[:read])

		if r.URL.Path != "/api/v1/models/unload" {
			t.Errorf("path = %q", r.URL.Path)
		}

		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"instance_id":"local-llm"}`))
	})

	result, message := NewSource().Unload(context.Background(), target, "local-llm")

	if message != "" {
		t.Fatalf("unexpected message: %s", message)
	}
	if result.Status != "unloaded" || result.InstanceID != "local-llm" {
		t.Fatalf("unexpected result: %#v", result)
	}
	if !strings.Contains(body, `"instance_id":"local-llm"`) {
		t.Fatalf("body = %q", body)
	}
}

func TestControlRejectsAnOversizedIdentifierBeforeTheRequest(t *testing.T) {
	called := false
	target := controlTarget(t, func(w http.ResponseWriter, _ *http.Request) {
		called = true
	})

	_, message := NewSource().Load(context.Background(), target, strings.Repeat("a", 201))

	if message == "" {
		t.Fatal("expected an invalid-identifier message")
	}
	if called {
		t.Fatal("an invalid identifier reached LM Studio")
	}
}
