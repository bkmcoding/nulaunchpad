<?php

namespace NuLaunchpad\Services;

use GuzzleHttp\Handler\CurlHandler;
use Illuminate\Http\Client\Pool;
use Illuminate\Http\Client\Response;
use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Facades\Http;
use NuLaunchpad\Models\LaunchpadService;
use Pterodactyl\Services\Extensions\ExtensionSettingsRegistry;
use RuntimeException;
use Throwable;

final class HealthChecker
{
    private const POOL_CONCURRENCY = 10;
    private const MAX_REFRESH_DEADLINE_SECONDS = 20.0;
    private const MAX_FALLBACK_SECONDS = 3.0;

    public function __construct(private readonly ExtensionSettingsRegistry $settings)
    {
    }

    /**
     * @param iterable<LaunchpadService> $services
     * @return array{health: array<string, array<string, mixed>>, checked_at: string}
     */
    public function checkMany(iterable $services, bool $fresh = false): array
    {
        $config = $this->settings->get('nulaunchpad');
        $timeoutMs = max(500, min(10000, (int) $config->get('health_timeout_ms', 3000)));
        $cacheSeconds = max(5, min(300, (int) $config->get('health_cache_seconds', 30)));
        $allowPrivate = (bool) $config->get('allow_private_targets', false);
        $policy = new HealthTargetPolicy($allowPrivate);
        $refreshStartedAt = microtime(true);
        $refreshSeconds = max(10, min(300, (int) $config->get('refresh_seconds', 30)));
        $refreshDeadline = $refreshStartedAt + max(
            5.0,
            min(self::MAX_REFRESH_DEADLINE_SECONDS, $refreshSeconds - 1.0)
        );

        $results = [];
        $targets = [];
        $startedAt = [];
        $serviceList = [];
        $expectedStatuses = [];
        $deferred = [];

        foreach ($services as $service) {
            $serviceList[] = $service;
            $expectedStatuses[$service->id] = $service->health_expected_status;

            if (!$service->health_url) {
                continue;
            }

            $key = $this->cacheKey($service, $allowPrivate);

            if (!$fresh) {
                $cached = Cache::get($key);

                if (is_array($cached)) {
                    $results[(string) $service->id] = $cached;
                    continue;
                }
            }

            try {
                $targets[$service->id] = $policy->resolve(
                    $service->health_url,
                    (bool) $service->allow_private
                );
                $startedAt[$service->id] = microtime(true);
            } catch (Throwable $exception) {
                $result = $this->result('unknown', null, null, $exception->getMessage());
                $results[(string) $service->id] = $result;
                $this->cache($key, $result, $cacheSeconds);
            }
        }

        if ($targets !== [] && !HealthTransport::supportsPinnedDns()) {
            foreach (array_keys($targets) as $id) {
                $results[(string) $id] = $this->result(
                    'unknown',
                    null,
                    null,
                    HealthTransport::PINNING_REQUIRED_MESSAGE
                );
            }

            // Do not cache this result: install the missing transport and the
            // next refresh should be allowed to probe normally.
            $targets = [];
        }

        if ($targets !== [] && microtime(true) >= $refreshDeadline) {
            foreach (array_keys($targets) as $id) {
                $deferred[(string) $id] = true;
                $results[(string) $id] = $this->result(
                    'unknown',
                    null,
                    null,
                    HealthProbeDeferred::MESSAGE
                );
            }

            $targets = [];
        }

        if ($targets !== []) {
            $rounds = max(1, (int) ceil(count($targets) / self::POOL_CONCURRENCY));
            $fallbackBudgetMs = min((int) (self::MAX_FALLBACK_SECONDS * 1000), $timeoutMs);
            $remainingMs = max(0, (int) floor(($refreshDeadline - microtime(true)) * 1000));
            $poolBudgetMs = max(100, $remainingMs - $fallbackBudgetMs);
            $poolTimeoutMs = max(100, min($timeoutMs, intdiv($poolBudgetMs, $rounds)));
            $fallbackSeconds = min($fallbackBudgetMs, $poolTimeoutMs) / 1000;

            $responses = HealthPool::collect(
                array_keys($targets),
                fn (): array => Http::pool(function (Pool $pool) use ($targets, $poolTimeoutMs) {
                    foreach ($targets as $id => $target) {
                        $pool->as((string) $id)
                            ->timeout($poolTimeoutMs / 1000)
                            ->connectTimeout(min(2, $poolTimeoutMs / 1000))
                            ->withoutRedirecting()
                            ->withOptions($this->requestOptions($target))
                            ->get($target->url);
                    }
                }, self::POOL_CONCURRENCY),
                fn (int|string $id, ?float $deadline = null): mixed => $this->probe($targets[$id], $timeoutMs, $deadline),
                $refreshDeadline,
                $fallbackSeconds
            );

            foreach ($targets as $id => $target) {
                $response = $responses[(string) $id] ?? null;
                $latency = isset($startedAt[$id])
                    ? (int) round((microtime(true) - $startedAt[$id]) * 1000)
                    : null;

                if ($response instanceof Response) {
                    $status = $response->status();
                    $state = HealthStatus::classify($status, $expectedStatuses[$id] ?? null);
                    $result = $this->result($state, $status, $latency, null);
                } elseif ($response instanceof HealthProbeDeferred) {
                    $deferred[(string) $id] = true;
                    $result = $this->result('unknown', null, null, $response->getMessage());
                } elseif ($response instanceof Throwable) {
                    $failure = HealthFailure::classify($response);
                    $result = $this->result($failure['state'], null, $latency, $failure['message']);
                } else {
                    $result = $this->result('unknown', null, $latency, 'The health request did not complete.');
                }

                $results[(string) $id] = $result;
            }
        }

        // Cache results against each service's stable cache key after the parallel requests finish.
        foreach ($serviceList as $service) {
            if (
                !isset($targets[$service->id])
                || !isset($results[(string) $service->id])
                || isset($deferred[(string) $service->id])
            ) {
                continue;
            }

            $this->cache($this->cacheKey($service, $allowPrivate), $results[(string) $service->id], $cacheSeconds);
        }

        ksort($results);

        return [
            'health' => $results,
            'checked_at' => now()->toAtomString(),
        ];
    }

