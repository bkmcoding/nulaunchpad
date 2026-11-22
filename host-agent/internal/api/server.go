package api

import (
	"context"
	"encoding/json"
	"errors"
	"io"
	"net"
	"net/http"
	"os"
	"regexp"
	"strings"
	"time"

	"github.com/bkmcoding/nulaunchpad/host-agent/internal/audit"
	"github.com/bkmcoding/nulaunchpad/host-agent/internal/auth"
	"github.com/bkmcoding/nulaunchpad/host-agent/internal/config"
	"github.com/bkmcoding/nulaunchpad/host-agent/internal/health"
	"github.com/bkmcoding/nulaunchpad/host-agent/internal/inventory"
	"github.com/bkmcoding/nulaunchpad/host-agent/internal/launchd"
	"github.com/bkmcoding/nulaunchpad/host-agent/internal/metrics"
	"github.com/bkmcoding/nulaunchpad/host-agent/internal/operations"
	"github.com/bkmcoding/nulaunchpad/host-agent/internal/version"
)

const (
	APIVersion            = "1.3"
	AgentVersion          = version.AgentVersion
	SigningRevision       = 2
	maxRequestBody        = 8 * 1024
	defaultOperationLimit = 30 * time.Second
	defaultPollInterval   = 250 * time.Millisecond
	maxContextLength      = 10_000_000
)

var (
	servicePath   = regexp.MustCompile(`^/v1/services/([a-z0-9][a-z0-9-]{0,63})/(health|start|stop|models|models/load|models/unload|models/swap|models/estimate)$`)
	operationPath = regexp.MustCompile(`^/v1/operations/(op_[A-Za-z0-9_-]{20,64})$`)
)

type Server struct {
	Config    config.Config
	Keys      map[string][]byte
	Replay    auth.Replay
	Audit     *audit.Logger
	Launchd   launchd.Provider
	Probe     health.Probe
	Inventory inventory.Source
	Metrics   *metrics.Sampler
	StartedAt time.Time
	Now       func() time.Time
	UID       int
	HomeDir   string

	Operations       *operations.Store
	OperationTimeout time.Duration
	PollInterval     time.Duration
}

func New(cfg config.Config, keys map[string][]byte, replay auth.Replay, auditor *audit.Logger) *Server {
	home, _ := os.UserHomeDir()
	uid := os.Getuid()

	return &Server{
		Config:           cfg,
		Keys:             keys,
		Replay:           replay,
		Audit:            auditor,
		Launchd:          launchd.Provider{UID: uid, Runner: launchd.ExecRunner{UID: uid}},
		Probe:            health.NewProbe(),
		Inventory:        inventory.NewSource(),
		Metrics:          metrics.NewSampler(),
		StartedAt:        time.Now().UTC(),
		Now:              time.Now,
		UID:              uid,
		HomeDir:          home,
		OperationTimeout: defaultOperationLimit,
		PollInterval:     defaultPollInterval,
	}
}

func (s *Server) Handler() http.Handler {
	return http.HandlerFunc(s.serveHTTP)
}

func (s *Server) now() time.Time {
	if s.Now != nil {
		return s.Now().UTC()
	}

	return time.Now().UTC()
}

func (s *Server) serveHTTP(w http.ResponseWriter, r *http.Request) {
	requestID := auth.ParseRequestID(r.Header)

	if r.URL.RawQuery != "" || r.URL.Fragment != "" || strings.Contains(r.URL.EscapedPath(), "%") {
		s.writeError(w, requestID, http.StatusBadRequest, "invalid_request", "The request target must be an exact configured path.")
		return
	}

	path := r.URL.Path
	if path == "" {
		path = "/"
	}

	route, known := s.matchRoute(path)
	if !known {
		s.writeError(w, requestID, http.StatusNotFound, "not_found", "The requested endpoint does not exist.")
		return
	}

	if !containsMethod(route.methods, r.Method) {
		s.writeError(w, requestID, http.StatusMethodNotAllowed, "method_not_allowed", "This method is not allowed on the endpoint.")
		return
	}

	allowBody := route.action == "models/load" || route.action == "models/unload" || route.action == "models/swap" || route.action == "models/estimate"
	body, status, code, message := readBody(r, allowBody)
	if status != 0 {
		s.writeError(w, requestID, status, code, message)
		return
	}

	control := route.action == "start" || route.action == "stop" ||
		route.action == "models/load" || route.action == "models/unload" || route.action == "models/swap"
	verifier := auth.Verifier{Keys: s.Keys, Replay: s.Replay, Now: s.Now}
	verified, err := verifier.Verify(r.Method, r.URL.RequestURI(), r.Header, body, auth.VerifyOptions{Control: control})
	if err != nil {
		s.writeAuthError(w, r, requestID, err)
		return
	}

	switch {
	case path == "/v1/host" && r.Method == http.MethodGet:
		s.writeJSON(w, verified.RequestID, http.StatusOK, s.host())
	case path == "/v1/services" && r.Method == http.MethodGet:
		s.writeJSON(w, verified.RequestID, http.StatusOK, map[string]any{"services": s.services()})
	case path == "/v1/host/metrics" && r.Method == http.MethodGet:
		s.hostMetrics(w, r, verified)
	case route.serviceID != "" && route.action == "models/estimate":
		s.modelEstimate(w, r, verified, route.serviceID, body)
	case route.serviceID != "" && route.action == "models/load":
		s.modelControl(w, r, verified, route.serviceID, "load", body)
	case route.serviceID != "" && route.action == "models/unload":
		s.modelControl(w, r, verified, route.serviceID, "unload", body)
	case route.serviceID != "" && route.action == "models/swap":
		s.modelControl(w, r, verified, route.serviceID, "swap", body)
	case route.operationID != "" && r.Method == http.MethodGet:
		s.operation(w, verified, route.operationID)
	case route.serviceID != "" && route.action == "health":
		s.health(w, verified, route.serviceID)
	case route.serviceID != "" && route.action == "models":
		s.models(w, verified, route.serviceID)
	case route.serviceID != "":
		s.control(w, r, verified, route.serviceID, route.action)
	default:
		s.writeError(w, verified.RequestID, http.StatusNotFound, "not_found", "The requested endpoint does not exist.")
	}
}

