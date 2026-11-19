<?php

namespace NuLaunchpad\Services\LiteLlm;

use NuLaunchpad\Models\LaunchpadService;
use Pterodactyl\Services\Extensions\ExtensionSettingsRegistry;

final class LiteLlmKeyService
{
    public const ALIAS_PREFIX = 'nulaunchpad-';

    private const MAX_MODEL_MAP = 200;

    public function __construct(
        private readonly LiteLlmTransport $transport = new CurlLiteLlmTransport(),
    ) {
    }

    /**
     * Check whether the configured management credential can reach LiteLLM's
     * key-management API. This deliberately never returns the credential.
     *
     * @return array{configured: bool, ready: bool, message: string|null}
     */
    public function status(ExtensionSettingsRegistry $settings): array
    {
        $config = $this->configuration($settings);

        if ($config['message'] !== null) {
            return [
                'configured' => $config['configured'],
                'ready' => false,
                'message' => $config['message'],
            ];
        }

        $response = $this->transport->request(
            'GET',
            $config['base'],
            '/key/list?size=1',
            $config['key'],
        );

        if ($response->error !== null || $response->status === 0) {
            return [
                'configured' => true,
                'ready' => false,
                'message' => 'The LiteLLM gateway could not be reached.',
            ];
        }

        if ($response->status === 200) {
            return ['configured' => true, 'ready' => true, 'message' => null];
        }

        return [
            'configured' => true,
            'ready' => false,
            'message' => $this->managementFailureMessage($response->status),
        ];
    }

    /**
     * Create a LiteLLM virtual key. The plaintext key is returned exactly once;
     * callers must not persist or log it.
     *
     * @param list<string> $models
     * @return array{alias: string, key: string, expires_at: string|null}
     */
    public function create(
        LaunchpadService $service,
        ExtensionSettingsRegistry $settings,
        string $label,
        array $models,
        ?string $duration,
        ?float $maxBudget,
    ): array {
        // Do not preflight /key/list here: a scoped management key may only
        // have the generate/delete routes. The generate response reports auth
        // and availability failures directly.
        $config = $this->configuration($settings);
        if ($config['message'] !== null) {
            throw new LiteLlmKeyException('key_management_unavailable', $config['message'], 422);
        }

        $alias = $this->alias($service, $label);
        $payload = [
            'key_alias' => $alias,
            // LiteLLM maps llm_api to its LLM API route preset. Never send a
            // management key_type for a client access key.
            'key_type' => 'llm_api',
            'models' => array_values($models),
            'metadata' => [
                'managed_by' => 'nulaunchpad',
                'service_id' => $service->id,
                'label' => $label,
            ],
        ];

        if ($duration !== null && $duration !== '') {
            $payload['duration'] = $duration;
        }
        if ($maxBudget !== null) {
            $payload['max_budget'] = $maxBudget;
        }

        $response = $this->transport->request(
            'POST',
            $config['base'],
            '/key/generate',
            $config['key'],
            $payload,
        );

        if ($response->error !== null || $response->status === 0) {
            throw new LiteLlmKeyException(
                'gateway_unreachable',
                'The LiteLLM gateway could not be reached.',
                502,
            );
        }

        if ($response->status === 400 && $this->duplicateAlias($response->body)) {
            throw new LiteLlmKeyException(
                'duplicate_alias',
                'LiteLLM already has a key with the generated alias. Retry to generate a new alias.',
                409,
            );
        }

        if ($response->status < 200 || $response->status >= 300) {
            throw $this->failure('create_failed', $response->status);
        }

        $decoded = $this->decode($response->body);
        $key = $decoded['key'] ?? null;

        if (! is_string($key) || $key === '' || preg_match('/[\r\n]/', $key)) {
            throw new LiteLlmKeyException(
                'invalid_response',
                'LiteLLM did not return a usable access key.',
                502,
            );
        }

        return [
            'alias' => $alias,
            'key' => $key,
            'expires_at' => $this->expiresAt($decoded['expires'] ?? null),
        ];
    }

    /**
     * Revoke a LiteLLM virtual key by alias.
     */
    public function revoke(string $alias, ExtensionSettingsRegistry $settings): array
    {
        $config = $this->configuration($settings);
        if ($config['message'] !== null) {
            throw new LiteLlmKeyException('key_management_unavailable', $config['message'], 422);
        }

        $response = $this->transport->request(
            'POST',
            $config['base'],
            '/key/delete',
            $config['key'],
            ['key_aliases' => [$alias]],
        );

        if ($response->error !== null || $response->status === 0) {
            throw new LiteLlmKeyException(
                'gateway_unreachable',
                'The LiteLLM gateway could not be reached.',
                502,
            );
        }

        if ($response->status === 404) {
            return ['revoked' => true, 'already_revoked' => true];
        }

        if ($response->status < 200 || $response->status >= 300) {
            throw $this->failure('revoke_failed', $response->status);
        }

        return ['revoked' => true, 'already_revoked' => false];
    }

