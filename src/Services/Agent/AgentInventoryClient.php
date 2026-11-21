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

    /**
     * @return array<string, mixed>
     */
    public function loadModel(string $serviceId, string $model): array;

    /**
     * @return array<string, mixed>
     */
    public function unloadModel(string $serviceId, string $instanceId): array;
}
