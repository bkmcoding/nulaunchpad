<?php

namespace NuLaunchpad\Http\Controllers\Admin;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use NuLaunchpad\Models\AgentAction;
use NuLaunchpad\Models\LaunchpadService;
use NuLaunchpad\Services\Agent\AgentCatalogPresenter;
use NuLaunchpad\Services\Agent\AgentOperationLookup;
use NuLaunchpad\Services\Agent\AgentSnapshotService;
use Pterodactyl\Services\Extensions\ExtensionSettingsRegistry;

class AgentRuntimeController
{
    public function __invoke(
        Request $request,
        ExtensionSettingsRegistry $settings,
        AgentSnapshotService $snapshots,
        AgentCatalogPresenter $presenter,
    ): JsonResponse {
        $user = $request->user();
        if (! $user?->root_admin) {
            return new JsonResponse([
                'error' => [
                    'code' => 'forbidden',
                    'message' => 'Only a root administrator can view host agent runtime state.',
                ],
            ], 403, ['Cache-Control' => 'no-store, private']);
        }

        $config = $settings->get('nulaunchpad');
        $agentEnabled = (bool) $config->get('agent_enabled', false);
        $controlEnabled = (bool) $config->get('agent_control_enabled', false);
        $services = LaunchpadService::query()
            ->orderBy('sort_order')
            ->orderBy('label')
            ->get();
        $services = is_object($services) && method_exists($services, 'all')
            ? $services->all()
            : $services;
        $latestActions = (new AgentOperationLookup())->latestForServices($services, $user);

        $snapshot = $snapshots->snapshot($settings);
        $agentAvailable = (bool) ($snapshot['available'] ?? false);
        $agentServices = is_array($snapshot['services'] ?? null) ? $snapshot['services'] : [];
        $presented = [];

        foreach ($services as $service) {
            $agent = $service->kind === 'agent' && $service->agent_service_id !== null
                ? ($agentServices[$service->agent_service_id] ?? null)
                : null;
            $operation = $latestActions[$service->id] ?? null;
            $fields = $presenter->present(
                $service,
                is_array($agent) ? $agent : null,
                $operation instanceof AgentAction ? $operation : null,
                $controlEnabled,
                true,
                $agentAvailable,
            );

            $presented[] = [
                'id' => $service->id,
                'health_enabled' => $fields['agent_health_enabled'],
                'last_health' => is_array($agent) ? ($agent['last_health'] ?? null) : null,
                ...$fields,
            ];
        }

        $host = is_array($snapshot['host'] ?? null) ? $snapshot['host'] : [];

        return new JsonResponse([
            'host' => [
                'available' => $agentAvailable,
                'enabled' => $agentEnabled,
                'api_version' => $agentAvailable ? $this->text($host['api_version'] ?? null, 32) : null,
                'agent_version' => $agentAvailable ? $this->text($host['agent_version'] ?? null, 64) : null,
                'hostname' => $agentAvailable ? $this->text($host['hostname'] ?? null, 255) : null,
                'message' => $this->text($snapshot['message'] ?? null, 240),
                'checked_at' => $snapshot['checked_at'] ?? now()->toAtomString(),
            ],
            'services' => $presented,
        ], 200, ['Cache-Control' => 'no-store, private']);
    }

    private function text(mixed $value, int $limit): ?string
    {
        if (! is_string($value) || trim($value) === '') {
            return null;
        }

        $value = preg_replace('/[\x00-\x1F\x7F]/', '', $value) ?? $value;

        return substr($value, 0, $limit);
    }
}