    /**
     * Read the cached results for a batch without probing anything.
     *
     * @param iterable<LaunchpadService> $services
     * @return array{health: array<string, array<string, mixed>>, checked_at: string}
     */
    public function cachedMany(iterable $services): array
    {
        $config = $this->settings->get('nulaunchpad');
        $allowPrivate = (bool) $config->get('allow_private_targets', false);
        $results = [];

        foreach ($services as $service) {
            if (!$service->health_url) {
                continue;
            }

            $cached = Cache::get($this->cacheKey($service, $allowPrivate));

            if (is_array($cached)) {
                $results[(string) $service->id] = $cached;
            }
        }

        ksort($results);

        return [
            'health' => $results,
            'checked_at' => now()->toAtomString(),
        ];
    }

    /**
     * @return array<string, mixed>
     */
    private function requestOptions(HealthTarget $target): array
    {
        if (!HealthTransport::supportsPinnedDns()) {
            throw new RuntimeException(HealthTransport::PINNING_REQUIRED_MESSAGE);
        }

        $address = str_contains($target->ip, ':') ? '[' . $target->ip . ']' : $target->ip;

        return [
            // Laravel's pool uses Guzzle's default handler, which can fall back
            // to StreamHandler. Forcing non-streaming keeps the pooled request
            // on cURL so CURLOPT_RESOLVE is honored.
            'stream' => false,
            'curl' => [
                CURLOPT_RESOLVE => ["{$target->host}:{$target->port}:{$address}"],
            ],
        ];
    }

    private function probe(HealthTarget $target, int $timeoutMs, ?float $deadline = null): Response
    {
        if ($deadline !== null) {
            $remainingMs = (int) floor(($deadline - microtime(true)) * 1000);
            $timeoutMs = max(1, min($timeoutMs, $remainingMs));
        }

        return Http::timeout($timeoutMs / 1000)
            ->setHandler(new CurlHandler())
            ->connectTimeout(min(2, $timeoutMs / 1000))
            ->withoutRedirecting()
            ->withOptions($this->requestOptions($target))
            ->get($target->url);
    }

    private function cacheKey(LaunchpadService $service, bool $allowPrivate): string
    {
        return sprintf(
            'nulaunchpad:health:%d:%s:%d',
            $service->id,
            $service->updated_at?->getTimestamp() ?? '0',
            $allowPrivate ? 1 : 0
        );
    }

    /**
     * @param array<string, mixed> $result
     */
    private function cache(string $key, array $result, int $seconds): void
    {
        Cache::put($key, $result, now()->addSeconds($seconds));
    }

    /**
     * @return array<string, mixed>
     */
    private function result(string $state, ?int $status, ?int $latency, ?string $message): array
    {
        return [
            'state' => $state,
            'http_status' => $status,
            'latency_ms' => $latency,
            'checked_at' => now()->toAtomString(),
            'message' => $message,
        ];
    }
}