type routeMatch struct {
	methods     []string
	serviceID   string
	action      string
	operationID string
}

func (s *Server) matchRoute(path string) (routeMatch, bool) {
	switch path {
	case "/v1/host":
		return routeMatch{methods: []string{http.MethodGet}}, true
	case "/v1/services":
		return routeMatch{methods: []string{http.MethodGet}}, true
	case "/v1/host/metrics":
		return routeMatch{methods: []string{http.MethodGet}}, true
	}

	if match := servicePath.FindStringSubmatch(path); len(match) == 3 {
		method := http.MethodPost
		if match[2] == "models" {
			method = http.MethodGet
		}

		return routeMatch{methods: []string{method}, serviceID: match[1], action: match[2]}, true
	}

	if match := operationPath.FindStringSubmatch(path); len(match) == 2 {
		return routeMatch{methods: []string{http.MethodGet}, operationID: match[1]}, true
	}

	return routeMatch{}, false
}

func (s *Server) host() map[string]any {
	hostname, _ := os.Hostname()

	return map[string]any{
		"api_version":      APIVersion,
		"signing_revision": SigningRevision,
		"agent_version":    AgentVersion,
		"hostname":         hostname,
		"started_at":       s.StartedAt.UTC().Format(time.RFC3339),
		"capabilities":     s.Config.Capabilities(),
	}
}

type serviceView struct {
	ID         string         `json:"id"`
	Name       string         `json:"name"`
	Kind       string         `json:"kind"`
	Actions    []string       `json:"actions"`
	State      string         `json:"state"`
	LastHealth *health.Result `json:"last_health"`
}

func (s *Server) services() []serviceView {
	services := make([]serviceView, 0, len(s.Config.Services))

	for _, service := range s.Config.Services {
		state := "unknown"

		if service.Kind == "launchd" {
			result, err := s.Launchd.Read(context.Background(), service.Label)
			if err == nil {
				state = string(result.State)
			}
		}

		services = append(services, serviceView{
			ID:         service.ID,
			Name:       service.Name,
			Kind:       service.Kind,
			Actions:    append([]string(nil), service.Actions...),
			State:      state,
			LastHealth: nil,
		})
	}

	return services
}

func (s *Server) health(w http.ResponseWriter, context auth.Context, serviceID string) {
	service, ok := s.service(serviceID)
	if !ok {
		s.writeError(w, context.RequestID, http.StatusNotFound, "service_not_found", "The requested service is not configured.")
		return
	}

	if !service.HasAction("health") {
		s.writeError(w, context.RequestID, http.StatusForbidden, "action_not_allowed", "This service does not allow health checks.")
		return
	}

	result := s.check(service)
	s.writeJSON(w, context.RequestID, http.StatusOK, map[string]any{
		"service_id": service.ID,
		"health":     result,
	})

	s.Audit.Write("health", map[string]any{
		"request_id": context.RequestID,
		"key_id":     context.KeyID,
		"service_id": service.ID,
		"result":     string(result.State),
	})
}

// models reads the fixed LM Studio inventory endpoint for one allowlisted
// service. The response carries only the allowlisted fields, and upstream
// failures are reported as a 200 with a message so the Panel can render them.
func (s *Server) models(w http.ResponseWriter, verified auth.Context, serviceID string) {
	service, ok := s.service(serviceID)
	if !ok {
		s.writeError(w, verified.RequestID, http.StatusNotFound, "service_not_found", "The requested service is not configured.")
		return
	}

	if !service.HasAction("models") || service.Models == nil {
		s.writeError(w, verified.RequestID, http.StatusForbidden, "action_not_allowed", "This service does not allow model inventory reads.")
		return
	}

	models, message := s.Inventory.Fetch(context.Background(), *service.Models)
	if models == nil {
		models = []inventory.Model{}
	}
	sizes := s.Inventory.ModelSizes(context.Background())
	for index := range models {
		if size, ok := sizes[models[index].ID]; ok {
			value := size
			models[index].SizeBytes = &value
		}
	}

	var messagePtr *string
	result := "ok"
	if message != "" {
		result = "error"
		messagePtr = &message
	}

	s.writeJSON(w, verified.RequestID, http.StatusOK, map[string]any{
		"service_id":      service.ID,
		"models":          models,
		"message":         messagePtr,
		"load_timeout_ms": service.Models.EffectiveLoadTimeoutMS(),
	})

	s.Audit.Write("models", map[string]any{
		"request_id":  verified.RequestID,
		"key_id":      verified.KeyID,
		"service_id":  service.ID,
		"result":      result,
		"model_count": len(models),
	})
}

