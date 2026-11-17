<?php

namespace NuLaunchpad\Services\Agent;

use NuLaunchpad\Models\AgentAction;

final class AgentOperationLookup
{
    /**
     * @param iterable<object> $services
     * @return array<int, AgentAction>
     */
    public function latestForServices(iterable $services, mixed $user): array
    {
        $userId = is_object($user) && isset($user->id) ? (int) $user->id : null;
        if ($userId === null) {
            return [];
        }

        $catalogIds = [];
        foreach ($services as $service) {
            if (($service->kind ?? null) === 'agent' && isset($service->id)) {
                $catalogIds[] = (int) $service->id;
            }
        }

        if ($catalogIds === []) {
            return [];
        }

        $rows = AgentAction::query()
            ->whereIn('catalog_service_id', $catalogIds)
            ->where('user_id', $userId)
            ->orderByDesc('id')
            ->get();
        $latest = [];

        foreach ($rows as $row) {
            $catalogId = (int) $row->catalog_service_id;
            if (! isset($latest[$catalogId])) {
                $latest[$catalogId] = $row;
            }
        }

        return $latest;
    }
}
