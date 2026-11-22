<?php

namespace NuLaunchpad\Services\LiteLlm;

interface LiteLlmTransport
{
    public function getModels(string $baseUrl, string $apiKey): LiteLlmResponse;

    /**
     * Send one OpenAI-compatible chat completion. The key is null for the
     * unauthenticated direct LM Studio path.
     *
     * @param array<string, mixed> $payload
     */
    public function chatCompletion(
        string $baseUrl,
        ?string $apiKey,
        array $payload,
        int $timeoutMs = 20000,
    ): LiteLlmResponse;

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