    /**
     * Read LiteLLM's alias-to-upstream model map with the stored management
     * credential. Only alias and upstream identifiers are returned; API bases,
     * credentials, and the rest of each deployment entry stay on the server.
     *
     * @return array{
     *     state: 'ok'|'unconfigured'|'unavailable',
     *     message: string|null,
     *     models: list<array{alias: string, upstream: string|null}>
     * }
     */
    public function modelMap(ExtensionSettingsRegistry $settings): array
    {
        $config = $this->configuration($settings);

        if ($config['message'] !== null) {
            return $this->modelMapResult('unconfigured', $config['message'], []);
        }

        $response = $this->transport->request(
            'GET',
            $config['base'],
            '/model/info',
            $config['key'],
        );

        if ($response->error !== null || $response->status === 0) {
            return $this->modelMapResult(
                'unavailable',
                'The LiteLLM gateway could not be reached.',
                [],
            );
        }

        if ($response->status !== 200) {
            return $this->modelMapResult(
                'unavailable',
                $this->modelMapFailureMessage($response->status),
                [],
            );
        }

        $decoded = json_decode($response->body, true);
        $entries = is_array($decoded) ? ($decoded['data'] ?? null) : null;

        if (! is_array($entries)) {
            return $this->modelMapResult(
                'unavailable',
                'LiteLLM returned an invalid model map.',
                [],
            );
        }

        return $this->modelMapResult('ok', null, $this->modelMapEntries($entries));
    }

    public function aliasPrefix(int $serviceId): string
    {
        return self::ALIAS_PREFIX.$serviceId.'-';
    }

    public function isManagedAlias(string $alias, int $serviceId): bool
    {
        $prefix = $this->aliasPrefix($serviceId);
        $suffix = substr($alias, strlen($prefix));

        return str_starts_with($alias, $prefix)
            && strlen($alias) <= 128
            && $suffix !== ''
            && preg_match('/^[a-z0-9]+(?:-[a-z0-9]+)*$/', $suffix) === 1;
    }

    private function alias(LaunchpadService $service, string $label): string
    {
        $slug = strtolower((string) preg_replace('/[^A-Za-z0-9]+/', '-', $label));
        $slug = trim($slug, '-');
        $slug = substr($slug === '' ? 'key' : $slug, 0, 40);
        $slug = rtrim($slug, '-');
        $slug = $slug === '' ? 'key' : $slug;

        return $this->aliasPrefix($service->id).$slug.'-'.bin2hex(random_bytes(8));
    }

    private function configuration(ExtensionSettingsRegistry $settings): array
    {
        $config = $settings->get('nulaunchpad');
        $base = $this->normaliseBaseUrl($config->get('litellm_base_url', ''));
        $key = $config->get('litellm_management_key', '');

        if (! is_string($key) || trim($key) === '' || strlen($key) > 4096 || preg_match('/[\r\n]/', $key)) {
            return [
                'base' => null,
                'key' => null,
                'configured' => false,
                'message' => 'Set litellm_management_key in the NuLaunchpad extension settings. Create a Management key in the LiteLLM Admin UI under Virtual Keys.',
            ];
        }

        if ($base === null) {
            return [
                'base' => null,
                'key' => null,
                'configured' => false,
                'message' => 'Set the LiteLLM server URL in the extension settings.',
            ];
        }

        return [
            'base' => $base,
            'key' => $key,
            'configured' => true,
            'message' => null,
        ];
    }

    private function failure(string $prefix, int $status): LiteLlmKeyException
    {
        if ($status === 401 || $status === 403) {
            return new LiteLlmKeyException(
                'key_management_forbidden',
                'LiteLLM rejected the management key or it lacks key-management permission. Use a Management-type key owned by a proxy_admin user.',
                422,
            );
        }

        if ($status === 404 || $status === 405) {
            return new LiteLlmKeyException(
                'key_management_unavailable',
                'LiteLLM key management is unavailable. Use a database-backed LiteLLM Management key.',
                422,
            );
        }

        if ($status === 429) {
            return new LiteLlmKeyException(
                'key_management_rate_limited',
                'LiteLLM is rate limiting key-management requests. Try again later.',
                422,
            );
        }

        if ($status >= 500) {
            return new LiteLlmKeyException(
                'gateway_error',
                'LiteLLM returned a server error while managing access keys.',
                502,
            );
        }

        return new LiteLlmKeyException(
            $prefix,
            'LiteLLM rejected the key-management request.',
            422,
        );
    }

