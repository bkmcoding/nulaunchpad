<?php

namespace NuLaunchpad\Services;

final class HealthStatus
{
    public static function classify(int $status, ?int $expectedStatus = null): string
    {
        if ($expectedStatus !== null && $status === $expectedStatus) {
            return 'up';
        }

        if ($status >= 500) {
            return 'down';
        }

        if ($expectedStatus === null && $status >= 200 && $status < 300) {
            return 'up';
        }

        return 'degraded';
    }
}