// modelEstimate asks LM Studio's CLI for its own resource estimate without
// loading the model. It stays synchronous because the CLI is fast relative to
// a load, and the Panel requests it only when an administrator asks for it.
func (s *Server) modelEstimate(w http.ResponseWriter, r *http.Request, verified auth.Context, serviceID string, body []byte) {
	service, ok := s.service(serviceID)
	if !ok {
		s.writeError(w, verified.RequestID, http.StatusNotFound, "service_not_found", "The requested service is not configured.")
		return
	}

	if service.Models == nil || service.Kind != "http" || !service.HasAction("models") {
		s.writeError(w, verified.RequestID, http.StatusForbidden, "action_not_allowed", "This service does not allow model memory estimates.")
		return
	}

	var payload struct {
		Model         string `json:"model"`
		ContextLength *int64 `json:"context_length"`
	}
	if len(body) == 0 || json.Unmarshal(body, &payload) != nil {
		s.writeError(w, verified.RequestID, http.StatusUnprocessableEntity, "invalid_request", "The request body must be a JSON object naming a model.")
		return
	}

	identifier := inventory.Identifier(payload.Model)
	if identifier == "" {
		s.writeError(w, verified.RequestID, http.StatusUnprocessableEntity, "invalid_model", "The model identifier is not valid.")
		return
	}
	if payload.ContextLength != nil &&
		(*payload.ContextLength < 1 || *payload.ContextLength > maxContextLength) {
		s.writeError(w, verified.RequestID, http.StatusUnprocessableEntity, "invalid_request", "context_length must be between 1 and 10000000.")
		return
	}

	estimate, message := s.Inventory.Estimate(r.Context(), identifier, payload.ContextLength)
	response := struct {
		Estimate *inventory.Estimate `json:"estimate"`
		Message  *string             `json:"message"`
	}{}
	if message == "" {
		response.Estimate = &estimate
	} else {
		response.Message = &message
	}

	s.Audit.Write("models.estimate", map[string]any{
		"request_id":     verified.RequestID,
		"key_id":         verified.KeyID,
		"service_id":     service.ID,
		"model":          identifier,
		"context_length": payload.ContextLength,
		"available":      response.Estimate != nil,
	})

	s.writeJSON(w, verified.RequestID, http.StatusOK, response)
}

// modelControl loads, unloads, or swaps one LM Studio model through the
// configured http service. The identifiers arrive in a JSON body and are posted
// to LM Studio's fixed v1 paths, so the agent never becomes a general proxy. The
// operation is queued and runs in the background, so a slow load never holds a
// Panel request open behind its proxy timeout.
func (s *Server) modelControl(w http.ResponseWriter, r *http.Request, verified auth.Context, serviceID, action string, body []byte) {
	service, ok := s.service(serviceID)
	if !ok {
		s.writeError(w, verified.RequestID, http.StatusNotFound, "service_not_found", "The requested service is not configured.")
		return
	}

	allowed := service.Models != nil && service.Kind == "http" && service.HasAction(action)
	if action == "swap" {
		allowed = service.Models != nil && service.Kind == "http" &&
			service.HasAction("load") && service.HasAction("unload")
	}
	if !allowed {
		s.writeError(w, verified.RequestID, http.StatusForbidden, "action_not_allowed", "This service does not allow model load, unload, or swap requests.")
		return
	}

	var payload struct {
		Model               string `json:"model"`
		InstanceID          string `json:"instance_id"`
		ContextLength       *int64 `json:"context_length"`
		FlashAttention      *bool  `json:"flash_attention"`
		EvalBatchSize       *int64 `json:"eval_batch_size"`
		NumExperts          *int64 `json:"num_experts"`
		OffloadKVCacheToGPU *bool  `json:"offload_kv_cache_to_gpu"`
	}
	if len(body) == 0 || json.Unmarshal(body, &payload) != nil {
		s.writeError(w, verified.RequestID, http.StatusUnprocessableEntity, "invalid_request", "The request body must be a JSON object naming a model or instance.")
		return
	}

	modelID := inventory.Identifier(payload.Model)
	instanceID := inventory.Identifier(payload.InstanceID)
	if (action == "load" || action == "swap") && modelID == "" {
		s.writeError(w, verified.RequestID, http.StatusUnprocessableEntity, "invalid_model", "The model or instance identifier is not valid.")
		return
	}
	if (action == "unload" || action == "swap") && instanceID == "" {
		s.writeError(w, verified.RequestID, http.StatusUnprocessableEntity, "invalid_model", "The model or instance identifier is not valid.")
		return
	}

	if action == "load" || action == "swap" {
		if payload.ContextLength != nil &&
			(*payload.ContextLength < 1 || *payload.ContextLength > maxContextLength) {
			s.writeError(w, verified.RequestID, http.StatusUnprocessableEntity, "invalid_request", "context_length must be between 1 and 10000000.")
			return
		}
		if payload.EvalBatchSize != nil && *payload.EvalBatchSize < 1 {
			s.writeError(w, verified.RequestID, http.StatusUnprocessableEntity, "invalid_request", "eval_batch_size must be at least 1.")
			return
		}
		if payload.NumExperts != nil && *payload.NumExperts < 1 {
			s.writeError(w, verified.RequestID, http.StatusUnprocessableEntity, "invalid_request", "num_experts must be at least 1.")
			return
		}
	}

	if s.Operations == nil {
		s.writeError(w, verified.RequestID, http.StatusServiceUnavailable, "unavailable", "The operation store is unavailable.")
		return
	}

	idempotencyHash := operations.HashIdempotencyKey(verified.IdempotencyKey)
	if existing, found, err := s.Operations.Lookup(verified.KeyID, idempotencyHash, serviceID, action); err != nil {
		s.writeError(w, verified.RequestID, http.StatusConflict, "idempotency_conflict", "The idempotency key was used for another request.")
		return
	} else if found {
		s.writeOperation(w, verified.RequestID, existing, operationStatus(existing))
		return
	}

	operation, created, err := s.Operations.Claim(
		verified.KeyID, idempotencyHash, serviceID, action,
		verified.RequestID, remoteIP(r), s.now(),
	)
	if err != nil {
		s.writeControlClaimError(w, verified.RequestID, err)
		return
	}
	if !created {
		s.writeOperation(w, verified.RequestID, operation, operationStatus(operation))
		return
	}

	operation, _ = s.Operations.GetAny(operation.ID)
	s.writeOperation(w, verified.RequestID, operation, http.StatusAccepted)

	options := inventory.LoadOptions{}
	if action == "load" || action == "swap" {
		options = inventory.LoadOptions{
			ContextLength:       payload.ContextLength,
			FlashAttention:      payload.FlashAttention,
			EvalBatchSize:       payload.EvalBatchSize,
			NumExperts:          payload.NumExperts,
			OffloadKVCacheToGPU: payload.OffloadKVCacheToGPU,
		}
	}
	go s.executeModelControl(operation.ID, *service.Models, action, modelID, instanceID, options)
}

