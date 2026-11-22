<?php

namespace NuLaunchpad\Services\LiteLlm;

use NuLaunchpad\Services\Agent\AgentException;
use NuLaunchpad\Services\Agent\AgentInventoryClient;
use NuLaunchpad\Services\Agent\CurlAgentTransport;
use NuLaunchpad\Services\Agent\HostAgentClient;
use NuLaunchpad\Services\Agent\HostAgentConfig;
use Pterodactyl\Services\Extensions\ExtensionSettingsRegistry;

final class LmStudioModelService
{
    private const MAX_MODELS = 200;

    public const DEFAULT_MEMORY_RESERVE_MB = 2048;

    public const MAX_MEMORY_RESERVE_MB = 1048576;

    public const MAX_CONTEXT_LENGTH = 10000000;

    public const DEFAULT_LOAD_TIMEOUT_MS = 180000;

    public const MIN_LOAD_TIMEOUT_MS = 10000;

    public const MAX_LOAD_TIMEOUT_MS = 600000;

    public function __construct(
        private readonly LmStudioTransport $transport = new CurlLiteLlmTransport(),
        private readonly ?AgentInventoryClient $agent = null,
    ) {
    }

    /**
     * Read LM Studio's downloaded-model inventory, including whether each
     * model is currently loaded. Only identifiers, type, state, quantization,
     * and size estimates are returned; paths and the rest of each entry stay
     * on the server. An agent-backed read also reports the service's effective
     * load timeout.
     *
     * When agent_lmstudio_service_id is set the read goes through the signed
     * host agent, so LM Studio can stay bound to loopback. Otherwise the panel
     * reads lmstudio_base_url directly.
     *
     * @return array{
     *     message: string|null,
     *     models: list<array{id: string, type: string, state: string, quantization: string|null, size_bytes: int|null, max_context_length: int|null, context_length: int|null}>,
     *     load_timeout_ms: int|null
     * }
     */
    public function inventory(ExtensionSettingsRegistry $settings): array
    {
        $config = $settings->get('nulaunchpad');
        $agentServiceId = $config->get('agent_lmstudio_service_id', '');

        if (is_string($agentServiceId) && $agentServiceId !== '') {
            return $this->agentInventory($settings, $agentServiceId);
        }

        $base = HttpUrl::origin($config->get('lmstudio_base_url', ''));

        if ($base === null) {
            return $this->result(
                'Set agent_lmstudio_service_id to read the inventory through the host agent, or set lmstudio_base_url to read LM Studio directly. Use the LM Studio server origin, without a path.',
                [],
            );
        }

        $response = $this->transport->getInventory($base);

        if ($response->error !== null || $response->status === 0) {
            return $this->result('The LM Studio server could not be reached.', []);
        }

        if ($response->status !== 200) {
            return $this->result(
                'LM Studio returned HTTP '.$response->status.' for its model list.',
                [],
            );
        }

        $decoded = json_decode($response->body, true);
        $entries = is_array($decoded) ? ($decoded['data'] ?? null) : null;

        if (! is_array($entries)) {
            return $this->result('LM Studio returned an invalid model list.', []);
        }

        return $this->result(null, $this->entries($entries));
    }

    /**
     * Ask the host agent for LM Studio's own resource estimate for one model
     * and context. The CLI runs only for this request; the inventory read
     * never invokes it.
     *
     * @return array{estimate: array<string, mixed>, message: null}|array{estimate: null, message: string}
     */
    public function estimate(ExtensionSettingsRegistry $settings, string $model, ?int $contextLength = null): array
    {
        $model = $this->text($model, 200);
        if ($model === null) {
            return ['estimate' => null, 'message' => 'The model identifier is not valid.'];
        }

        $config = $settings->get('nulaunchpad');
        $agentServiceId = $config->get('agent_lmstudio_service_id', '');
        if (! is_string($agentServiceId) || $agentServiceId === '') {
            return [
                'estimate' => null,
                'message' => 'The memory estimate needs the host agent, which runs the LM Studio CLI on the model host.',
            ];
        }

        $contextLength = $this->clampContext(
            $settings,
            $model,
            new LmStudioLoadOptions(contextLength: $contextLength),
        )->contextLength;

        $client = $this->agentClient($settings);

        return $client->estimateModel($agentServiceId, $model, $contextLength);
    }

