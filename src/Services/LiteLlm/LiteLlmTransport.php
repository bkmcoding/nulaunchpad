<?php

namespace NuLaunchpad\Services\LiteLlm;

interface LiteLlmTransport
{
    public function getModels(string $baseUrl, string $apiKey): LiteLlmResponse;
}