<?php

namespace NuLaunchpad\Services\Access;

use NuLaunchpad\Models\AccessKey;

/**
 * Unrevoked keys remain guarded after their credential expires: the Cloudflare token
 * and policy still exist, and the local row is the only record used to revoke them.
 */
final class AccessKeyGuard
{
    public function hasActiveForService(int $serviceId): bool
    {
        return AccessKey::query()
            ->where('service_id', $serviceId)
            ->whereNull('revoked_at')
            ->exists();
    }

    public function activeCountForService(int $serviceId): int
    {
        return AccessKey::query()
            ->where('service_id', $serviceId)
            ->whereNull('revoked_at')
            ->count();
    }

    public function hasAnyActive(): bool
    {
        return AccessKey::query()
            ->whereNull('revoked_at')
            ->exists();
    }
}
