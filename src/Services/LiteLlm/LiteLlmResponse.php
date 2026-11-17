<?php

namespace NuLaunchpad\Services\LiteLlm;

final class LiteLlmResponse
{
    public function __construct(
        public readonly int $status,
        public readonly string $body,
        public readonly int $latencyMs,
        public readonly ?string $error = null,
    ) {
    }
}