    /**
     * Queue one downloaded model for loading into memory. Through the agent
     * this returns an operation immediately; a direct LM Studio load still
     * runs synchronously and returns its result.
     *
     * @return array{
     *     operation: array<string, mixed>|null,
     *     result: array{
     *         message: string|null,
     *         model: string|null,
     *         status: string|null,
     *         instance_id: string|null,
     *         load_time_seconds: float|null
     *     }|null
     * }
     */
    public function load(
        ExtensionSettingsRegistry $settings,
        string $model,
        LmStudioLoadOptions $options = new LmStudioLoadOptions(),
    ): array {
        return $this->control($settings, 'load', $model, $this->clampContext($settings, $model, $options));
    }

    /**
     * @return array{
     *     operation: array<string, mixed>|null,
     *     result: array{
     *         message: string|null,
     *         model: string|null,
     *         status: string|null,
     *         instance_id: string|null,
     *         load_time_seconds: float|null
     *     }|null
     * }
     */
    public function unload(ExtensionSettingsRegistry $settings, string $instanceId): array
    {
        return $this->control($settings, 'unload', $instanceId);
    }

    /**
     * Unload the current instance and load the target as one agent operation.
     * This is agent-only: the Panel cannot make the two direct LM Studio
     * requests atomic, and an unload followed by a failed load must be visible
     * as one tracked result.
     *
     * @return array{
     *     operation: array<string, mixed>|null,
     *     result: array{
     *         message: string|null,
     *         model: string|null,
     *         status: string|null,
     *         instance_id: string|null,
     *         load_time_seconds: float|null
     *     }|null
     * }
     */
    public function swap(
        ExtensionSettingsRegistry $settings,
        string $model,
        string $instanceId,
        LmStudioLoadOptions $options = new LmStudioLoadOptions(),
    ): array {
        $model = $this->text($model, 200);
        $instanceId = $this->text($instanceId, 200);

        if ($model === null || $instanceId === null) {
            return $this->failed('The model or instance identifier is not valid.');
        }

        $config = $settings->get('nulaunchpad');
        $agentServiceId = $config->get('agent_lmstudio_service_id', '');

        if (! is_string($agentServiceId) || $agentServiceId === '') {
            return $this->failed(
                'Swapping models needs the host agent, which unloads the current model before loading the target.',
            );
        }

        try {
            $client = $this->agentClient($settings);
            $host = $client->host();
        } catch (AgentException $exception) {
            return $this->failed($this->agentFailure($exception));
        }

        $capabilities = $host['capabilities'] ?? null;

        if (! is_array($capabilities) || ! in_array('models.control', $capabilities, true)) {
            return $this->failed(
                'The host agent does not support model load or unload requests yet. Update the agent to a build that advertises models.control, then retry.',
            );
        }

        if (! in_array('models.swap', $capabilities, true)) {
            return $this->failed(
                'The host agent does not support safe model swaps yet. Update the agent to a build that advertises models.swap, then retry.',
            );
        }

        $options = $this->clampContext($settings, $model, $options);

        try {
            $operation = $client->startModelSwap($agentServiceId, $model, $instanceId, $options);
        } catch (AgentException $exception) {
            if ($exception->errorCode === 'control_in_progress') {
                throw $exception;
            }

            $message = match ($exception->errorCode) {
                'agent_forbidden' => 'The host agent service does not allow model load or unload requests. Add the load and unload actions to that service and restart the agent.',
                default => $this->agentFailure($exception),
            };

            return $this->failed($message);
        }

        return ['operation' => $operation->toArray(), 'result' => null];
    }

