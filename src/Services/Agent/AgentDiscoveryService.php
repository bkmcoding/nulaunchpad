<?php

namespace NuLaunchpad\Services\Agent;

final class AgentDiscoveryService
{
    // Retain the inventory capability so a models-only service is not dropped
    // from the catalog; the presenter surfaces only user-facing actions.
    private const ACTIONS = ['health', 'start', 'stop', 'models'];
    private const STATES = ['running', 'starting', 'stopping', 'stopped', 'unknown', 'error'];

    /**
     * @return array{host: array<string, mixed>, services: list<array<string, mixed>>}
     */
    public function discover(HostAgentClient $client): array
    {
        $host = $client->host();
        $this->assertHost($host);

        $response = $client->services();
        if (! isset($response['services']) || ! is_array($response['services'])) {
            throw new AgentException('invalid_response', 'The host agent returned an invalid service list.', 502);
        }

        $services = [];
        foreach ($response['services'] as $service) {
            if (! is_array($service)) {
                throw new AgentException('invalid_response', 'The host agent returned an invalid service entry.', 502);
            }

            $sanitized = $this->sanitizeService($service);
            if ($sanitized !== null) {
                $services[] = $sanitized;
            }
        }

        return [
            'host' => [
                'api_version' => (string) $host['api_version'],
                'signing_revision' => (int) $host['signing_revision'],
                'agent_version' => (string) ($host['agent_version'] ?? ''),
                'hostname' => (string) ($host['hostname'] ?? ''),
                'started_at' => (string) ($host['started_at'] ?? ''),
                'capabilities' => array_values(array_filter(
                    is_array($host['capabilities'] ?? null) ? $host['capabilities'] : [],
                    static fn (mixed $capability): bool => is_string($capability)
                        && (str_starts_with($capability, 'health.') || str_starts_with($capability, 'control.')),
                )),
            ],
            'services' => $services,
        ];
    }

    /**
     * @param array<string, mixed> $host
     */
    private function assertHost(array $host): void
    {
        if (! is_string($host['api_version'] ?? null) || version_compare($host['api_version'], '1.1', '<')) {
            throw new AgentException('unsupported_agent', 'The host agent API version is not supported.', 502);
        }

        if (($host['signing_revision'] ?? null) !== 2) {
            throw new AgentException('unsupported_agent', 'The host agent signing revision is not supported.', 502);
        }

        if (! is_array($host['capabilities'] ?? null)) {
            throw new AgentException('invalid_response', 'The host agent returned invalid capabilities.', 502);
        }

        $supported = array_filter(
            $host['capabilities'],
            static fn (mixed $capability): bool => is_string($capability)
                && (str_starts_with($capability, 'health.') || str_starts_with($capability, 'control.')),
        );
        if ($supported === []) {
            throw new AgentException('unsupported_agent', 'The host agent does not advertise supported health or control capabilities.', 502);
        }
    }

    /**
     * @param array<string, mixed> $service
     * @return array<string, mixed>|null
     */
    private function sanitizeService(array $service): ?array
    {
        $id = $service['id'] ?? null;
        $name = $service['name'] ?? null;
        $kind = $service['kind'] ?? null;
        $actions = $service['actions'] ?? null;
        $state = $service['state'] ?? 'unknown';

        if (! is_string($id) || ! preg_match('/^[a-z0-9][a-z0-9-]{0,63}$/', $id)) {
            throw new AgentException('invalid_response', 'The host agent returned an invalid service ID.', 502);
        }

        if (! is_string($name) || trim($name) === '' || strlen($name) > 100) {
            throw new AgentException('invalid_response', 'The host agent returned an invalid service name.', 502);
        }

        if (! in_array($kind, ['http', 'launchd'], true)) {
            throw new AgentException('invalid_response', 'The host agent returned an unsupported service kind.', 502);
        }

        if (! is_array($actions)) {
            throw new AgentException('invalid_response', 'The host agent returned invalid service actions.', 502);
        }

        $supportedActions = array_values(array_intersect($actions, self::ACTIONS));
        if ($supportedActions === []) {
            return null;
        }

        if ($kind === 'http' && array_intersect($supportedActions, ['start', 'stop']) !== []) {
            throw new AgentException('invalid_response', 'The host agent advertised control for an HTTP service.', 502);
        }

        if (! is_string($state) || ! in_array($state, self::STATES, true)) {
            $state = 'unknown';
        }

        return [
            'id' => $id,
            'name' => $name,
            'kind' => $kind,
            'actions' => $supportedActions,
            'state' => $state,
            'last_health' => $this->sanitizeHealth($service['last_health'] ?? null),
        ];
    }

    /**
     * @return array<string, mixed>|null
     */
    private function sanitizeHealth(mixed $health): ?array
    {
        if (! is_array($health)) {
            return null;
        }

        $state = $health['state'] ?? null;
        if (! is_string($state) || ! in_array($state, ['up', 'degraded', 'down', 'unknown'], true)) {
            return null;
        }

        $httpStatus = $health['http_status'] ?? null;
        $latency = $health['latency_ms'] ?? null;
        $checkedAt = $health['checked_at'] ?? null;
        $message = $health['message'] ?? null;

        if ($httpStatus !== null && (! is_int($httpStatus) || $httpStatus < 100 || $httpStatus > 599)) {
            return null;
        }

        if ($latency !== null && (! is_int($latency) || $latency < 0)) {
            return null;
        }

        if (! is_string($checkedAt)) {
            return null;
        }

        if ($message !== null && ! is_string($message)) {
            return null;
        }

        return [
            'state' => $state,
            'http_status' => $httpStatus,
            'latency_ms' => $latency,
            'checked_at' => $checkedAt,
            'message' => $this->sanitizeMessage($message),
        ];
    }

    private function sanitizeMessage(?string $message): ?string
    {
        if ($message === null) {
            return null;
        }

        $message = preg_replace('~https?://\S+~i', '[redacted]', $message) ?? $message;

        return substr(preg_replace('/[\x00-\x1F\x7F]/', '', $message) ?? $message, 0, 240);
    }
}
