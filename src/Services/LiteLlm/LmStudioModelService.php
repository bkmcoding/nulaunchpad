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
     * @return array{
     *     message: string|null,
     *     models: list<array{id: string, type: string, state: string, quantization: string|null}>
     * }
     */
    private function agentInventory(ExtensionSettingsRegistry $settings, string $serviceId): array
    {
        try {
            $client = $this->agent ?? new HostAgentClient(
                HostAgentConfig::fromSettings($settings),
                new CurlAgentTransport(),
            );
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

    private function agentFailure(AgentException $exception): string
    {
        return match ($exception->errorCode) {
            'agent_disabled' => 'The host agent is disabled. Enable it in the extension settings to read the LM Studio inventory.',
            'agent_configuration_invalid', 'invalid_response' => $exception->getMessage(),
            'agent_not_found', 'agent_forbidden' => 'The host agent has no service with the models action. Check agent_lmstudio_service_id and the agent configuration.',
            'authentication_failed' => 'The host agent rejected the stored key.',
            default => 'The host agent could not read the LM Studio model list.',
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
