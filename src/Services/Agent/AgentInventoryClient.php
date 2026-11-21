<?php

namespace NuLaunchpad\Services\Agent;

interface AgentInventoryClient
{
    /**
     * @return array<string, mixed>
     */
    public function host(): array;

    /**
     * @return array<string, mixed>
     */
    public function models(string $serviceId): array;
}
