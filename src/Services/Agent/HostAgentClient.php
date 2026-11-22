<?php

namespace NuLaunchpad\Services\Agent;

use JsonException;
use NuLaunchpad\Services\LiteLlm\LmStudioLoadOptions;

final class HostAgentClient implements AgentInventoryClient
{
    private const UUID_PATTERN = '/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/';
    private const SERVICE_PATTERN = '/^[a-z0-9][a-z0-9-]{0,63}$/';
    private const OPERATION_PATTERN = '/^op_[A-Za-z0-9_-]{20,64}$/';
    private const MODEL_CONTROL_TIMEOUT_MS = 15_000;
    private const ESTIMATE_TIMEOUT_MS = 25_000;

    public function __construct(
        private readonly HostAgentConfig $config,
        private readonly AgentTransport $transport,
    ) {
    }

    /**
     * @return array<string, mixed>
     */
    public function host(): array
    {
        return $this->get('/v1/host');
    }

    /**
     * @return array<string, mixed>
     */
    public function services(): array
    {
        return $this->get('/v1/services');
    }

    /**
     * @return array<string, mixed>
     */
    public function health(string $serviceId): array
    {
        $this->assertServiceId($serviceId);

        return $this->post('/v1/services/' . $serviceId . '/health');
    }

    /**
     * Read the allowlisted model inventory for one http service. The agent
     * only ever calls that service's configured /api/v0/models path.
     *
     * @return array<string, mixed>
     */
    public function models(string $serviceId): array
    {
        $this->assertServiceId($serviceId);

        return $this->get('/v1/services/' . $serviceId . '/models');
    }

    /**
     * Read CPU, memory and GPU load from the Mac the agent runs on.
     *
     * @return array<string, mixed>
     */
    public function hostMetrics(): array
    {
        return $this->get('/v1/host/metrics');
    }

    /**
     * Ask the agent for LM Studio's own memory estimate for one model and
     * context. The agent runs the local CLI, so this never loads the model.
     *
     * @return array{estimate: array<string, mixed>, message: null}|array{estimate: null, message: string}
     */
    public function estimateModel(string $serviceId, string $model, ?int $contextLength): array
    {
        $this->assertServiceId($serviceId);
        $payload = ['model' => $this->identifier($model)];
        if ($contextLength !== null) {
            $payload['context_length'] = $contextLength;
        }

        $response = $this->request(
            'POST',
            '/v1/services/' . $serviceId . '/models/estimate',
            '',
            null,
            false,
            json_encode($payload, JSON_THROW_ON_ERROR),
            self::ESTIMATE_TIMEOUT_MS,
        );

        if (! array_key_exists('estimate', $response) || ! array_key_exists('message', $response)) {
            throw new AgentException('invalid_response', 'The host agent returned an invalid memory estimate.', 502);
        }

        $estimate = $response['estimate'];
        $message = $response['message'];
        if (($estimate !== null && ! is_array($estimate))
            || ($message !== null && ! is_string($message))
            || ($estimate === null) === ($message === null)) {
            throw new AgentException('invalid_response', 'The host agent returned an invalid memory estimate.', 502);
        }

        return ['estimate' => $estimate, 'message' => $message];
    }

    /**
     * Ask the agent to queue one LM Studio load or unload. The agent answers
     * with an operation immediately and runs the control call in the
     * background, so this request never waits for a model load.
     */
    public function startModelControl(
        string $serviceId,
        string $action,
        string $identifier,
        LmStudioLoadOptions $options = new LmStudioLoadOptions(),
    ): AgentOperation {
        if (! in_array($action, ['load', 'unload'], true)) {
            throw new AgentException('invalid_action', 'Only load and unload are supported.', 422);
        }

        $this->assertServiceId($serviceId);

        $payload = $action === 'load'
            ? ['model' => $this->identifier($identifier)] + $options->payload()
            : ['instance_id' => $this->identifier($identifier)];
        $requestId = HostAgentSigner::requestId();

        $response = $this->request(
            'POST',
            '/v1/services/' . $serviceId . '/models/' . $action,
            $requestId,
            $requestId,
            true,
            json_encode($payload, JSON_THROW_ON_ERROR),
            self::MODEL_CONTROL_TIMEOUT_MS,
        );

        return $this->operationFromResponse($response, $serviceId, $action);
    }

    /**
     * Ask the agent to queue one swap: unload the current instance, then load
     * the target model. The agent returns one operation for the whole sequence.
     */
    public function startModelSwap(
        string $serviceId,
        string $model,
        string $instanceId,
        LmStudioLoadOptions $options = new LmStudioLoadOptions(),
    ): AgentOperation {
        $this->assertServiceId($serviceId);

        $payload = [
            'model' => $this->identifier($model),
            'instance_id' => $this->identifier($instanceId),
        ] + $options->payload();
        $requestId = HostAgentSigner::requestId();

        $response = $this->request(
            'POST',
            '/v1/services/' . $serviceId . '/models/swap',
            $requestId,
            $requestId,
            true,
            json_encode($payload, JSON_THROW_ON_ERROR),
            self::MODEL_CONTROL_TIMEOUT_MS,
        );

        return $this->operationFromResponse($response, $serviceId, 'swap');
    }

