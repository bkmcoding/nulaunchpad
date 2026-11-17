<?php

namespace NuLaunchpad\Http\Controllers;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Support\Facades\Cache;
use NuLaunchpad\Models\AgentAction;
use NuLaunchpad\Models\LaunchpadService;
use NuLaunchpad\Services\Agent\AgentCatalogPresenter;
use NuLaunchpad\Services\Agent\AgentHealthService;
use NuLaunchpad\Services\Agent\AgentOperationLookup;
use NuLaunchpad\Services\Agent\AgentSnapshotService;
use NuLaunchpad\Services\HealthBatch;
use NuLaunchpad\Services\HealthChecker;
use NuLaunchpad\Services\HealthResultSet;
use Pterodactyl\Models\Server;
use Pterodactyl\Services\Extensions\ExtensionSettingsRegistry;

class LaunchpadController
{
    private const HEALTH_CHECK_LIMIT = 50;
    private const HEALTH_CURSOR_KEY = 'nulaunchpad:health:cursor';
    private const HEALTH_SNAPSHOT_KEY = 'nulaunchpad:health:snapshot';
    private const HEALTH_REFRESH_LOCK_KEY = 'nulaunchpad:health:refresh-lock';
    private const HEALTH_REFRESH_LOCK_SECONDS = 30;
    private const HEALTH_SNAPSHOT_SECONDS = 300;
    private const HEALTH_REFRESH_IN_PROGRESS_MESSAGE = 'The health refresh is already in progress.';
    public function index(Request $request, ExtensionSettingsRegistry $settings): JsonResponse
    {
        $user = $request->user();
        $services = LaunchpadService::query()
            ->visible()
            ->orderBy('sort_order')
            ->orderBy('label')
            ->get();

        $serverUuids = $services
            ->where('kind', 'pterodactyl')
            ->pluck('server_uuid')
            ->filter()
            ->unique()
            ->values();

        $serverQuery = $user->root_admin
            ? Server::query()
            : $user->accessibleServers();

        $servers = $serverUuids->isEmpty()
            ? collect()
            : $serverQuery->whereIn('uuid', $serverUuids)->get()->keyBy('uuid');

        $visible = $services
            ->filter(fn (LaunchpadService $service) => $service->kind !== 'pterodactyl'
                || ($service->server_uuid && $servers->has($service->server_uuid)))
            ->values();

        $permissions = [];

        foreach ($visible as $service) {
            if ($service->kind !== 'pterodactyl' || !$service->server_uuid) {
                continue;
            }

            $server = $servers->get($service->server_uuid);

            if (!$server) {
                continue;
            }

            $permissions[$service->server_uuid] = [
                'start' => $user->can('control.start', $server),
                'stop' => $user->can('control.stop', $server),
            ];
        }

        $config = $settings->get('nulaunchpad');
        $agentSnapshot = (new AgentSnapshotService())->snapshot($settings);
        $agentServices = $agentSnapshot['services'];
        $agentAvailable = (bool) $agentSnapshot['available'];
        $controlEnabled = (bool) $config->get('agent_control_enabled', false);
        $latestActions = (new AgentOperationLookup())->latestForServices($visible, $user);
        $presenter = new AgentCatalogPresenter();

        return new JsonResponse([
            'services' => $visible->map(function (LaunchpadService $service) use ($agentServices, $agentAvailable, $controlEnabled, $latestActions, $presenter, $user): array {
                $agent = $service->kind === 'agent' && $service->agent_service_id !== null
                    ? ($agentServices[$service->agent_service_id] ?? null)
                    : null;
                $operation = $latestActions[$service->id] ?? null;
                $fields = $presenter->present(
                    $service,
                    is_array($agent) ? $agent : null,
                    $operation instanceof AgentAction ? $operation : null,
                    $controlEnabled,
                    (bool) $user->root_admin,
                    $agentAvailable,
                );

                return [
                    'id' => $service->id,
                    'label' => $service->label,
                    'kind' => $service->kind,
                    'url' => $service->kind === 'link' ? $service->url : null,
                    'api_base_url' => $service->api_base_url,
                    'api_auth_mode' => $service->api_auth_mode ?: 'none',
                    'server_uuid' => $service->kind === 'pterodactyl' ? $service->server_uuid : null,
                    'agent_service_id' => $service->kind === 'agent' ? $service->agent_service_id : null,
                    'icon' => $service->icon,
                    'group_label' => $service->group_label,
                    'sort_order' => $service->sort_order,
                    'health_enabled' => ($service->kind === 'link' && $service->health_url !== null)
                        || $fields['agent_health_enabled'],
                    'allow_private' => (bool) $service->allow_private,
                    'agent_state' => $fields['agent_state'],
                    'agent_actions' => $fields['agent_actions'],
                    'can_control' => $fields['can_control'],
                    'control_unavailable_reason' => $fields['control_unavailable_reason'],
                    'agent_operation' => $fields['agent_operation'],
                ];
            })->values(),
            'permissions' => $permissions,
            'config' => [
                'refresh_seconds' => max(10, (int) $config->get('refresh_seconds', 30)),
            ],
        ]);
    }

