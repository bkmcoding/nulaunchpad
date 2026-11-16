<?php

namespace NuLaunchpad\Http\Controllers\Admin;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use NuLaunchpad\Services\Agent\AgentDiscoveryService;
use NuLaunchpad\Services\Agent\AgentException;
use NuLaunchpad\Services\Agent\CurlAgentTransport;
use NuLaunchpad\Services\Agent\HostAgentClient;
use NuLaunchpad\Services\Agent\HostAgentConfig;
use Pterodactyl\Services\Extensions\ExtensionSettingsRegistry;

class AgentDiscoveryController
{
    public function __invoke(Request $request, ExtensionSettingsRegistry $settings): JsonResponse
    {
        if (! $request->user()?->root_admin) {
            abort(403);
        }

        try {
            $config = HostAgentConfig::fromSettings($settings);
            $client = new HostAgentClient($config, new CurlAgentTransport($config->caFile, $config->curlPin()));
            $discovery = (new AgentDiscoveryService())->discover($client);
        } catch (AgentException $exception) {
            return new JsonResponse([
                'error' => [
                    'code' => $exception->errorCode,
                    'message' => $exception->getMessage(),
                ],
            ], $exception->httpStatus ?? 502);
        }

        return new JsonResponse($discovery);
    }
}