    /**
     * Read the current state of one queued model operation through the agent.
     *
     * @return array{operation: array<string, mixed>}
     */
    public function operation(ExtensionSettingsRegistry $settings, string $operationId): array
    {
        $config = $settings->get('nulaunchpad');
        $agentServiceId = $config->get('agent_lmstudio_service_id', '');

        if (! is_string($agentServiceId) || $agentServiceId === '') {
            throw new AgentException(
                'agent_not_configured',
                'Set agent_lmstudio_service_id to read model operations through the host agent.',
                422,
            );
        }

        $client = $this->agentClient($settings);
        $host = $client->host();
        $capabilities = $host['capabilities'] ?? null;

        if (! is_array($capabilities) || ! in_array('models.control', $capabilities, true)) {
            throw new AgentException(
                'agent_outdated',
                'The host agent does not support model load or unload requests yet. Update the agent to a build that advertises models.control, then retry.',
                502,
            );
        }

        $operation = $client->modelOperation($operationId);

        if ($operation->serviceId !== $agentServiceId) {
            throw new AgentException('operation_not_found', 'The requested operation was not found.', 404);
        }

        return ['operation' => $operation->toArray()];
    }

    /**
     * Memory kept free for macOS and other applications when estimating
     * whether a model fits. The setting is stored in MiB.
     */
    public static function memoryReserveBytes(ExtensionSettingsRegistry $settings): int
    {
        $config = $settings->get('nulaunchpad');
        $reserveMb = (int) $config->get('agent_model_memory_reserve_mb', self::DEFAULT_MEMORY_RESERVE_MB);
        $reserveMb = min(self::MAX_MEMORY_RESERVE_MB, max(0, $reserveMb));

        return $reserveMb * 1024 * 1024;
    }

    public static function usableMemoryBytes(?int $available, int $reserve): ?int
    {
        if ($available === null || $available < 0) {
            return null;
        }

        return max(0, $available - $reserve);
    }

    /**
     * Refuse a load that cannot fit in currently available host memory after
     * the configured reserve. A missing size, agent or metrics reading allows
     * the load, because the control request reports those failures with better
     * context. An explicit override skips the estimate.
     */
    public function memoryConflict(
        ExtensionSettingsRegistry $settings,
        string $model,
        bool $override = false,
    ): ?string
    {
        if ($override) {
            return null;
        }

        $config = $settings->get('nulaunchpad');
        $agentServiceId = $config->get('agent_lmstudio_service_id', '');

        if (! is_string($agentServiceId) || $agentServiceId === '') {
            return null;
        }

        try {
            $client = $this->agentClient($settings);
            $host = $client->host();
            $capabilities = $host['capabilities'] ?? null;

            if (! is_array($capabilities)
                || ! in_array('models.control', $capabilities, true)
                || ! in_array('metrics.host', $capabilities, true)) {
                return null;
            }

            $inventory = $client->models($agentServiceId);
        } catch (AgentException) {
            return null;
        }

        $size = null;
        $entries = $inventory['models'] ?? [];
        foreach (is_array($entries) ? $entries : [] as $entry) {
            if (is_array($entry) && ($entry['id'] ?? null) === $model && is_numeric($entry['size_bytes'] ?? null)) {
                $size = (int) $entry['size_bytes'];
                break;
            }
        }

        if ($size === null || $size <= 0) {
            return null;
        }

        // Read host metrics only once a size makes a fit estimate possible.
        try {
            $metrics = $client->hostMetrics();
        } catch (AgentException) {
            return null;
        }

        $available = $metrics['metrics']['memory']['available_bytes'] ?? null;
        $availableBytes = is_numeric($available) ? (int) $available : null;
        $reserve = self::memoryReserveBytes($settings);
        $usable = self::usableMemoryBytes($availableBytes, $reserve);

        if ($usable === null) {
            return null;
        }

        if ($size <= $usable) {
            return null;
        }

        if ($reserve > 0) {
            return sprintf(
                'That model needs %s, but only %s is usable after the %s memory reserve (%s available on the host). Load it anyway to override the fit check, or unload a model or free memory.',
                $this->formatBytes($size),
                $this->formatBytes($usable),
                $this->formatBytes($reserve),
                $this->formatBytes($availableBytes),
            );
        }

        return sprintf(
            'That model needs %s but only %s is available on the host. Load it anyway to override the fit check, or unload a model or free memory.',
            $this->formatBytes($size),
            $this->formatBytes($availableBytes),
        );
    }

