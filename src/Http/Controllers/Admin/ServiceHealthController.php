<?php

namespace NuLaunchpad\Http\Controllers\Admin;

use Illuminate\Http\JsonResponse;
use NuLaunchpad\Models\LaunchpadService;
use NuLaunchpad\Services\Agent\AgentHealthService;
use NuLaunchpad\Services\HealthChecker;
use NuLaunchpad\Services\HealthResultSet;
use Pterodactyl\Services\Extensions\ExtensionSettingsRegistry;

class ServiceHealthController
{
    public function __invoke(
        LaunchpadService $service,
        HealthChecker $checker,
        ExtensionSettingsRegistry $settings
    ): JsonResponse {
        if ($service->kind === 'agent') {
            return new JsonResponse(
                (new AgentHealthService())->checkConfigured($settings, [$service])
            );
        }

        if ($service->kind !== 'link' || $service->health_url === null) {
            return new JsonResponse([
                'message' => 'Health monitoring is not enabled for this service.',
            ], 422);
        }

        $result = $checker->checkMany([$service], true);
        $key = (string) $service->id;
        $health = HealthResultSet::withFallback(
            $result['health'],
            [$service->id],
            $result['checked_at'],
            'This service was not checked.'
        );

        return new JsonResponse([
            'health' => [$key => $health[$key]],
            'checked_at' => $result['checked_at'],
        ]);
    }
}
