<?php

namespace NuLaunchpad\Services\Access;

use NuLaunchpad\Models\LaunchpadService;

final class AccessKeyProviderRegistry
{
    public function __construct(
        private readonly CloudflareAccessKeyProvider $cloudflare = new CloudflareAccessKeyProvider(),
    ) {
    }

    public function for(LaunchpadService $service): ?AccessKeyProvider
    {
        if ($service->kind !== 'agent') {
            return null;
        }

        return match ($service->agent_service_id) {
            'comfyui' => $this->cloudflare,
            default => null,
        };
    }
}
