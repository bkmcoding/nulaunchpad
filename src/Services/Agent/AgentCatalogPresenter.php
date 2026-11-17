<?php

namespace NuLaunchpad\Services\Agent;

use NuLaunchpad\Models\AgentAction;
use NuLaunchpad\Models\LaunchpadService;

final class AgentCatalogPresenter
{
    private const ACTIONS = ['health', 'start', 'stop'];
    private const STATES = ['running', 'starting', 'stopping', 'stopped', 'unknown', 'error'];

    public function __construct(
        private readonly AgentControlService $control = new AgentControlService(),
    ) {
    }

    /**
     * @param array<string, mixed>|null $agent
     * @return array{
     *     agent_state: string|null,
     *     agent_actions: list<string>,
     *     agent_health_enabled: bool,
     *     can_control: bool,
     *     control_unavailable_reason: string|null,
     *     agent_operation: array<string, mixed>|null
     * }
     */
    public function present(
        LaunchpadService $service,
        ?array $agent,
        ?AgentAction $operation,
        bool $controlEnabled,
        bool $rootAdmin,
        bool $agentAvailable = true,
    ): array {
        if ($service->kind !== 'agent') {
            return [
                'agent_state' => null,
                'agent_actions' => [],
                'agent_health_enabled' => false,
                'can_control' => false,
                'control_unavailable_reason' => null,
                'agent_operation' => null,
            ];
        }

        $actions = is_array($agent['actions'] ?? null)
            ? array_values(array_intersect($agent['actions'], self::ACTIONS))
            : [];
        $state = is_string($agent['state'] ?? null) && in_array($agent['state'], self::STATES, true)
            ? $agent['state']
            : 'unknown';
        $mapped = is_string($service->agent_service_id) && $service->agent_service_id !== '';
        $launchd = ($agent['kind'] ?? null) === 'launchd';
        $visible = ! isset($service->is_visible) || (bool) $service->is_visible;
        $reason = $this->reason(
            $agent,
            $actions,
            $mapped,
            $launchd,
            $visible,
            $controlEnabled,
            $rootAdmin,
            $agentAvailable,
        );

        return [
            'agent_state' => $state,
            'agent_actions' => $actions,
            'agent_health_enabled' => in_array('health', $actions, true),
            'can_control' => $reason === null,
            'control_unavailable_reason' => $reason,
            'agent_operation' => $operation !== null ? $this->control->present($operation) : null,
        ];
    }

    /**
     * @param array<string, mixed>|null $agent
     * @param list<string> $actions
     */
    private function reason(
        ?array $agent,
        array $actions,
        bool $mapped,
        bool $launchd,
        bool $visible,
        bool $controlEnabled,
        bool $rootAdmin,
        bool $agentAvailable,
    ): ?string {
        if (! $rootAdmin) {
            return 'root_admin_required';
        }

        if (! $controlEnabled) {
            return 'control_disabled';
        }

        if (! $visible) {
            return 'service_hidden';
        }

        if (! $mapped) {
            return 'not_mapped';
        }

        if ($agent === null) {
            return $agentAvailable ? 'service_not_found' : 'agent_unavailable';
        }

        if (! $launchd) {
            return 'not_launchd';
        }

        if (array_intersect($actions, ['start', 'stop']) === []) {
            return 'actions_not_advertised';
        }

        return null;
    }
}