// executeModelControl runs one queued LM Studio control action. The load
// timeout belongs to this background context, not to the HTTP request that
// accepted the operation. A swap gets twice the load budget plus a small buffer
// because it unloads the current instance and then loads the target.
func (s *Server) executeModelControl(operationID string, target config.ModelsConfig, action, modelID, instanceID string, options inventory.LoadOptions) {
	operation, ok := s.Operations.GetAny(operationID)
	if !ok || operation.State != operations.Queued {
		return
	}

	if err := s.Operations.Start(operationID, s.now()); err != nil {
		return
	}

	timeout := time.Duration(target.EffectiveLoadTimeoutMS())*time.Millisecond + 5*time.Second
	if action == "swap" {
		timeout = 2*time.Duration(target.EffectiveLoadTimeoutMS())*time.Millisecond + 10*time.Second
	}
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()

	var message string
	switch action {
	case "load":
		_, message = s.Inventory.Load(ctx, target, modelID, options)
	case "unload":
		_, message = s.Inventory.Unload(ctx, target, instanceID)
	case "swap":
		_, message = s.Inventory.Unload(ctx, target, instanceID)
		if message == "" {
			_, message = s.Inventory.Load(ctx, target, modelID, options)
		}
	}

	if message != "" {
		code := "upstream_error"
		if ctx.Err() != nil ||
			message == inventory.LoadTimeoutMessage ||
			message == inventory.UnloadTimeoutMessage {
			code = "upstream_timeout"
		}
		s.finishModel(operation, operations.Failed, code, message)
		return
	}

	s.finishModel(operation, operations.Succeeded, "", "")
}

func (s *Server) finishModel(operation operations.Operation, state operations.State, code, message string) {
	var codePtr, messagePtr *string
	if code != "" {
		codePtr = &code
	}
	if message != "" {
		messagePtr = &message
	}

	if err := s.Operations.Finish(operation.ID, state, codePtr, messagePtr, s.now()); err != nil {
		return
	}

	s.Audit.Write("model_control", map[string]any{
		"request_id":   operation.RequestID,
		"key_id":       operation.KeyID,
		"service_id":   operation.ServiceID,
		"action":       operation.Action,
		"result":       string(state),
		"operation_id": operation.ID,
		"error_code":   code,
	})
}

// hostMetrics returns one cached reading of the Mac's CPU, memory and GPU.
// Reads are not audited: the Panel polls this while a page is open.
func (s *Server) hostMetrics(w http.ResponseWriter, r *http.Request, verified auth.Context) {
	s.writeJSON(w, verified.RequestID, http.StatusOK, map[string]any{
		"metrics": s.Metrics.Sample(r.Context()),
	})
}

