<?php

namespace NuLaunchpad\Services\LiteLlm;

interface LiteLlmTransport
{
    public function getModels(string $baseUrl, string $apiKey): LiteLlmResponse;

    /**
     * @param array<string, mixed>|null $payload
     */
    public function request(
        string $method,
        string $baseUrl,
        string $path,
        string $apiKey,
        ?array $payload = null,
    ): LiteLlmResponse;
}
