package inventory

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/bkmcoding/nulaunchpad/host-agent/internal/config"
	"github.com/bkmcoding/nulaunchpad/host-agent/internal/version"
)

func fetch(t *testing.T, url string) ([]Model, string) {
	t.Helper()

	return NewSource().Fetch(context.Background(), config.ModelsConfig{URL: url, TimeoutMS: 1000})
}

func TestFetchSetsTheAgentUserAgent(t *testing.T) {
	var header string
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		header = r.Header.Get("User-Agent")
		w.Header().Set("Content-Type", "application/json")
		_, _ = w.Write([]byte(`{"data":[]}`))
	}))
	defer server.Close()

	models, message := fetch(t, server.URL+"/api/v0/models")

	if message != "" || models == nil {
		t.Fatalf("models = %v, message = %q", models, message)
	}
	if header != version.UserAgent {
		t.Fatalf("user agent = %q, want %q", header, version.UserAgent)
	}
}

func TestFetchRejectsInvalidTargetsWithoutARequest(t *testing.T) {
	for _, target := range []string{"", "not-a-url", "ftp://127.0.0.1/api/v0/models"} {
		models, message := fetch(t, target)
		if models != nil || message == "" {
			t.Fatalf("target %q = %v, %q", target, models, message)
		}
	}
}

func TestFetchReportsUpstreamFailures(t *testing.T) {
	cases := map[string]http.HandlerFunc{
		"server error": func(w http.ResponseWriter, _ *http.Request) {
			w.WriteHeader(http.StatusServiceUnavailable)
		},
		"invalid json": func(w http.ResponseWriter, _ *http.Request) {
			_, _ = w.Write([]byte(`{"data":"nope"}`))
		},
		"too large": func(w http.ResponseWriter, _ *http.Request) {
			_, _ = w.Write([]byte(strings.Repeat("x", maxResponseBytes+1)))
		},
	}

	for name, handler := range cases {
		t.Run(name, func(t *testing.T) {
			server := httptest.NewServer(handler)
			defer server.Close()

			models, message := fetch(t, server.URL+"/api/v0/models")
			if models != nil || message == "" {
				t.Fatalf("models = %v, message = %q", models, message)
			}
		})
	}
}

func TestFetchReportsAnUnreachableServer(t *testing.T) {
	models, message := fetch(t, "http://127.0.0.1:1/api/v0/models")
	if models != nil || message != "The LM Studio server could not be reached." {
		t.Fatalf("models = %v, message = %q", models, message)
	}
}

func TestFetchReturnsTwoHundredRealisticEntries(t *testing.T) {
	type upstreamModel struct {
		ID                  string `json:"id"`
		Object              string `json:"object"`
		Type                string `json:"type"`
		Publisher           string `json:"publisher"`
		Arch                string `json:"arch"`
		CompatibilityType   string `json:"compatibility_type"`
		Quantization        string `json:"quantization"`
		State               string `json:"state"`
		MaxContextLength    int    `json:"max_context_length"`
		LoadedContextLength int    `json:"loaded_context_length"`
		ParamsString        string `json:"params_string"`
		SizeBytes           int64  `json:"size_bytes"`
	}

	entries := make([]upstreamModel, 0, maxEntries)
	for index := 1; index <= maxEntries; index++ {
		state := "not-loaded"
		loadedContext := 0
		if index%10 == 0 {
			state = "loaded"
			loadedContext = 32768
		}

		entries = append(entries, upstreamModel{
			ID:                  fmt.Sprintf("lmstudio-community/Qwen2.5-%dB-Instruct-GGUF/Qwen2.5-%dB-Instruct-Q4_K_M.gguf", index, index),
			Object:              "model",
			Type:                "llm",
			Publisher:           "lmstudio-community",
			Arch:                "qwen2",
			CompatibilityType:   "gguf",
			Quantization:        "Q4_K_M",
			State:               state,
			MaxContextLength:    32768,
			LoadedContextLength: loadedContext,
			ParamsString:        fmt.Sprintf("%dB", index),
			SizeBytes:           int64(index) * 1_000_000_000,
		})
	}

	payload, err := json.Marshal(map[string]any{"object": "list", "data": entries})
	if err != nil {
		t.Fatalf("marshal payload: %v", err)
	}
	if len(payload) <= 64*1024 {
		t.Fatalf("payload is %d bytes; it must exceed the old 64 KiB cap", len(payload))
	}

	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write(payload)
	}))
	defer server.Close()

	models, message := fetch(t, server.URL+"/api/v0/models")
	if message != "" {
		t.Fatalf("message = %q", message)
	}
	if len(models) != maxEntries {
		t.Fatalf("len(models) = %d", len(models))
	}
	if models[0].ID != entries[0].ID || models[maxEntries-1].ID != entries[maxEntries-1].ID {
		t.Fatalf("first = %q, last = %q", models[0].ID, models[maxEntries-1].ID)
	}
	if models[0].State != "not-loaded" || models[9].State != "loaded" {
		t.Fatalf("states = %q, %q", models[0].State, models[9].State)
	}
	if models[9].Quantization == nil || *models[9].Quantization != "Q4_K_M" {
		t.Fatalf("quantization = %#v", models[9].Quantization)
	}
}

func TestFetchNormalizesAndCapsEntries(t *testing.T) {
	server := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) {
		_, _ = w.Write([]byte(`{"data":[
			{"id":"  a\n","type":"vlm","state":"loaded","quantization":"Q4"},
			{"id":"a","type":"vlm","state":"loaded"},
			{"id":""},
			{"type":"vlm","state":"loaded"},
			{"id":"b","state":""}
		]}`))
	}))
	defer server.Close()

	models, message := fetch(t, server.URL+"/api/v0/models")
	if message != "" {
		t.Fatalf("message = %q", message)
	}
	if len(models) != 2 {
		t.Fatalf("models = %#v", models)
	}
	if models[0].ID != "a" || models[0].State != "loaded" || models[1].ID != "b" || models[1].State != "unknown" {
		t.Fatalf("models = %#v", models)
	}
	if models[0].Quantization == nil || *models[0].Quantization != "Q4" {
		t.Fatalf("quantization = %#v", models[0].Quantization)
	}
}
