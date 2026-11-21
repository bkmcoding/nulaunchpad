<?php

namespace NuLaunchpad\Http\Controllers\Admin;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use NuLaunchpad\Services\Agent\AgentException;
use NuLaunchpad\Services\Agent\CurlAgentTransport;
use NuLaunchpad\Services\Agent\HostAgentClient;
use NuLaunchpad\Services\Agent\HostAgentConfig;
use Pterodactyl\Services\Extensions\ExtensionSettingsRegistry;

class AgentMetricsController
{
    public function __invoke(
        Request $request,
        ExtensionSettingsRegistry $settings,
    ): JsonResponse {
        $user = $request->user();

        if (! $user?->root_admin) {
            return $this->error('forbidden', 'Only a root administrator can view host metrics.', 403);
        }

        try {
            $config = HostAgentConfig::fromSettings($settings);
            $client = $this->client($config);
            $payload = $client->hostMetrics();
        } catch (AgentException $exception) {
            return $this->failure($exception);
        }

        $metrics = $payload['metrics'] ?? null;

        if (! is_array($metrics)) {
            return $this->error('invalid_response', 'The host agent returned invalid host metrics.', 502);
        }

        return new JsonResponse(
            ['metrics' => $metrics],
            200,
            ['Cache-Control' => 'no-store, private'],
        );
    }

    private function client(HostAgentConfig $config): HostAgentClient
    {
        return new HostAgentClient(
            $config,
            new CurlAgentTransport($config->caFile, $config->curlPin()),
        );
    }

    private function failure(AgentException $exception): JsonResponse
    {
        $status = match ($exception->errorCode) {
            'agent_disabled', 'unavailable' => 503,
            default => $exception->httpStatus >= 500 ? $exception->httpStatus : 502,
        };

        $message = match ($exception->errorCode) {
            'agent_disabled' => 'The host agent is disabled. Enable it in the extension settings to read host metrics.',
            'agent_configuration_invalid' => $exception->getMessage(),
            'agent_not_found' => 'The host agent does not support host metrics yet. Update the agent to a build that advertises metrics.host.',
            default => 'The host agent metrics could not be read.',
        };

        return $this->error($exception->errorCode, $message, $status);
    }

    private function error(string $code, string $message, int $status): JsonResponse
    {
        return new JsonResponse([
            'error' => [
                'code' => $code,
                'message' => $message,
            ],
        ], $status, ['Cache-Control' => 'no-store, private']);
    }
}
