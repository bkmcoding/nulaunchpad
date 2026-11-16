<?php

namespace NuLaunchpad\Services;

use Throwable;

final class HealthPool
{
    /**
     * Run a pool and preserve per-target outcomes. If the pool itself fails or
     * returns a partial batch, missing targets are retried individually only
     * while the fallback window remains open. Remaining targets receive a
     * deferred outcome so every target still has a result.
     *
     * @param list<int|string> $targetIds
     * @param callable(): array<int|string, mixed> $pool
     * @param callable(int|string, ?float): mixed $probe
     * @param float|null $deadline Absolute timestamp for the whole fallback
     * @param float|null $fallbackSeconds Maximum duration after the pool attempt
     * @param (callable(): float)|null $clock
     * @return array<int|string, mixed>
     */
    public static function collect(
        array $targetIds,
        callable $pool,
        callable $probe,
        ?float $deadline = null,
        ?float $fallbackSeconds = null,
        ?callable $clock = null
    ): array {
        try {
            $responses = $pool();
        } catch (Throwable) {
            $responses = [];
        }

        if (!is_array($responses)) {
            $responses = [];
        }

        $clock ??= static fn (): float => microtime(true);
        $fallbackDeadline = $deadline;

        if ($fallbackSeconds !== null) {
            $budgetDeadline = $clock() + max(0.0, $fallbackSeconds);
            $fallbackDeadline = $deadline === null
                ? $budgetDeadline
                : min($deadline, $budgetDeadline);
        }

        foreach ($targetIds as $id) {
            if (array_key_exists($id, $responses)) {
                continue;
            }

            if ($fallbackDeadline !== null && $clock() >= $fallbackDeadline) {
                $responses[$id] = new HealthProbeDeferred();
                continue;
            }

            try {
                $responses[$id] = $fallbackDeadline === null
                    ? $probe($id)
                    : $probe($id, $fallbackDeadline);
            } catch (Throwable $exception) {
                $responses[$id] = $exception;
            }
        }

        return $responses;
    }
}