    /**
     * @param array<string, mixed> $response
     */
    private function operationFromResponse(array $response, string $serviceId, string $action): AgentOperation
    {
        if (! is_array($response['operation'] ?? null)) {
            throw new AgentException(
                'agent_outdated',
                'The host agent does not support asynchronous model operations yet. Update the agent to 0.5.0 or newer, then retry.',
                502,
                true,
            );
        }

        try {
            $operation = AgentOperation::fromPayload($response['operation']);
        } catch (AgentException $exception) {
            // A 2xx answer means the operation may already be queued even when
            // its payload is unusable.
            throw new AgentException(
                $exception->errorCode,
                $exception->getMessage(),
                502,
                true,
                $exception,
                $exception->agentCode,
            );
        }
        if ($operation->serviceId !== $serviceId || $operation->action !== $action) {
            throw new AgentException('invalid_response', 'The host agent returned an operation for another request.', 502, true);
        }

        return $operation;
    }

    public function modelOperation(string $operationId): AgentOperation
    {
        if (! preg_match(self::OPERATION_PATTERN, $operationId)) {
            throw new AgentException('invalid_operation_id', 'The host agent operation ID is invalid.', 422);
        }

        $response = $this->request('GET', '/v1/operations/' . $operationId);

        return AgentOperation::fromPayload($response['operation'] ?? []);
    }

    public function start(string $serviceId, string $idempotencyKey, string $requestId): AgentOperation
    {
        return $this->control($serviceId, 'start', $idempotencyKey, $requestId);
    }

    public function stop(string $serviceId, string $idempotencyKey, string $requestId): AgentOperation
    {
        return $this->control($serviceId, 'stop', $idempotencyKey, $requestId);
    }

    public function operation(string $operationId, string $requestId): AgentOperation
    {
        if (! preg_match(self::OPERATION_PATTERN, $operationId)) {
            throw new AgentException('invalid_operation_id', 'The host agent operation ID is invalid.', 422);
        }
        if (! preg_match(self::UUID_PATTERN, $requestId)) {
            throw new AgentException('invalid_request_id', 'The host agent request ID is invalid.', 422);
        }

        $response = $this->request('GET', '/v1/operations/' . $operationId, '', $requestId, false);

        return AgentOperation::fromPayload($response['operation'] ?? []);
    }

    private function identifier(string $value): string
    {
        $value = trim($value);

        if ($value === '' || mb_strlen($value) > 200 || preg_match('/[\x00-\x1F\x7F]/', $value) === 1) {
            throw new AgentException('invalid_model', 'The model or instance identifier is not valid.', 422);
        }

        return $value;
    }

    private function control(string $serviceId, string $action, string $idempotencyKey, string $requestId): AgentOperation
    {
        $this->assertServiceId($serviceId);
        if (! preg_match(self::UUID_PATTERN, $idempotencyKey)) {
            throw new AgentException('invalid_idempotency_key', 'The host agent idempotency key must be UUIDv4.', 422);
        }
        if (! preg_match(self::UUID_PATTERN, $requestId)) {
            throw new AgentException('invalid_request_id', 'The host agent request ID must be UUIDv4.', 422);
        }

        $response = $this->request(
            'POST',
            '/v1/services/' . $serviceId . '/' . $action,
            $idempotencyKey,
            $requestId,
            true,
        );

        try {
            $operation = AgentOperation::fromPayload($response['operation'] ?? []);
        } catch (AgentException $exception) {
            // A 2xx control response means the agent may have dispatched even
            // when its operation payload is unusable.
            throw new AgentException(
                $exception->errorCode,
                $exception->getMessage(),
                502,
                true,
                $exception,
                $exception->agentCode,
            );
        }
        if ($operation->serviceId !== $serviceId || $operation->action !== $action) {
            throw new AgentException('invalid_response', 'The host agent returned an operation for another request.', 502, true);
        }

        return $operation;
    }

    private function assertServiceId(string $serviceId): void
    {
        if (! preg_match(self::SERVICE_PATTERN, $serviceId)) {
            throw new AgentException('invalid_service_id', 'The host agent service ID is invalid.', 422);
        }
    }

    /**
     * @return array<string, mixed>
     */
    private function get(string $path): array
    {
        return $this->request('GET', $path);
    }

    /**
     * @return array<string, mixed>
     */
    private function post(string $path): array
    {
        return $this->request('POST', $path);
    }

