<?php

namespace NuLaunchpad\Services\Agent;

use Illuminate\Support\Facades\Cache;
use NuLaunchpad\Models\LaunchpadService;
use Pterodactyl\Services\Extensions\ExtensionSettingsRegistry;
use Throwable;

final class AgentHealthService
{
    private const AGENT_HEALTH_LIMIT = 25;
    private const AGENT_HEALTH_DEADLINE_SECONDS = 15;
    private const STATES = ['up', 'degraded', 'down', 'unknown'];

    /**
     * @param iterable<LaunchpadService> $services
     * @return array{health: array<string, array<string, mixed>>, checked_at: string}
     */
    public function checkMany(HostAgentClient $client, iterable $services, int $cacheSeconds): array
    {
        $health = [];
        $checkedAt = now()->toAtomString();
        $count = 0;
        $started = microtime(true);

        foreach ($services as $service) {
            if ($count >= self::AGENT_HEALTH_LIMIT
                || microtime(true) - $started >= self::AGENT_HEALTH_DEADLINE_SECONDS) {
                break;
            }
            $count++;

            if (! $service->agent_service_id) {
                $health[(string) $service->id] = $this->unknown(
                    $checkedAt,
                    'This service is not mapped to a host agent service.'
                );
                continue;
            }

            $cacheKey = 'nulaunchpad:agent-health:' . $service->id . ':' . $service->agent_service_id;
            $cached = Cache::get($cacheKey);
            if (is_array($cached) && isset($cached['checked_at'])) {
                $health[(string) $service->id] = $cached;
                continue;
            }

            try {
                $response = $client->health($service->agent_service_id);
                $result = $this->sanitizeResult($response['health'] ?? null);
                if ($result === null) {
                    $result = $this->unknown($checkedAt, 'The host agent returned an invalid health result.');
                }
            } catch (AgentException $exception) {
                $message = $exception->errorCode === 'rate_limited'
                    ? 'The host agent is busy; health will be retried later.'
                    : 'The host agent could not check this service.';
                $result = $this->unknown($checkedAt, $message);
            } catch (Throwable) {
                $result = $this->unknown($checkedAt, 'The host agent could not check this service.');
            }

            Cache::put($cacheKey, $result, max(5, $cacheSeconds));
            $health[(string) $service->id] = $result;
            $checkedAt = max($checkedAt, (string) ($result['checked_at'] ?? $checkedAt));
        }

        return [
            'health' => $health,
            'checked_at' => $checkedAt,
        ];
    }

    /**
     * Build the configured-agent health result for one or more services,
     * including the disabled/unavailable fallback used by both the Launchpad
     * and admin detail flows.
     *
     * @param iterable<LaunchpadService> $services
     * @return array{health: array<string, array<string, mixed>>, checked_at: string}
     */
    public function checkConfigured(ExtensionSettingsRegistry $settings, iterable $services): array
    {
        $checkedAt = now()->toAtomString();
        $serviceList = [];
        $health = [];

        foreach ($services as $service) {
            $serviceList[] = $service;
            $health[(string) $service->id] = $this->unknown(
                $checkedAt,
                'The host agent is disabled or unavailable.'
            );
        }

        if ($health === []) {
            return ['health' => [], 'checked_at' => $checkedAt];
        }

        try {
            $config = HostAgentConfig::fromSettings($settings);
            if (! $config->enabled) {
                return ['health' => $health, 'checked_at' => $checkedAt];
            }

            $client = new HostAgentClient(
                $config,
                new CurlAgentTransport($config->caFile, $config->curlPin())
            );
            $result = $this->checkMany(
                $client,
                $serviceList,
                max(5, (int) $settings->get('nulaunchpad')->get('health_cache_seconds', 30))
            );

            return [
                'health' => array_replace($health, $result['health']),
                'checked_at' => max($checkedAt, $result['checked_at']),
            ];
        } catch (Throwable) {
            return ['health' => $health, 'checked_at' => $checkedAt];
        }
    }

    /**
     * @return array<string, mixed>|null
     */
    private function sanitizeResult(mixed $health): ?array
    {
        if (! is_array($health)) {
            return null;
        }

        $state = $health['state'] ?? null;
        $httpStatus = $health['http_status'] ?? null;
        $latency = $health['latency_ms'] ?? null;
        $checkedAt = $health['checked_at'] ?? null;
        $message = $health['message'] ?? null;

        if (! is_string($state) || ! in_array($state, self::STATES, true)) {
            return null;
        }

        if ($httpStatus !== null && (! is_int($httpStatus) || $httpStatus < 100 || $httpStatus > 599)) {
            return null;
        }

        if ($latency !== null && (! is_int($latency) || $latency < 0)) {
            return null;
        }

        if (! is_string($checkedAt) || strtotime($checkedAt) === false) {
            return null;
        }

        if ($message !== null && ! is_string($message)) {
            return null;
        }

        $message = $message === null
            ? null
            : substr(preg_replace(
                '/[\x00-\x1F\x7F]/',
                '',
                preg_replace('~https?://\S+~i', '[redacted]', $message) ?? $message,
            ) ?? $message, 0, 240);

        return [
            'state' => $state,
            'http_status' => $httpStatus,
            'latency_ms' => $latency,
            'checked_at' => $checkedAt,
            'message' => $message,
        ];
    }

    /**
     * @return array<string, mixed>
     */
    private function unknown(string $checkedAt, string $message): array
    {
        return [
            'state' => 'unknown',
            'http_status' => null,
            'latency_ms' => null,
            'checked_at' => $checkedAt,
            'message' => $message,
        ];
    }
}