func (s *Server) control(w http.ResponseWriter, r *http.Request, context auth.Context, serviceID, action string) {
	started := time.Now()
	service, ok := s.service(serviceID)
	if !ok {
		s.writeError(w, context.RequestID, http.StatusNotFound, "service_not_found", "The requested service is not configured.")
		return
	}

	if !service.HasAction(action) {
		s.writeError(w, context.RequestID, http.StatusForbidden, "action_not_allowed", "This service does not allow that action.")
		return
	}

	if s.Operations == nil {
		s.writeError(w, context.RequestID, http.StatusServiceUnavailable, "unavailable", "The operation store is unavailable.")
		return
	}

	idempotencyHash := operations.HashIdempotencyKey(context.IdempotencyKey)
	if existing, found, err := s.Operations.Lookup(context.KeyID, idempotencyHash, serviceID, action); err != nil {
		s.writeError(w, context.RequestID, http.StatusConflict, "idempotency_conflict", "The idempotency key was used for another request.")
		return
	} else if found {
		s.auditControl(context, r, serviceID, action, "replayed", existing, started)
		s.writeOperation(w, context.RequestID, existing, operationStatus(existing))
		return
	}

	if service.Kind != "launchd" {
		s.writeError(w, context.RequestID, http.StatusForbidden, "action_not_allowed", "This service does not support control.")
		return
	}

	if err := launchd.ValidateTarget(s.UID, s.HomeDir, service.Label, service.Plist); err != nil {
		s.auditDenied(context, r, serviceID, action, "target_invalid", started)
		s.writeError(w, context.RequestID, http.StatusConflict, "target_invalid", "The configured launchd target is not safe to control.")
		return
	}

	current, err := s.readState(5*time.Second, service.Label)
	if err != nil {
		s.auditDenied(context, r, serviceID, action, "state_conflict", started)
		s.writeError(w, context.RequestID, http.StatusConflict, "state_conflict", "The service state could not be read safely.")
		return
	}

	noop, conflict := controlObservation(action, current)
	if conflict {
		s.auditDenied(context, r, serviceID, action, "state_conflict", started)
		s.writeError(w, context.RequestID, http.StatusConflict, "state_conflict", "The service is in a state that does not allow this action.")
		return
	}

	operation, created, err := s.Operations.Claim(context.KeyID, idempotencyHash, serviceID, action, context.RequestID, remoteIP(r), s.now())
	if err != nil {
		s.writeControlClaimError(w, context.RequestID, err)
		return
	}
	if !created {
		s.auditControl(context, r, serviceID, action, "replayed", operation, started)
		s.writeOperation(w, context.RequestID, operation, operationStatus(operation))
		return
	}

	if noop {
		if err := s.Audit.WriteStrict("control", s.controlAuditFields(context, r, serviceID, action, "noop", operation, started)); err != nil {
			_ = s.Operations.Cancel(operation.ID)
			s.writeError(w, context.RequestID, http.StatusServiceUnavailable, "unavailable", "The control audit record could not be recorded.")
			return
		}
		if err := s.Operations.Finish(operation.ID, operations.Noop, nil, nil, s.now()); err != nil {
			s.writeError(w, context.RequestID, http.StatusServiceUnavailable, "unavailable", "The operation could not be recorded.")
			return
		}
		operation, _ = s.Operations.GetAny(operation.ID)
		s.writeOperation(w, context.RequestID, operation, http.StatusOK)
		return
	}

	fields := s.controlAuditFields(context, r, serviceID, action, "accepted", operation, started)
	if err := s.Audit.WriteStrict("control", fields); err != nil {
		_ = s.Operations.Cancel(operation.ID)
		s.writeError(w, context.RequestID, http.StatusServiceUnavailable, "unavailable", "The control audit record could not be recorded.")
		return
	}

	operation, _ = s.Operations.GetAny(operation.ID)
	s.writeOperation(w, context.RequestID, operation, http.StatusAccepted)

	go s.execute(operation.ID)
}

func (s *Server) writeControlClaimError(w http.ResponseWriter, requestID string, err error) {
	switch {
	case errors.Is(err, operations.ErrOperationInProgress):
		s.writeError(w, requestID, http.StatusConflict, "control_in_progress", "Another control action for this service is already running. Wait for it to finish, then retry.")
	case errors.Is(err, operations.ErrIdempotencyConflict):
		s.writeError(w, requestID, http.StatusConflict, "idempotency_conflict", "The idempotency key was used for another request.")
	default:
		s.writeError(w, requestID, http.StatusServiceUnavailable, "unavailable", "The operation could not be recorded.")
	}
}

func (s *Server) operation(w http.ResponseWriter, context auth.Context, operationID string) {
	if s.Operations == nil {
		s.writeError(w, context.RequestID, http.StatusServiceUnavailable, "unavailable", "The operation store is unavailable.")
		return
	}

	operation, ok := s.Operations.Get(operationID, context.KeyID)
	if !ok {
		s.writeError(w, context.RequestID, http.StatusNotFound, "operation_not_found", "The requested operation was not found.")
		return
	}

	s.writeOperation(w, context.RequestID, operation, http.StatusOK)
}

func (s *Server) execute(operationID string) {
	operation, ok := s.Operations.GetAny(operationID)
	if !ok || operation.State != operations.Queued {
		return
	}

	service, ok := s.service(operation.ServiceID)
	if !ok || !service.HasAction(operation.Action) {
		s.finish(operation, operations.Failed, "target_unavailable", "The configured service is no longer available.")
		return
	}

	if service.Kind != "launchd" {
		// Model operations are resumed only by the request that accepted them;
		// after a restart their identifier is gone and they cannot be replayed.
		s.finish(operation, operations.Failed, "operation_interrupted", "The agent restarted before this operation completed.")
		return
	}

	if err := launchd.ValidateTarget(s.UID, s.HomeDir, service.Label, service.Plist); err != nil {
		s.finish(operation, operations.Failed, "target_unavailable", "The configured launchd target is not safe to control.")
		return
	}

	if err := s.Operations.Start(operation.ID, s.now()); err != nil {
		return
	}

	operation, _ = s.Operations.GetAny(operation.ID)
	state, code, message := s.dispatch(service, operation.Action)
	s.finish(operation, state, code, message)
}