    /**
     * Cap a requested context length at the model's reported maximum. The
     * controller has already bounded the value; the inventory is read only
     * when a context length was supplied, so an ordinary load does not pay
     * for an extra round trip.
     */
    private function clampContext(
        ExtensionSettingsRegistry $settings,
        string $model,
        LmStudioLoadOptions $options,
    ): LmStudioLoadOptions {
        if ($options->contextLength === null) {
            return $options;
        }

        $inventory = $this->inventory($settings);

        foreach ($inventory['models'] as $entry) {
            if (is_array($entry)
                && ($entry['id'] ?? null) === $model
                && is_numeric($entry['max_context_length'] ?? null)
                && (int) $entry['max_context_length'] > 0) {
                return $options->withContextLength(
                    min($options->contextLength, (int) $entry['max_context_length']),
                );
            }
        }

        return $options;
    }

    /**
     * @return array{
     *     operation: array<string, mixed>|null,
     *     result: array{
     *         message: string|null,
     *         model: string|null,
     *         status: string|null,
     *         instance_id: string|null,
     *         load_time_seconds: float|null
     *     }|null
     * }
     */
    private function control(
        ExtensionSettingsRegistry $settings,
        string $action,
        string $identifier,
        LmStudioLoadOptions $options = new LmStudioLoadOptions(),
    ): array {
        $identifier = $this->text($identifier, 200);

        if ($identifier === null) {
            return $this->failed('The model or instance identifier is not valid.');
        }

        $config = $settings->get('nulaunchpad');
        $agentServiceId = $config->get('agent_lmstudio_service_id', '');

        if (is_string($agentServiceId) && $agentServiceId !== '') {
            return $this->agentControl($settings, $agentServiceId, $action, $identifier, $options);
        }

        $base = HttpUrl::origin($config->get('lmstudio_base_url', ''));

        if ($base === null) {
            return $this->failed(
                'Set agent_lmstudio_service_id to manage models through the host agent, or set lmstudio_base_url to reach LM Studio directly. Use the LM Studio server origin, without a path.',
            );
        }

        // The timeout comes straight from settings, so clamp it to the range
        // the setting definition allows; curl treats 0 as "no timeout".
        $loadTimeout = (int) $config->get('agent_model_load_timeout_ms', self::DEFAULT_LOAD_TIMEOUT_MS);
        $loadTimeout = min(self::MAX_LOAD_TIMEOUT_MS, max(self::MIN_LOAD_TIMEOUT_MS, $loadTimeout));

        $response = $action === 'load'
            ? $this->transport->loadModel($base, $identifier, $loadTimeout, $options)
            : $this->transport->unloadModel($base, $identifier);

        if ($response->error !== null || $response->status === 0) {
            if ($response->error === 'timeout') {
                return $this->failed($action === 'load'
                    ? 'LM Studio did not answer before the load timeout. The model may still be loading.'
                    : 'LM Studio did not answer before the unload timeout. The model may still be loaded.');
            }

            return $this->failed('The LM Studio server could not be reached.');
        }

        $decoded = json_decode($response->body, true);
        $decoded = is_array($decoded) ? $decoded : [];
        $errorType = is_array($decoded['error'] ?? null)
            ? (string) ($decoded['error']['type'] ?? '')
            : '';

        if ($response->status === 404 || $response->status === 405) {
            // LM Studio answers an unknown model or instance with 404
            // model_not_found, so only a bare 404 means an old build.
            if ($errorType === 'model_not_found') {
                return $this->failed('LM Studio could not find that downloaded model or loaded instance.');
            }

            return $this->failed('LM Studio does not support model load or unload requests. Update LM Studio to 0.4.0 or newer.');
        }

        if ($response->status === 401 || $response->status === 403) {
            return $this->failed('LM Studio rejected the request. Check its API token settings.');
        }

        if ($response->status < 200 || $response->status >= 300) {
            return $this->failed('LM Studio returned HTTP ' . $response->status . ' for the model request.');
        }

        $instanceId = $this->text($decoded['instance_id'] ?? null, 200);
        $status = $this->text($decoded['status'] ?? null, 40)
            ?? ($action === 'load' ? 'loaded' : 'unloaded');
        $loadTime = is_numeric($decoded['load_time_seconds'] ?? null)
            ? (float) $decoded['load_time_seconds']
            : null;

        return [
            'operation' => null,
            'result' => $this->controlResult(
                null, $action === 'load' ? $identifier : ($instanceId ?? $identifier),
                $status,
                $instanceId ?? ($action === 'unload' ? $identifier : null),
                $loadTime,
            ),
        ];
    }

