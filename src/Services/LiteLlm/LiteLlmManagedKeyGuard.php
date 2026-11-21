<?php

namespace NuLaunchpad\Services\LiteLlm;

use NuLaunchpad\Models\LiteLlmAccessKey;

final class LiteLlmManagedKeyGuard
{
    public function hasActiveForService(int $serviceId): bool
    {
        return LiteLlmAccessKey::query()
            ->where('service_id', $serviceId)
            ->whereNull('revoked_at')
            ->exists();
    }

    public function activeCountForService(int $serviceId): int
    {
        return LiteLlmAccessKey::query()
            ->where('service_id', $serviceId)
            ->whereNull('revoked_at')
            ->count();
    }

    public function hasAnyActive(): bool
    {
        return LiteLlmAccessKey::query()
            ->whereNull('revoked_at')
            ->exists();
    }

    /**
     * @param array{kind: string, agent_service_id: ?string} $current
     * @param array{kind: string, agent_service_id: ?string} $next
     */
    public function mappingChanged(array $current, array $next): bool
    {
        return $current['kind'] !== $next['kind']
            || $current['agent_service_id'] !== $next['agent_service_id'];
    }
}