func (s *Server) dispatch(service config.Service, action string) (operations.State, string, string) {
	ctx, cancel := context.WithTimeout(context.Background(), s.OperationTimeout)
	defer cancel()

	current, err := s.readStateUntil(ctx, service.Label)
	if err != nil {
		return operations.Unknown, "state_unreadable", "The launchd state could not be read."
	}

	for current.State == launchd.StateStarting || current.State == launchd.StateStopping {
		if !s.wait(ctx) {
			return operations.Unknown, "operation_timeout", "The service stayed in a transitional state for too long."
		}
		current, err = s.readStateUntil(ctx, service.Label)
		if err != nil {
			return operations.Unknown, "state_unreadable", "The launchd state could not be read."
		}
	}

	if action == "start" {
		return s.dispatchStart(ctx, service, current)
	}

	return s.dispatchStop(ctx, service, current)
}

func (s *Server) dispatchStart(ctx context.Context, service config.Service, current launchd.Result) (operations.State, string, string) {
	if current.State == launchd.StateRunning {
		return s.awaitRunning(ctx, service, true)
	}
	if current.State != launchd.StateStopped && current.State != launchd.StateError {
		return operations.Unknown, "state_unreadable", "The service state is not recognized."
	}

	if !current.Loaded {
		if _, _, code, err := s.Launchd.Command(ctx, "bootstrap", service.Label, service.Plist); err != nil || code != 0 {
			if ctx.Err() != nil {
				return operations.Unknown, "operation_timeout", "The launchd bootstrap command did not complete before the deadline."
			}
			return operations.Failed, "command_failed", "The launchd bootstrap command failed."
		}

		refreshed, err := s.readStateUntil(ctx, service.Label)
		if err != nil {
			return operations.Unknown, "state_unreadable", "The launchd state could not be read after bootstrap."
		}
		if refreshed.State == launchd.StateRunning {
			return s.awaitRunning(ctx, service, true)
		}
		current = refreshed
	}

	if current.State == launchd.StateStopped || current.State == launchd.StateError {
		if _, _, code, err := s.Launchd.Command(ctx, "kickstart", service.Label, service.Plist); err != nil || code != 0 {
			if ctx.Err() != nil {
				return operations.Unknown, "operation_timeout", "The launchd kickstart command did not complete before the deadline."
			}
			return operations.Failed, "command_failed", "The launchd kickstart command failed."
		}
	}

	return s.awaitRunning(ctx, service, false)
}

func (s *Server) dispatchStop(ctx context.Context, service config.Service, current launchd.Result) (operations.State, string, string) {
	if !current.Loaded || current.State == launchd.StateStopped {
		return operations.Succeeded, "", ""
	}
	if current.State != launchd.StateRunning && current.State != launchd.StateError {
		return operations.Unknown, "state_unreadable", "The service state is not recognized."
	}

	if _, _, code, err := s.Launchd.Command(ctx, "bootout", service.Label, service.Plist); err != nil || code != 0 {
		if ctx.Err() != nil {
			return operations.Unknown, "operation_timeout", "The launchd bootout command did not complete before the deadline."
		}
		return operations.Failed, "command_failed", "The launchd bootout command failed."
	}

	return s.awaitStopped(ctx, service)
}

func (s *Server) awaitRunning(ctx context.Context, service config.Service, alreadyRunning bool) (operations.State, string, string) {
	for {
		if alreadyRunning {
			if s.ready(service) {
				return operations.Succeeded, "", ""
			}
		}

		if !s.wait(ctx) {
			return s.startDeadline(service)
		}

		current, err := s.readStateUntil(ctx, service.Label)
		if err != nil {
			if !s.wait(ctx) {
				return operations.Unknown, "state_unreadable", "The launchd state could not be read."
			}
			continue
		}

		if current.State == launchd.StateRunning {
			if s.ready(service) {
				return operations.Succeeded, "", ""
			}
			alreadyRunning = true
			continue
		}

		if current.State == launchd.StateStopped || current.State == launchd.StateError {
			return operations.Failed, "command_failed", "The service did not stay running after the start command."
		}

		alreadyRunning = false
	}
}

func (s *Server) startDeadline(service config.Service) (operations.State, string, string) {
	readCtx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()

	current, err := s.Launchd.Read(readCtx, service.Label)
	if err != nil {
		return operations.Unknown, "operation_timeout", "The start outcome could not be determined before the deadline."
	}
	if current.State == launchd.StateRunning {
		if s.ready(service) {
			return operations.Succeeded, "", ""
		}

		return operations.Unknown, "target_unavailable", "The service is running but its readiness check did not pass before the deadline."
	}
	if current.State == launchd.StateStopped || current.State == launchd.StateError {
		return operations.Failed, "command_failed", "The service did not reach the running state before the deadline."
	}

	return operations.Unknown, "operation_timeout", "The start outcome could not be determined before the deadline."
}

func (s *Server) awaitStopped(ctx context.Context, service config.Service) (operations.State, string, string) {
	for {
		if !s.wait(ctx) {
			return s.stopDeadline(service)
		}

		current, err := s.readStateUntil(ctx, service.Label)
		if err != nil {
			if !s.wait(ctx) {
				return operations.Unknown, "state_unreadable", "The launchd state could not be read."
			}
			continue
		}

		if !current.Loaded || current.State == launchd.StateStopped {
			return operations.Succeeded, "", ""
		}
	}
}

