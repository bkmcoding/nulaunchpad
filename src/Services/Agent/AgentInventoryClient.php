<?php

namespace NuLaunchpad\Services\Agent;

use NuLaunchpad\Services\LiteLlm\LmStudioLoadOptions;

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
        LmStudioLoadOptions $options = new LmStudioLoadOptions(),
    ): AgentOperation;

    public function startModelSwap(
        string $serviceId,
        string $model,
        string $instanceId,
        LmStudioLoadOptions $options = new LmStudioLoadOptions(),
    ): AgentOperation;

    /**
     * @return array{estimate: array<string, mixed>, message: null}|array{estimate: null, message: string}
     */
    public function estimateModel(string $serviceId, string $model, ?int $contextLength): array;

    public function modelOperation(string $operationId): AgentOperation;
}
