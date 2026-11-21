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

    public function __construct(
        private readonly LmStudioTransport $transport = new CurlLiteLlmTransport(),
        private readonly ?AgentInventoryClient $agent = null,
    ) {
    }

    /**
     * Read LM Studio's downloaded-model inventory, including whether each
     * model is currently loaded. Only identifiers, type, state, and
     * quantization are returned; paths and the rest of each entry stay on the
     * server.
     *
     * When agent_lmstudio_service_id is set the read goes through the signed
     * host agent, so LM Studio can stay bound to loopback. Otherwise the panel
     * reads lmstudio_base_url directly.
     *
     * @return array{
     *     message: string|null,
     *     models: list<array{id: string, type: string, state: string, quantization: string|null}>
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
     * Load one downloaded model into memory. When an agent service ID is
     * configured the load runs through the signed host agent, so LM Studio can
     * stay bound to loopback.
     *
     * @return array{
     *     message: string|null,
     *     model: string|null,
     *     status: string|null,
     *     instance_id: string|null,
     *     load_time_seconds: float|null
     * }
     */
    public function load(ExtensionSettingsRegistry $settings, string $model): array
    {
        return $this->control($settings, 'load', $model);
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
    public function unload(ExtensionSettingsRegistry $settings, string $instanceId): array
    {
        return $this->control($settings, 'unload', $instanceId);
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
    private function control(ExtensionSettingsRegistry $settings, string $action, string $identifier): array
    {
        $identifier = $this->text($identifier, 200);

        if ($identifier === null) {
            return $this->failed('The model or instance identifier is not valid.');
        }

        $config = $settings->get('nulaunchpad');
        $agentServiceId = $config->get('agent_lmstudio_service_id', '');

        if (is_string($agentServiceId) && $agentServiceId !== '') {
            return $this->agentControl($settings, $agentServiceId, $action, $identifier);
        }

        $base = HttpUrl::origin($config->get('lmstudio_base_url', ''));

        if ($base === null) {
            return $this->failed(
                'Set agent_lmstudio_service_id to manage models through the host agent, or set lmstudio_base_url to reach LM Studio directly. Use the LM Studio server origin, without a path.',
            );
        }

        $response = $action === 'load'
            ? $this->transport->loadModel($base, $identifier, (int) $config->get('agent_model_load_timeout_ms', 180000))
            : $this->transport->unloadModel($base, $identifier);

        if ($response->error !== null || $response->status === 0) {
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

        return $this->controlResult(
            null, $action === 'load' ? $identifier : ($instanceId ?? $identifier),
            $status,
            $instanceId ?? ($action === 'unload' ? $identifier : null),
            $loadTime,
        );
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
    private function agentControl(ExtensionSettingsRegistry $settings, string $serviceId, string $action, string $identifier): array
    {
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
            $payload = $action === 'load'
                ? $client->loadModel($serviceId, $identifier)
                : $client->unloadModel($serviceId, $identifier);
        } catch (AgentException $exception) {
            $message = $exception->errorCode === 'agent_forbidden'
                ? 'The host agent service does not allow model load or unload requests. Add the load and unload actions to that service and restart the agent.'
                : $this->agentFailure($exception);

            return $this->failed($message);
        }

        $status = $this->text($payload['status'] ?? null, 40)
            ?? ($action === 'load' ? 'loaded' : 'unloaded');
        $instanceId = $this->text($payload['instance_id'] ?? null, 200);
        $loadTime = is_numeric($payload['load_time_seconds'] ?? null)
            ? (float) $payload['load_time_seconds']
            : null;

        return $this->controlResult(
            null, $this->text($payload['model'] ?? null, 200) ?? ($action === 'load' ? $identifier : $instanceId),
            $status,
            $instanceId,
            $loadTime,
        );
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
    private function failed(string $message): array
    {
        return $this->controlResult($message, null, null, null, null);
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
     *     models: list<array{id: string, type: string, state: string, quantization: string|null}>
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

        return $this->result(
            is_string($message) && $message !== '' ? $message : null,
            $this->entries($entries),
        );
    }

    private function agentClient(ExtensionSettingsRegistry $settings): AgentInventoryClient
    {
        return $this->agent ?? new HostAgentClient(
            HostAgentConfig::fromSettings($settings),
            new CurlAgentTransport(),
        );
    }

    private function agentFailure(AgentException $exception): string
    {
        return match ($exception->errorCode) {
            'agent_disabled' => 'The host agent is disabled. Enable it in the extension settings to manage LM Studio models.',
            'agent_configuration_invalid', 'invalid_response', 'upstream_error', 'upstream_timeout' => $exception->getMessage(),
            'agent_not_found', 'agent_forbidden' => 'The host agent has no service with the required actions. Check agent_lmstudio_service_id and the agent configuration.',
            'authentication_failed' => 'The host agent rejected the stored key.',
            default => 'The host agent could not complete the request.',
        };
    }

    /**
     * @param list<mixed> $entries
     * @return list<array{id: string, type: string, state: string, quantization: string|null}>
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

            $models[$id] = [
                'id' => $id,
                'type' => $this->text($entry['type'] ?? null, 40) ?? 'unknown',
                'state' => $this->text($entry['state'] ?? null, 40) ?? 'unknown',
                'quantization' => $this->text($entry['quantization'] ?? null, 40),
            ];

            if (count($models) >= self::MAX_MODELS) {
                break;
            }
        }

        return array_values($models);
    }

    private function text(mixed $value, int $limit): ?string
    {
        if (! is_string($value)) {
            return null;
        }

        $value = trim((string) preg_replace('/[\x00-\x1F\x7F]/', '', $value));

        return $value === '' ? null : mb_substr($value, 0, $limit);
    }

    /**
     * @param list<array{id: string, type: string, state: string, quantization: string|null}> $models
     * @return array{
     *     message: string|null,
     *     models: list<array{id: string, type: string, state: string, quantization: string|null}>
     * }
     */
    private function result(?string $message, array $models): array
    {
        return [
            'message' => $message,
            'models' => $models,
        ];
    }
}