    /**
     * @return array{
     *     operation: array<string, mixed>|null,
     *     result: array{
     *         message: string|null,
     *         model: string|null,
     *         status: string|null,
     *         instance_id: string|null,
     *         load_time_seconds: float|null
     *     }|null
     * }
     */
    private function agentControl(
        ExtensionSettingsRegistry $settings,
        string $serviceId,
        string $action,
        string $identifier,
        LmStudioLoadOptions $options = new LmStudioLoadOptions(),
    ): array {
        try {
            $client = $this->agentClient($settings);
            $host = $client->host();
        } catch (AgentException $exception) {
            return $this->failed($this->agentFailure($exception));
        }

        $capabilities = $host['capabilities'] ?? null;

        if (! is_array($capabilities) || ! in_array('models.control', $capabilities, true)) {
            return $this->failed(
                'The host agent does not support model load or unload requests yet. Update the agent to a build that advertises models.control, then retry.',
            );
        }

        try {
            $operation = $client->startModelControl($serviceId, $action, $identifier, $options);
        } catch (AgentException $exception) {
            if ($exception->errorCode === 'control_in_progress') {
                // Keep the 409 so the Panel can show the conflict instead of
                // reporting a generic completed request.
                throw $exception;
            }

            $message = match ($exception->errorCode) {
                'agent_forbidden' => 'The host agent service does not allow model load or unload requests. Add the load and unload actions to that service and restart the agent.',
                default => $this->agentFailure($exception),
            };

            return $this->failed($message);
        }

        return ['operation' => $operation->toArray(), 'result' => null];
    }

    /**
     * @return array{
     *     operation: null,
     *     result: array{
     *         message: string|null,
     *         model: string|null,
     *         status: string|null,
     *         instance_id: string|null,
     *         load_time_seconds: float|null
     *     }
     * }
     */
    private function failed(string $message): array
    {
        return ['operation' => null, 'result' => $this->controlResult($message, null, null, null, null)];
    }

    /**
     * @return array{
     *     message: string|null,
     *     model: string|null,
     *     status: string|null,
     *     instance_id: string|null,
     *     load_time_seconds: float|null
     * }
     */
    private function controlResult(
        ?string $message,
        ?string $model,
        ?string $status,
        ?string $instanceId,
        ?float $loadTime,
    ): array {
        return [
            'message' => $message,
            'model' => $model,
            'status' => $status,
            'instance_id' => $instanceId,
            'load_time_seconds' => $loadTime,
        ];
    }

    /**
     * @return array{
     *     message: string|null,
     *     models: list<array{id: string, type: string, state: string, quantization: string|null, size_bytes: int|null, max_context_length: int|null, context_length: int|null}>,
     *     load_timeout_ms: int|null
     * }
     */
    private function agentInventory(ExtensionSettingsRegistry $settings, string $serviceId): array
    {
        try {
            $client = $this->agentClient($settings);
            $host = $client->host();
        } catch (AgentException $exception) {
            return $this->result($this->agentFailure($exception), []);
        }

        $capabilities = $host['capabilities'] ?? null;

        if (! is_array($capabilities) || ! in_array('inventory.http', $capabilities, true)) {
            return $this->result(
                'The host agent does not support the LM Studio inventory yet. Update the agent to a build that advertises inventory.http, then retry.',
                [],
            );
        }

        try {
            $payload = $client->models($serviceId);
        } catch (AgentException $exception) {
            return $this->result($this->agentFailure($exception), []);
        }

        $entries = $payload['models'] ?? null;

        if (! is_array($entries)) {
            return $this->result('The host agent returned an invalid model list.', []);
        }

        $message = $payload['message'] ?? null;
        $loadTimeout = is_numeric($payload['load_timeout_ms'] ?? null)
            && (int) $payload['load_timeout_ms'] > 0
            ? (int) $payload['load_timeout_ms']
            : null;

        return $this->result(
            is_string($message) && $message !== '' ? $message : null,
            $this->entries($entries),
            $loadTimeout,
        );
    }