func (s *Server) stopDeadline(service config.Service) (operations.State, string, string) {
	readCtx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()

	current, err := s.Launchd.Read(readCtx, service.Label)
	if err != nil {
		return operations.Unknown, "operation_timeout", "The stop outcome could not be determined before the deadline."
	}
	if !current.Loaded || current.State == launchd.StateStopped {
		return operations.Succeeded, "", ""
	}

	return operations.Unknown, "operation_timeout", "The service did not unload before the deadline."
}

func (s *Server) ready(service config.Service) bool {
	if service.Health == nil {
		return true
	}

	ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
	defer cancel()

	return s.Probe.Check(ctx, *service.Health).State == health.StateUp
}

func (s *Server) wait(ctx context.Context) bool {
	interval := s.PollInterval
	if interval <= 0 {
		interval = defaultPollInterval
	}

	timer := time.NewTimer(interval)
	defer timer.Stop()

	select {
	case <-ctx.Done():
		return false
	case <-timer.C:
		return true
	}
}

func (s *Server) readState(timeout time.Duration, label string) (launchd.Result, error) {
	ctx, cancel := context.WithTimeout(context.Background(), timeout)
	defer cancel()

	return s.Launchd.Read(ctx, label)
}

func (s *Server) readStateUntil(ctx context.Context, label string) (launchd.Result, error) {
	return s.Launchd.Read(ctx, label)
}

func (s *Server) finish(operation operations.Operation, state operations.State, code, message string) {
	var codePtr, messagePtr *string
	if code != "" {
		codePtr = &code
	}
	if message != "" {
		messagePtr = &message
	}

	if err := s.Operations.Finish(operation.ID, state, codePtr, messagePtr, s.now()); err != nil {
		return
	}

	finished, _ := s.Operations.GetAny(operation.ID)
	s.auditTerminal(finished, code)
}

func (s *Server) auditTerminal(finished operations.Operation, code string) {
	s.Audit.Write("control", map[string]any{
		"ts":                     s.now().Format(time.RFC3339),
		"request_id":             finished.RequestID,
		"key_id":                 finished.KeyID,
		"source_ip":              finished.SourceIP,
		"service_id":             finished.ServiceID,
		"action":                 finished.Action,
		"result":                 string(finished.State),
		"operation_id":           finished.ID,
		"operation_state":        string(finished.State),
		"error_code":             code,
		"idempotency_key_sha256": finished.IdempotencySHA256,
	})
}

// AuditRecovered writes terminal audit records for operations interrupted by a
// previous process. The operation store already made their state durable.
func (s *Server) AuditRecovered(recovered []operations.Operation) {
	for _, operation := range recovered {
		code := "operation_interrupted"
		if operation.ErrorCode != nil {
			code = *operation.ErrorCode
		}
		s.auditTerminal(operation, code)
	}
}

func (s *Server) auditControl(context auth.Context, r *http.Request, serviceID, action, result string, operation operations.Operation, started time.Time) {
	s.Audit.Write("control", s.controlAuditFields(context, r, serviceID, action, result, operation, started))
}

func (s *Server) auditDenied(context auth.Context, r *http.Request, serviceID, action, code string, started time.Time) {
	operation := operations.Operation{}
	fields := s.controlAuditFields(context, r, serviceID, action, "denied", operation, started)
	fields["error_code"] = code
	s.Audit.Write("control", fields)
}

func (s *Server) controlAuditFields(context auth.Context, r *http.Request, serviceID, action, result string, operation operations.Operation, started time.Time) map[string]any {
	fields := map[string]any{
		"request_id":             context.RequestID,
		"key_id":                 context.KeyID,
		"source_ip":              remoteIP(r),
		"service_id":             serviceID,
		"action":                 action,
		"result":                 result,
		"duration_ms":            time.Since(started).Milliseconds(),
		"idempotency_key_sha256": operations.HashIdempotencyKey(context.IdempotencyKey),
	}

	if operation.ID != "" {
		fields["operation_id"] = operation.ID
		fields["operation_state"] = string(operation.State)
	}
	if operation.ErrorCode != nil {
		fields["error_code"] = *operation.ErrorCode
	}

	return fields
}

func remoteIP(r *http.Request) string {
	host, _, err := net.SplitHostPort(r.RemoteAddr)
	if err == nil {
		return host
	}

	return r.RemoteAddr
}

func controlObservation(action string, result launchd.Result) (noop bool, conflict bool) {
	switch result.State {
	case launchd.StateStarting, launchd.StateStopping, launchd.StateUnknown:
		return false, true
	}

	if action == "start" {
		return result.State == launchd.StateRunning, false
	}

	if !result.Loaded || result.State == launchd.StateStopped {
		return true, false
	}

	if result.State == launchd.StateRunning || result.State == launchd.StateError {
		return false, false
	}

	return false, true
}

func operationStatus(operation operations.Operation) int {
	if operation.State == operations.Noop {
		return http.StatusOK
	}

	return http.StatusAccepted
}

func (s *Server) writeOperation(w http.ResponseWriter, requestID string, operation operations.Operation, status int) {
	s.writeJSON(w, requestID, status, map[string]any{"operation": operationView(operation)})
}

