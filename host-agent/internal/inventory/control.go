package inventory

import (
	"bytes"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strings"
	"time"
	"unicode"

	"github.com/bkmcoding/nulaunchpad/host-agent/internal/config"
	"github.com/bkmcoding/nulaunchpad/host-agent/internal/health"
)

const (
	maxControlResponseBytes = 64 * 1024
	maxIdentifierLength     = 200
	loadPath                = "/api/v1/models/load"
	unloadPath              = "/api/v1/models/unload"
)

// ControlResult is the allowlisted view of an LM Studio load or unload
// response. Only identifiers, state, and load duration leave the host.
type ControlResult struct {
	Model           string   `json:"model"`
	InstanceID      string   `json:"instance_id,omitempty"`
	Status          string   `json:"status"`
	LoadTimeSeconds *float64 `json:"load_time_seconds,omitempty"`
}

// Load asks LM Studio to load one model into memory. The identifier travels in
// the JSON body, never in the URL, so the request cannot address another host
// or path.
func (s Source) Load(ctx context.Context, target config.ModelsConfig, model string) (ControlResult, string) {
	model = Identifier(model)
	if model == "" {
		return ControlResult{}, "The model identifier is not valid."
	}

	payload := map[string]string{"model": model}
	status, instanceID, loadTime, message := s.post(ctx, target, loadPath, payload)
	if message != "" {
		return ControlResult{}, message
	}
	if status == "" {
		status = "loaded"
	}

	return ControlResult{
		Model:           model,
		InstanceID:      instanceID,
		Status:          status,
		LoadTimeSeconds: loadTime,
	}, ""
}

// Unload asks LM Studio to remove one loaded instance from memory.
func (s Source) Unload(ctx context.Context, target config.ModelsConfig, instanceID string) (ControlResult, string) {
	instanceID = Identifier(instanceID)
	if instanceID == "" {
		return ControlResult{}, "The instance identifier is not valid."
	}

	payload := map[string]string{"instance_id": instanceID}
	status, returnedInstance, _, message := s.post(ctx, target, unloadPath, payload)
	if message != "" {
		return ControlResult{}, message
	}

	if returnedInstance == "" {
		returnedInstance = instanceID
	}
	if status == "" {
		status = "unloaded"
	}

	return ControlResult{
		Model:      returnedInstance,
		InstanceID: returnedInstance,
		Status:     status,
	}, ""
}

func (s Source) post(
	ctx context.Context,
	target config.ModelsConfig,
	path string,
	payload map[string]string,
) (string, string, *float64, string) {
	origin, ok := origins(target)
	if !ok {
		return "", "", nil, "The LM Studio inventory URL is not valid."
	}

	encoded, err := json.Marshal(payload)
	if err != nil {
		return "", "", nil, "The LM Studio request could not be created."
	}

	request, err := http.NewRequestWithContext(ctx, http.MethodPost, origin+path, bytes.NewReader(encoded))
	if err != nil {
		return "", "", nil, "The LM Studio request could not be created."
	}
	request.Header.Set("Accept", "application/json")
	request.Header.Set("Content-Type", "application/json")
	request.Header.Set("User-Agent", "nulaunchpad-agent/0.4")

	client := s.Client
	if client == nil {
		client = health.NewHTTPClient()
	}

	clone := *client
	clone.Timeout = time.Duration(target.EffectiveLoadTimeoutMS()) * time.Millisecond

	response, err := clone.Do(request)
	if err != nil {
		if ctx.Err() != nil {
			return "", "", nil, "LM Studio did not answer before the load timeout. The model may still be loading."
		}

		return "", "", nil, "The LM Studio server could not be reached."
	}
	defer response.Body.Close()

	body, err := io.ReadAll(io.LimitReader(response.Body, maxControlResponseBytes+1))
	if err != nil {
		return "", "", nil, "The LM Studio response could not be read."
	}
	if len(body) > maxControlResponseBytes {
		return "", "", nil, "LM Studio returned a response that is too large."
	}

	var decoded struct {
		InstanceID      *string  `json:"instance_id"`
		Status          *string  `json:"status"`
		LoadTimeSeconds *float64 `json:"load_time_seconds"`
		Error           *struct {
			Type string `json:"type"`
		} `json:"error"`
	}
	unmarshalErr := json.Unmarshal(body, &decoded)
	errorType := ""
	if decoded.Error != nil {
		errorType = decoded.Error.Type
	}

	switch {
	case response.StatusCode == http.StatusNotFound || response.StatusCode == http.StatusMethodNotAllowed:
		// LM Studio answers an unknown model or instance with 404
		// model_not_found, so only a bare 404 means an old build.
		if errorType == "model_not_found" {
			return "", "", nil, "LM Studio could not find that downloaded model or loaded instance."
		}

		return "", "", nil, "LM Studio does not support model load or unload requests. Update LM Studio to 0.4.0 or newer."
	case response.StatusCode == http.StatusUnauthorized || response.StatusCode == http.StatusForbidden:
		return "", "", nil, "LM Studio rejected the request. Check its API token settings."
	case response.StatusCode == http.StatusBadRequest:
		return "", "", nil, "LM Studio refused the model request."
	case response.StatusCode >= 300:
		return "", "", nil, fmt.Sprintf("LM Studio returned HTTP %d for the model request.", response.StatusCode)
	}

	if unmarshalErr != nil {
		// A 2xx response without a readable body still means the action was
		// accepted; the panel confirms the result by reading the inventory.
		return "", "", nil, ""
	}

	status := ""
	if decoded.Status != nil {
		status = Identifier(*decoded.Status)
	}
	instanceID := ""
	if decoded.InstanceID != nil {
		instanceID = Identifier(*decoded.InstanceID)
	}

	return status, instanceID, decoded.LoadTimeSeconds, ""
}

// origins derives the LM Studio origin from the validated inventory URL. The
// catalog path is dropped so load and unload can only reach the same server.
func origins(target config.ModelsConfig) (string, bool) {
	parsed, err := url.Parse(target.URL)
	if err != nil || parsed.Host == "" || (parsed.Scheme != "http" && parsed.Scheme != "https") {
		return "", false
	}

	return parsed.Scheme + "://" + parsed.Host, true
}

func Identifier(value string) string {
	value = strings.TrimSpace(value)

	cleaned := strings.Map(func(character rune) rune {
		if unicode.IsControl(character) {
			return -1
		}

		return character
	}, value)

	if cleaned == "" || len([]rune(cleaned)) > maxIdentifierLength {
		return ""
	}

	return cleaned
}
