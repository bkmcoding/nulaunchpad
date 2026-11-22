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
    public function hostMetrics(): array;

    public function startModelControl(
        string $serviceId,
        string $action,
        string $identifier,
        ?int $contextLength = null,
        bool $flashAttention = false,
    ): AgentOperation;

    public function modelOperation(string $operationId): AgentOperation;
}
