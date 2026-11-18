<?php

namespace NuLaunchpad\Services\Access;

interface CloudflareAccessClient
{
    /**
     * @param array<string, mixed>|null $payload
     */
    public function request(
        string $method,
        string $path,
        string $apiToken,
        ?array $payload = null,
    ): CloudflareAccessResponse;
}