    public function health(HealthChecker $checker, ExtensionSettingsRegistry $settings): JsonResponse
    {
        $services = LaunchpadService::query()
            ->visible()
            ->where('kind', 'link')
            ->whereNotNull('health_url')
            ->orderBy('sort_order')
            ->orderBy('id')
            ->get();

        $agentServices = LaunchpadService::query()
            ->visible()
            ->where('kind', 'agent')
            ->orderBy('sort_order')
            ->orderBy('id')
            ->get();
        $agentHealth = $this->agentHealth($settings, $agentServices);

        $lock = Cache::lock(
            self::HEALTH_REFRESH_LOCK_KEY,
            self::HEALTH_REFRESH_LOCK_SECONDS
        );

        if (!$lock->get()) {
            $selection = $this->selection($services);

            return new JsonResponse($this->mergeAgentHealth(
                $this->staleHealth(
                    $checker,
                    $selection['checked'],
                    $selection['checkedIds'],
                    $selection['omittedIds']
                ),
                $agentHealth
            ));
        }

        try {
            $selection = $this->selection($services);
            $response = $checker->checkMany($selection['checked']);
            $snapshot = $response;

            $response['health'] = HealthResultSet::withOmitted(
                $response['health'],
                $selection['omittedIds'],
                $response['checked_at'],
                self::HEALTH_CHECK_LIMIT
            );

            Cache::put(
                self::HEALTH_SNAPSHOT_KEY,
                $snapshot,
                self::HEALTH_SNAPSHOT_SECONDS
            );

            Cache::forever(self::HEALTH_CURSOR_KEY, $selection['next']);

            return new JsonResponse($this->mergeAgentHealth($response, $agentHealth));
        } finally {
            $lock->release();
        }
    }

    /**
     * @param iterable<LaunchpadService> $services
     * @return array{health: array<string, array<string, mixed>>, checked_at: string}
     */
    private function agentHealth(ExtensionSettingsRegistry $settings, iterable $services): array
    {
        return (new AgentHealthService())->checkConfigured($settings, $services);
    }

    /**
     * @param array{health: array<string, array<string, mixed>>, checked_at: string} $response
     * @param array{health: array<string, array<string, mixed>>, checked_at: string} $agentHealth
     * @return array{health: array<string, array<string, mixed>>, checked_at: string}
     */
    private function mergeAgentHealth(array $response, array $agentHealth): array
    {
        return [
            'health' => array_replace($response['health'], $agentHealth['health']),
            'checked_at' => max($response['checked_at'], $agentHealth['checked_at']),
        ];
    }

    /**
     * @param iterable<LaunchpadService> $services
     * @return array{
     *     checked: list<LaunchpadService>,
     *     checkedIds: list<int>,
     *     omittedIds: list<int>,
     *     next: int
     * }
     */
    private function selection(iterable $services): array
    {
        $selection = HealthBatch::page(
            $services,
            (int) Cache::get(self::HEALTH_CURSOR_KEY, 0),
            self::HEALTH_CHECK_LIMIT
        );

        return [
            'checked' => $selection['checked'],
            'checkedIds' => array_map(
                static fn (LaunchpadService $service) => $service->id,
                $selection['checked']
            ),
            'omittedIds' => array_map(
                static fn (LaunchpadService $service) => $service->id,
                $selection['omitted']
            ),
            'next' => $selection['next'],
        ];
    }

    /**
     * @param list<LaunchpadService> $checked
     * @param list<int> $checkedIds
     * @param list<int> $omittedIds
     * @return array{health: array<string, array<string, mixed>>, checked_at: string}
     */
    private function staleHealth(
        HealthChecker $checker,
        array $checked,
        array $checkedIds,
        array $omittedIds
    ): array {
        $snapshot = Cache::get(self::HEALTH_SNAPSHOT_KEY);
        $checkedAt = now()->toAtomString();
        $source = [];

        if (
            is_array($snapshot)
            && isset($snapshot['health'])
            && is_array($snapshot['health'])
        ) {
            $source = $snapshot['health'];

            if (is_string($snapshot['checked_at'] ?? null)) {
                $checkedAt = $snapshot['checked_at'];
            }
        } else {
            $cached = $checker->cachedMany($checked);
            $source = $cached['health'];
            $checkedAt = $cached['checked_at'];
        }

        $selected = [];

        foreach ($checkedIds as $id) {
            $key = (string) $id;

            if (isset($source[$key])) {
                $selected[$key] = $source[$key];
            }
        }

        $health = HealthResultSet::withFallback(
            $selected,
            $checkedIds,
            $checkedAt,
            self::HEALTH_REFRESH_IN_PROGRESS_MESSAGE
        );
        $health = HealthResultSet::withOmitted(
            $health,
            $omittedIds,
            $checkedAt,
            self::HEALTH_CHECK_LIMIT
        );

        return [
            'health' => $health,
            'checked_at' => $checkedAt,
        ];
    }
}
