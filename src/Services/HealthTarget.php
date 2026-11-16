<?php

namespace NuLaunchpad\Services;

final class HealthTarget
{
    public function __construct(
        public readonly string $url,
        public readonly string $host,
        public readonly int $port,
        public readonly string $ip,
    ) {
    }
}
