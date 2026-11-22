<?php

namespace NuLaunchpad\Services\LiteLlm;

interface LmStudioTransport
{
    /**
     * Read LM Studio's native model inventory. The LM Studio API is
     * unauthenticated by default, so no credential is sent.
     */
    public function getInventory(string $baseUrl): LiteLlmResponse;

    /**
     * Load one downloaded model into memory (LM Studio 0.4.0 or newer).
     * The timeout is the Panel's configured model load timeout; the optional
     * context length and flash-attention flag map to LM Studio's load fields.
     */
    public function loadModel(
        string $baseUrl,
        string $model,
        int $timeoutMs,
        ?int $contextLength = null,
        bool $flashAttention = false,
    ): LiteLlmResponse;

    /**
     * Remove one loaded model instance from memory.
     */
    public function unloadModel(string $baseUrl, string $instanceId): LiteLlmResponse;
}