    private function agentClient(ExtensionSettingsRegistry $settings): AgentInventoryClient
    {
        if ($this->agent !== null) {
            return $this->agent;
        }

        $config = HostAgentConfig::fromSettings($settings);

        return new HostAgentClient(
            $config,
            new CurlAgentTransport($config->caFile, $config->curlPin()),
        );
    }

    private function agentFailure(AgentException $exception): string
    {
        return match ($exception->errorCode) {
            'agent_disabled' => 'The host agent is disabled. Enable it in the extension settings to manage LM Studio models.',
            'agent_configuration_invalid', 'invalid_response', 'upstream_error', 'upstream_timeout', 'control_in_progress', 'operation_in_progress', 'agent_outdated' => $exception->getMessage(),
            'transport_error' => 'The host agent could not be reached. Check its URL, certificate and network.',
            'transport_unavailable' => $exception->getMessage(),
            'agent_not_found', 'agent_forbidden' => 'The host agent has no service with the required actions. Check agent_lmstudio_service_id and the agent configuration.',
            'authentication_failed' => 'The host agent rejected the stored key.',
            default => 'The host agent could not complete the request.',
        };
    }

    /**
     * @param list<mixed> $entries
     * @return list<array{id: string, type: string, state: string, quantization: string|null, size_bytes: int|null, max_context_length: int|null, context_length: int|null}>
     */
    private function entries(array $entries): array
    {
        $models = [];

        foreach ($entries as $entry) {
            if (! is_array($entry)) {
                continue;
            }

            $id = $this->text($entry['id'] ?? null, 200);
            if ($id === null || isset($models[$id])) {
                continue;
            }

            $state = $this->text($entry['state'] ?? null, 40) ?? 'unknown';
            // The agent reports context_length; a direct /api/v0 read only has
            // the entry's loaded_context_length. Both are stale when unloaded.
            $context = $entry['context_length'] ?? $entry['loaded_context_length'] ?? null;

            $models[$id] = [
                'id' => $id,
                'type' => $this->text($entry['type'] ?? null, 40) ?? 'unknown',
                'state' => $state,
                'quantization' => $this->text($entry['quantization'] ?? null, 40),
                'size_bytes' => is_numeric($entry['size_bytes'] ?? null) && (int) $entry['size_bytes'] > 0
                    ? (int) $entry['size_bytes']
                    : null,
                'max_context_length' => $this->positiveInt($entry['max_context_length'] ?? null),
                'context_length' => strtolower($state) === 'loaded' ? $this->positiveInt($context) : null,
            ];

            if (count($models) >= self::MAX_MODELS) {
                break;
            }
        }

        return array_values($models);
    }

    private function positiveInt(mixed $value): ?int
    {
        return is_numeric($value) && (int) $value > 0 ? (int) $value : null;
    }

    private function text(mixed $value, int $limit): ?string
    {
        if (! is_string($value)) {
            return null;
        }

        $value = trim((string) preg_replace('/[\x00-\x1F\x7F]/', '', $value));

        return $value === '' ? null : mb_substr($value, 0, $limit);
    }

    private function formatBytes(int $bytes): string
    {
        $units = ['B', 'KiB', 'MiB', 'GiB', 'TiB'];
        $value = (float) $bytes;
        $unit = 0;

        while ($value >= 1024 && $unit < count($units) - 1) {
            $value /= 1024;
            $unit++;
        }

        return ($unit === 0 ? (string) (int) $value : number_format($value, 1)).' '.$units[$unit];
    }

    /**
     * @param list<array{id: string, type: string, state: string, quantization: string|null, size_bytes: int|null, max_context_length: int|null, context_length: int|null}> $models
     * @return array{
     *     message: string|null,
     *     models: list<array{id: string, type: string, state: string, quantization: string|null, size_bytes: int|null, max_context_length: int|null, context_length: int|null}>,
     *     load_timeout_ms: int|null
     * }
     */
    private function result(?string $message, array $models, ?int $loadTimeout = null): array
    {
        return [
            'message' => $message,
            'models' => $models,
            'load_timeout_ms' => $loadTimeout,
        ];
    }
}