    /**
     * @return array<string, mixed>
     */
    private function request(
        string $method,
        string $path,
        string $idempotencyKey = '',
        ?string $requestId = null,
        bool $control = false,
        string $body = '',
        ?int $timeoutMs = null,
    ): array {
        $this->config->assertUsable();
        $requestId ??= HostAgentSigner::requestId();
        $nonce = HostAgentSigner::nonce();
        $timestamp = (string) time();
        $signature = HostAgentSigner::sign(
            $method,
            $path,
            $this->config->keyId,
            $timestamp,
            $nonce,
            $requestId,
            $idempotencyKey,
            $body,
            $this->config->secretBytes(),
        );

        $headers = [
            'X-NLP-Key-Id' => $this->config->keyId,
            'X-NLP-Timestamp' => $timestamp,
            'X-NLP-Nonce' => $nonce,
            'X-NLP-Request-Id' => $requestId,
            'X-NLP-Signature' => $signature,
        ];
        if ($idempotencyKey !== '') {
            $headers['Idempotency-Key'] = $idempotencyKey;
        }
        if ($body !== '') {
            $headers['Content-Type'] = 'application/json';
        }

        try {
            $response = $this->transport->send(
                $method,
                $this->config->url($path),
                $headers,
                $body,
                $timeoutMs ?? $this->config->timeoutMs,
                $this->config->maxResponseBytes,
            );
        } catch (AgentException $exception) {
            throw new AgentException(
                $exception->errorCode,
                $exception->getMessage(),
                $exception->httpStatus,
                $control,
                $exception,
                $exception->agentCode,
            );
        }

        $echo = $response->header('X-NLP-Request-Id');
        if (count($echo) !== 1 || $echo[0] !== $requestId) {
            throw new AgentException('invalid_response', 'The host agent response did not echo the request ID.', 502, $control);
        }

        if ($response->status < 200 || $response->status >= 300) {
            $this->throwResponseError($response, $control);
        }

        $contentType = $response->header('Content-Type');
        if ($contentType === [] || ! str_contains(strtolower($contentType[0]), 'application/json')) {
            throw new AgentException('invalid_response', 'The host agent returned an unexpected content type.', 502, $control);
        }

        try {
            $decoded = json_decode($response->body, true, 512, JSON_THROW_ON_ERROR);
        } catch (JsonException) {
            throw new AgentException('invalid_response', 'The host agent returned invalid JSON.', 502, $control);
        }

        if (! is_array($decoded)) {
            throw new AgentException('invalid_response', 'The host agent returned an invalid response.', 502, $control);
        }

        return $decoded;
    }

    private function throwResponseError(AgentResponse $response, bool $control): never
    {
        $agentCode = null;
        $agentMessage = null;
        $error = json_decode($response->body, true);
        if (is_array($error) && is_array($error['error'] ?? null)) {
            $candidate = $error['error']['code'] ?? null;
            if (is_string($candidate) && preg_match('/^[a-z0-9_]{1,64}$/', $candidate)) {
                $agentCode = $candidate;
            }

            $candidate = $error['error']['message'] ?? null;
            if (is_string($candidate) && trim($candidate) !== '') {
                $agentMessage = mb_substr(trim($candidate), 0, 300);
            }
        }

        // A 502 means the agent answered and its upstream failed, so the
        // action was definitively not queued. A timeout or a bare 5xx may
        // still have dispatched a control action.
        $possiblyDispatched = $control && $response->status >= 500 && $response->status !== 502;
        $httpStatus = match (true) {
            $response->status === 401 => 502,
            $response->status === 403 => 502,
            $response->status === 404 => 502,
            $response->status === 409 => 409,
            $response->status === 429 => 429,
            $response->status === 502 => 502,
            $response->status === 504 => 504,
            $response->status >= 500 => 503,
            default => 502,
        };
        $errorCode = match (true) {
            $response->status === 401 => 'authentication_failed',
            $response->status === 403 => 'agent_forbidden',
            $response->status === 404 => 'agent_not_found',
            $response->status === 409 => match ($agentCode) {
                // Older agents used operation_in_progress for the same lock.
                'control_in_progress', 'operation_in_progress' => 'control_in_progress',
                'idempotency_conflict' => 'idempotency_conflict',
                default => 'state_conflict',
            },
            $response->status === 429 => 'rate_limited',
            $response->status === 502 => 'upstream_error',
            $response->status === 504 => 'upstream_timeout',
            $response->status >= 500 => 'unavailable',
            default => 'agent_error',
        };
        $message = match ($errorCode) {
            'upstream_error', 'upstream_timeout' => $agentMessage ?? 'The host agent could not complete the request.',
            'control_in_progress' => 'Another administrator is already running a control action for this service. Wait for it to finish, then retry.',
            'idempotency_conflict' => 'The host agent rejected the idempotency key.',
            'state_conflict' => 'The host agent refused the action because the service state changed.',
            'rate_limited' => 'The host agent is rate limiting requests.',
            'authentication_failed' => 'The host agent rejected the request.',
            'agent_forbidden', 'agent_not_found' => 'The host agent configuration does not match this service.',
            'unavailable' => 'The host agent is unavailable.',
            default => 'The host agent returned an error.',
        };

        throw new AgentException($errorCode, $message, $httpStatus, $possiblyDispatched, null, $agentCode);
    }
}