    private function duplicateAlias(string $body): bool
    {
        $decoded = json_decode($body, true);
        $error = is_array($decoded) ? ($decoded['error'] ?? null) : null;
        $message = is_array($error) ? ($error['message'] ?? null) : null;

        if (! is_string($message)) {
            return false;
        }

        $message = strtolower($message);

        return str_contains($message, 'already exists')
            && str_contains($message, 'alias');
    }

    private function modelMapFailureMessage(int $status): string
    {
        if ($status === 401 || $status === 403) {
            return 'LiteLLM rejected the management key for the model map. Use a Management-type key owned by a proxy_admin user.';
        }

        if ($status === 404 || $status === 405) {
            return 'LiteLLM does not expose the model-info route. Use a database-backed LiteLLM deployment.';
        }

        if ($status === 429) {
            return 'LiteLLM is rate limiting model-map requests. Try again later.';
        }

        if ($status >= 500) {
            return 'LiteLLM returned a server error while reading the model map.';
        }

        return 'LiteLLM returned HTTP '.$status.' for the model map.';
    }

    /**
     * @param list<mixed> $entries
     * @return list<array{alias: string, upstream: string|null}>
     */
    private function modelMapEntries(array $entries): array
    {
        $models = [];

        foreach ($entries as $entry) {
            if (! is_array($entry)) {
                continue;
            }

            $alias = $this->modelMapText($entry['model_name'] ?? null, 120);
            if ($alias === null) {
                continue;
            }

            $params = $entry['litellm_params'] ?? null;
            $upstream = is_array($params)
                ? $this->modelMapText($params['model'] ?? null, 200)
                : null;

            $dedupe = $alias."\0".($upstream ?? '');
            if (isset($models[$dedupe])) {
                continue;
            }

            $models[$dedupe] = ['alias' => $alias, 'upstream' => $upstream];

            if (count($models) >= self::MAX_MODEL_MAP) {
                break;
            }
        }

        return array_values($models);
    }

    private function modelMapText(mixed $value, int $limit): ?string
    {
        if (! is_string($value)) {
            return null;
        }

        $value = trim((string) preg_replace('/[\x00-\x1F\x7F]/', '', $value));

        return $value === '' ? null : substr($value, 0, $limit);
    }

    /**
     * @param list<array{alias: string, upstream: string|null}> $models
     * @return array{state: string, message: string|null, models: list<array{alias: string, upstream: string|null}>}
     */
    private function modelMapResult(string $state, ?string $message, array $models): array
    {
        return [
            'state' => $state,
            'message' => $message,
            'models' => $models,
        ];
    }

    private function managementFailureMessage(int $status): string
    {
        if ($status === 401 || $status === 403) {
            return 'LiteLLM rejected the management key or it lacks key-management permission. Use a Management-type key owned by a proxy_admin user.';
        }

        if ($status === 404 || $status === 405) {
            return 'LiteLLM key management is unavailable. Use a database-backed LiteLLM Management key.';
        }

        if ($status === 429) {
            return 'LiteLLM is rate limiting key-management requests. Try again later.';
        }

        if ($status >= 500) {
            return 'LiteLLM returned a server error while checking key management.';
        }

        return 'LiteLLM key management returned HTTP '.$status.'.';
    }

    /**
     * @return array<string, mixed>
     */
    private function decode(string $body): array
    {
        $decoded = json_decode($body, true);

        if (! is_array($decoded)) {
            throw new LiteLlmKeyException(
                'invalid_response',
                'LiteLLM returned an invalid key-management response.',
                502,
            );
        }

        return $decoded;
    }

    private function expiresAt(mixed $value): ?string
    {
        if (is_numeric($value)) {
            return gmdate('Y-m-d H:i:s', (int) $value);
        }

        if (! is_string($value) || trim($value) === '') {
            return null;
        }

        $timestamp = strtotime($value);

        return $timestamp === false ? null : gmdate('Y-m-d H:i:s', $timestamp);
    }

    private function normaliseBaseUrl(mixed $value): ?string
    {
        if (! is_string($value) || trim($value) === '') {
            return null;
        }

        $value = trim($value);
        $parts = parse_url($value);

        if (! is_array($parts)
            || ! in_array(strtolower((string) ($parts['scheme'] ?? '')), ['http', 'https'], true)
            || ! isset($parts['host'])
            || isset($parts['user'])
            || isset($parts['pass'])
            || isset($parts['query'])
            || isset($parts['fragment'])
            || ! in_array((string) ($parts['path'] ?? ''), ['', '/'], true)) {
            return null;
        }

        return rtrim($value, '/');
    }
}
