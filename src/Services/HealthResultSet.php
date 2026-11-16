<?php

namespace NuLaunchpad\Services;

final class HealthResultSet
{
    /**
     * Add explicit unknown results for health-enabled services that were not
     * admitted to the probe batch by the refresh limit.
     *
     * @param array<string, array<string, mixed>> $health
     * @param iterable<int|string> $omittedIds
     * @return array<string, array<string, mixed>>
     */
    public static function withOmitted(
        array $health,
        iterable $omittedIds,
        string $checkedAt,
        int $limit
    ): array {
        return self::withFallback(
            $health,
            $omittedIds,
            $checkedAt,
            sprintf(
                'This service was not checked because the %d-service health refresh limit was reached.',
                $limit
            )
        );
    }

    /**
     * Add explicit unknown results for services that have no result yet.
     *
     * @param array<string, array<string, mixed>> $health
     * @param iterable<int|string> $ids
     * @return array<string, array<string, mixed>>
     */
    public static function withFallback(
        array $health,
        iterable $ids,
        string $checkedAt,
        string $message
    ): array {
        $completed = $health;

        foreach ($ids as $id) {
            $key = (string) $id;

            if (isset($completed[$key])) {
                continue;
            }

            $completed[$key] = [
                'state' => 'unknown',
                'http_status' => null,
                'latency_ms' => null,
                'checked_at' => $checkedAt,
                'message' => $message,
            ];
        }

        ksort($completed);

        return $completed;
    }
}
