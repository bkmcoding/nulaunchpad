package inventory

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"

	"github.com/bkmcoding/nulaunchpad/host-agent/internal/config"
	"github.com/bkmcoding/nulaunchpad/host-agent/internal/health"
	"github.com/bkmcoding/nulaunchpad/host-agent/internal/version"
)

const (
	maxEntries = 200
	// LM Studio entries are normally a few hundred bytes, but metadata varies
	// between runtimes. Budget 8 KiB per entry so the 200-entry limit, not the
	// byte guard, is what bounds a real catalog.
	maxEntryBytes    = 8 * 1024
	maxResponseBytes = maxEntries * maxEntryBytes
)

// Model is the allowlisted view of one LM Studio entry. Paths and the rest of
// the upstream payload never leave the host.
type Model struct {
	ID               string  `json:"id"`
	Type             string  `json:"type"`
	State            string  `json:"state"`
	Quantization     *string `json:"quantization"`
	SizeBytes        *int64  `json:"size_bytes,omitempty"`
	MaxContextLength *int64  `json:"max_context_length,omitempty"`
	ContextLength    *int64  `json:"context_length,omitempty"`
}

// loadedInstance is the nested shape a loaded model carries. The v0 endpoint
// reports loaded_context_length next to the entry, but some builds include
// this v1 shape as well, so both are accepted.
type loadedInstance struct {
	Config struct {
		ContextLength *int64 `json:"context_length"`
	} `json:"config"`
}

type Source struct {
	Client   *http.Client
	Commands CommandRunner
	LMSPath  string
}

func NewSource() Source {
	return Source{Client: health.NewHTTPClient(), Commands: ExecRunner{}}
}

// Fetch reads the configured /api/v0/models endpoint once. A non-empty message
// explains an empty list and never contains the upstream URL.
func (s Source) Fetch(ctx context.Context, target config.ModelsConfig) ([]Model, string) {
	parsed, err := url.Parse(target.URL)
	if err != nil || parsed.Host == "" || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return nil, "The LM Studio inventory URL is not valid."
	}

	request, err := http.NewRequestWithContext(ctx, http.MethodGet, parsed.String(), nil)
	if err != nil {
		return nil, "The LM Studio request could not be created."
	}
	request.Header.Set("Accept", "application/json")
	request.Header.Set("User-Agent", version.UserAgent)

	client := s.Client
	if client == nil {
		client = health.NewHTTPClient()
	}

	clone := *client
	clone.Timeout = time.Duration(target.EffectiveTimeoutMS()) * time.Millisecond

	response, err := clone.Do(request)
	if err != nil {
		return nil, "The LM Studio server could not be reached."
	}
	defer response.Body.Close()

	body, err := io.ReadAll(io.LimitReader(response.Body, maxResponseBytes+1))
	if err != nil {
		return nil, "The LM Studio response could not be read."
	}
	if len(body) > maxResponseBytes {
		return nil, "LM Studio returned a model list that is too large."
	}
	if response.StatusCode != http.StatusOK {
		return nil, fmt.Sprintf("LM Studio returned HTTP %d for its model list.", response.StatusCode)
	}

	var payload struct {
		Data []json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(body, &payload); err != nil || payload.Data == nil {
		return nil, "LM Studio returned an invalid model list."
	}

	return models(payload.Data), ""
}

func models(entries []json.RawMessage) []Model {
	result := make([]Model, 0, len(entries))
	seen := make(map[string]struct{}, len(entries))

	for _, raw := range entries {
		var entry struct {
			ID                  *string          `json:"id"`
			Type                *string          `json:"type"`
			State               *string          `json:"state"`
			Quantization        *string          `json:"quantization"`
			MaxContextLength    *int64           `json:"max_context_length"`
			LoadedContextLength *int64           `json:"loaded_context_length"`
			LoadedInstances     []loadedInstance `json:"loaded_instances"`
		}
		if err := json.Unmarshal(raw, &entry); err != nil || entry.ID == nil {
			continue
		}

		id := text(entry.ID, 200)
		if id == "" {
			continue
		}
		if _, exists := seen[id]; exists {
			continue
		}
		seen[id] = struct{}{}

		model := Model{
			ID:               id,
			Type:             textOrDefault(entry.Type, 40, "unknown"),
			State:            textOrDefault(entry.State, 40, "unknown"),
			MaxContextLength: tokenCount(entry.MaxContextLength),
		}
		if quantization := text(entry.Quantization, 40); quantization != "" {
			model.Quantization = &quantization
		}
		if strings.EqualFold(model.State, "loaded") {
			model.ContextLength = loadedContextLength(entry.LoadedInstances, entry.LoadedContextLength)
		}
		result = append(result, model)

		if len(result) >= maxEntries {
			break
		}
	}

	return result
}

// tokenCount keeps a reported token count and drops zero or negative values,
// which LM Studio uses to mean "not reported".
func tokenCount(value *int64) *int64 {
	if value == nil || *value <= 0 {
		return nil
	}
	copied := *value

	return &copied
}

// loadedContextLength prefers the loaded instance's own window and falls back
// to the entry's loaded_context_length. A not-loaded model has neither.
func loadedContextLength(instances []loadedInstance, fallback *int64) *int64 {
	for _, instance := range instances {
		if context := tokenCount(instance.Config.ContextLength); context != nil {
			return context
		}
	}

	return tokenCount(fallback)
}

func text(value *string, limit int) string {
	if value == nil {
		return ""
	}

	cleaned := strings.Map(func(character rune) rune {
		if character < 0x20 || character == 0x7f {
			return -1
		}

		return character
	}, *value)
	cleaned = strings.TrimSpace(cleaned)

	runes := []rune(cleaned)
	if len(runes) > limit {
		runes = runes[:limit]
	}

	return string(runes)
}

func textOrDefault(value *string, limit int, fallback string) string {
	if cleaned := text(value, limit); cleaned != "" {
		return cleaned
	}

	return fallback
}
