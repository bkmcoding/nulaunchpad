<?php

namespace NuLaunchpad\Services\Agent;

use Illuminate\Support\Facades\Cache;
use Pterodactyl\Services\Extensions\ExtensionSettingsRegistry;
use Throwable;

class AgentSnapshotService
{
    private const CACHE_KEY = 'nulaunchpad:agent:snapshot';
    private const CACHE_SECONDS = 10;

    /**
     * @return array{
     *     available: bool,
     *     host: array<string, mixed>|null,
     *     services: array<string, array<string, mixed>>,
     *     message: string|null,
     *     checked_at: string
     * }
     */
    public function snapshot(ExtensionSettingsRegistry $settings): array
    {
        $checkedAt = now()->toAtomString();

        try {
            $config = HostAgentConfig::fromSettings($settings);
        } catch (Throwable $exception) {
            return $this->unavailable($this->safeMessage($exception), $checkedAt);
        }

        if (! $config->enabled) {
            return $this->unavailable('The host agent is disabled.', $checkedAt);
        }

        $cached = Cache::get(self::CACHE_KEY);
        if (is_array($cached)
            && is_bool($cached['available'] ?? null)
            && is_array($cached['services'] ?? null)
            && is_string($cached['checked_at'] ?? null)) {
            return $cached;
        }

        try {
            $client = new HostAgentClient(
                $config,
                new CurlAgentTransport($config->caFile, $config->curlPin())
            );
            $discovery = (new AgentDiscoveryService())->discover($client);
            $services = [];

            foreach ($discovery['services'] as $service) {
                $services[$service['id']] = $service;
            }

            $snapshot = [
                'available' => true,
                'host' => $discovery['host'],
                'services' => $services,
                'message' => null,
                'checked_at' => $checkedAt,
            ];

            Cache::put(self::CACHE_KEY, $snapshot, self::CACHE_SECONDS);

            return $snapshot;
        } catch (AgentException $exception) {
            return $this->unavailable($this->safeMessage($exception), $checkedAt);
        } catch (Throwable) {
            return $this->unavailable('The host agent could not be reached.', $checkedAt);
        }
    }

    public function forget(): void
    {
        Cache::forget(self::CACHE_KEY);
    }

    /**
     * @return array{
     *     available: false,
     *     host: null,
     *     services: array<string, array<string, mixed>>,
     *     message: string,
     *     checked_at: string
     * }
     */
    private function unavailable(string $message, string $checkedAt): array
    {
        return [
            'available' => false,
            'host' => null,
            'services' => [],
            'message' => $message,
            'checked_at' => $checkedAt,
        ];
    }

    private function safeMessage(Throwable $exception): string
    {
        $message = preg_replace('~https?://\S+~i', '[redacted]', $exception->getMessage()) ?? $exception->getMessage();
        $message = preg_replace('/[\x00-\x1F\x7F]/', '', $message) ?? $message;

        return substr($message, 0, 240);
    }
}
