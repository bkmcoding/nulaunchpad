<?php

namespace NuLaunchpad\Services\LiteLlm;

interface LmStudioTransport
{
    /**
     * Read LM Studio's native model inventory. The LM Studio API is
     * unauthenticated by default, so no credential is sent.
     */
    public function getInventory(string $baseUrl): LiteLlmResponse;
}
