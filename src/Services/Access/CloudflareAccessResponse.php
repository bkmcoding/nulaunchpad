<?php

namespace NuLaunchpad\Services\Access;

final class CloudflareAccessResponse
{
    public function __construct(
        public readonly int $status,
        public readonly string $body,
        public readonly int $latencyMs = 0,
        public readonly ?string $error = null,
    ) {
    }
}