type operationJSON struct {
	ID         string  `json:"id"`
	ServiceID  string  `json:"service_id"`
	Action     string  `json:"action"`
	State      string  `json:"state"`
	AcceptedAt string  `json:"accepted_at"`
	StartedAt  *string `json:"started_at"`
	FinishedAt *string `json:"finished_at"`
	ErrorCode  *string `json:"error_code"`
	Message    *string `json:"message"`
}

func operationView(operation operations.Operation) operationJSON {
	view := operationJSON{
		ID:         operation.ID,
		ServiceID:  operation.ServiceID,
		Action:     operation.Action,
		State:      string(operation.State),
		AcceptedAt: operation.AcceptedAt.UTC().Format(time.RFC3339),
		ErrorCode:  operation.ErrorCode,
		Message:    operation.Message,
	}
	if operation.StartedAt != nil {
		started := operation.StartedAt.UTC().Format(time.RFC3339)
		view.StartedAt = &started
	}
	if operation.FinishedAt != nil {
		finished := operation.FinishedAt.UTC().Format(time.RFC3339)
		view.FinishedAt = &finished
	}

	return view
}

func (s *Server) check(service config.Service) health.Result {
	if service.Kind == "http" {
		if service.Health == nil {
			return unknownResult("The service has no health configuration.")
		}

		return s.Probe.Check(context.Background(), *service.Health)
	}

	result, err := s.Launchd.Read(context.Background(), service.Label)
	if err != nil {
		return unknownResult("The launchd state could not be read.")
	}

	switch result.State {
	case launchd.StateRunning:
		if service.Health == nil {
			return health.Result{State: health.StateUp, CheckedAt: time.Now().UTC().Format(time.RFC3339)}
		}

		return s.Probe.Check(context.Background(), *service.Health)
	case launchd.StateStarting, launchd.StateStopping:
		return health.Result{State: health.StateDegraded, CheckedAt: time.Now().UTC().Format(time.RFC3339)}
	case launchd.StateStopped, launchd.StateError:
		return health.Result{State: health.StateDown, CheckedAt: time.Now().UTC().Format(time.RFC3339)}
	default:
		return unknownResult("The launchd state is not recognized.")
	}
}

func (s *Server) service(id string) (config.Service, bool) {
	for _, service := range s.Config.Services {
		if service.ID == id {
			return service, true
		}
	}

	return config.Service{}, false
}

func readBody(r *http.Request, allowBody bool) ([]byte, int, string, string) {
	if r.ContentLength > maxRequestBody {
		return nil, http.StatusRequestEntityTooLarge, "payload_too_large", "The request body is too large."
	}

	reader := io.LimitReader(r.Body, maxRequestBody+1)
	body, err := io.ReadAll(reader)
	if err != nil {
		return nil, http.StatusBadRequest, "invalid_request", "The request body could not be read."
	}

	if len(body) > maxRequestBody {
		return nil, http.StatusRequestEntityTooLarge, "payload_too_large", "The request body is too large."
	}

	if len(body) != 0 && !allowBody {
		return nil, http.StatusBadRequest, "invalid_request", "This endpoint requires an empty request body."
	}

	return body, 0, "", ""
}

func (s *Server) writeAuthError(w http.ResponseWriter, r *http.Request, requestID string, err error) {
	var authErr *auth.Error
	if errors.As(err, &authErr) {
		s.Audit.Write("auth_failure", map[string]any{
			"request_id": requestID,
			"source_ip":  remoteIP(r),
			"reason":     authErr.Code,
		})
		s.writeError(w, requestID, authErr.Status, authErr.Code, authErr.Message)
		return
	}

	s.writeError(w, requestID, http.StatusUnauthorized, "authentication_failed", "The request could not be authenticated.")
}

func (s *Server) writeError(w http.ResponseWriter, requestID string, status int, code, message string) {
	payload := map[string]any{
		"error": map[string]any{
			"code":       code,
			"message":    message,
			"request_id": requestID,
		},
	}

	s.writeJSON(w, requestID, status, payload)
}

func (s *Server) writeJSON(w http.ResponseWriter, requestID string, status int, payload any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.Header().Set("Cache-Control", "no-store")
	if requestID != "" {
		w.Header().Set(auth.HeaderRequestID, requestID)
	}

	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(payload)
}

func unknownResult(message string) health.Result {
	return health.Result{
		State:     health.StateUnknown,
		CheckedAt: time.Now().UTC().Format(time.RFC3339),
		Message:   &message,
	}
}

func containsMethod(methods []string, method string) bool {
	for _, candidate := range methods {
		if candidate == method {
			return true
		}
	}

	return false
}

// RecoverPending resumes queued operations that were accepted but never
// dispatched before a restart. Running operations were already marked unknown
// by the store and are never re-dispatched.
func (s *Server) RecoverPending(pending []operations.Operation) {
	for _, operation := range pending {
		go s.execute(operation.ID)
	}
}

// Shutdown settles any operation still dispatching as unknown so a graceful
// stop never leaves a non-terminal row behind.
func (s *Server) Shutdown() {
	if s.Operations != nil {
		interrupted, _ := s.Operations.InterruptRunning(s.now())
		for _, operation := range interrupted {
			code := "operation_interrupted"
			if operation.ErrorCode != nil {
				code = *operation.ErrorCode
			}
			s.auditTerminal(operation, code)
		}
	}
}
