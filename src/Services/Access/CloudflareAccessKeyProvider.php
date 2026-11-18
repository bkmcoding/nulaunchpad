<?php

namespace NuLaunchpad\Services\Access;

use NuLaunchpad\Models\LaunchpadService;
use Pterodactyl\Services\Extensions\ExtensionSettingsRegistry;
use Throwable;

final class CloudflareAccessKeyProvider implements AccessKeyProvider
{
    public function __construct(
        private readonly CloudflareAccessClient $client = new CurlCloudflareAccessClient(),
    ) {
    }

    public function id(): string
    {
        return 'cloudflare_access';
    }

    public function status(ExtensionSettingsRegistry $settings): array
    {
        $config = $this->configuration($settings);

        if ($config['message'] !== null) {
            return $this->statusResult(false, $config['configured'], $config['message']);
        }

        $response = $this->client->request(
            'GET',
            $this->appPath($config),
            $config['token'],
        );

        if ($response->error !== null || $response->status === 0) {
            return $this->statusResult(true, false, 'Cloudflare Access could not be reached.');
        }

        if ($response->status === 200 && $this->succeeded($response->body)) {
            return $this->statusResult(true, true, null);
        }

        return $this->statusResult(true, false, $this->statusMessage($response));
    }

    public function create(
        LaunchpadService $service,
        ExtensionSettingsRegistry $settings,
        string $label,
        ?string $duration,
    ): array {
        $config = $this->configuration($settings);
        if ($config['message'] !== null) {
            throw new AccessKeyException('access_provider_not_configured', $config['message'], 422);
        }

        $name = $this->name($service, $label);
        $durationValue = $this->durationValue($duration);

        $tokenResponse = $this->client->request(
            'POST',
            '/accounts/'.$config['account'].'/access/service_tokens',
            $config['token'],
            ['name' => $name, 'duration' => $durationValue],
        );

        if ($tokenResponse->error !== null || $tokenResponse->status === 0) {
            throw new AccessKeyException(
                'access_provider_unreachable',
                'Cloudflare Access could not be reached.',
                502,
            );
        }

        if ($tokenResponse->status < 200 || $tokenResponse->status >= 300 || ! $this->succeeded($tokenResponse->body)) {
            throw $this->failure('create_failed', $tokenResponse);
        }

        $token = $this->decode($tokenResponse->body);
        $externalId = $token['id'] ?? null;
        $clientId = $token['client_id'] ?? null;
        $clientSecret = $token['client_secret'] ?? null;

        if (! is_string($externalId) || ! $this->isUuid($externalId)
            || ! is_string($clientId) || trim($clientId) === ''
            || ! is_string($clientSecret) || trim($clientSecret) === ''
            || preg_match('/[\r\n]/', $clientId.$clientSecret) === 1) {
            $this->deleteToken($config, is_string($externalId) ? $externalId : null);

            throw new AccessKeyException(
                'invalid_response',
                'Cloudflare did not return a usable service token.',
                502,
            );
        }

        $policyResponse = $this->client->request(
            'POST',
            $this->appPath($config).'/policies',
            $config['token'],
            [
                'name' => $name,
                'decision' => 'non_identity',
                'include' => [
                    ['service_token' => ['token_id' => $externalId]],
                ],
            ],
        );

        if ($policyResponse->error !== null || $policyResponse->status === 0) {
            $this->deleteToken($config, $externalId);

            throw new AccessKeyException(
                'access_provider_unreachable',
                'Cloudflare Access could not be reached while creating the access policy.',
                502,
            );
        }

        if ($policyResponse->status < 200 || $policyResponse->status >= 300 || ! $this->succeeded($policyResponse->body)) {
            $this->deleteToken($config, $externalId);

            throw $this->failure('policy_failed', $policyResponse);
        }

        $policy = $this->decode($policyResponse->body);
        $policyId = $policy['id'] ?? null;

        if (! is_string($policyId) || ! $this->isUuid($policyId)) {
            $this->deleteToken($config, $externalId);

            throw new AccessKeyException(
                'invalid_response',
                'Cloudflare did not return a usable access policy.',
                502,
            );
        }

        return [
            'external_id' => $externalId,
            'policy_id' => $policyId,
            'account_id' => $config['account'],
            'app_id' => $config['app'],
            'client_id' => $clientId,
            'client_secret' => $clientSecret,
            'expires_at' => $this->expiresAt($token, $durationValue),
        ];
    }

    public function revoke(
        ExtensionSettingsRegistry $settings,
        string $externalId,
        ?string $policyId,
        string $accountId,
        string $appId,
    ): array {
        if (! $this->isUuid($externalId)) {
            throw new AccessKeyException(
                'invalid_key_reference',
                'The access key reference is invalid.',
                422,
            );
        }

        $account = strtolower(trim($accountId));
        $app = strtolower(trim($appId));

        if (preg_match('/^[0-9a-f]{32}$/', $account) !== 1 || ! $this->isUuid($app)) {
            throw new AccessKeyException(
                'invalid_key_reference',
                'The access key does not record the Cloudflare account and application it was created in.',
                422,
            );
        }

        $token = $this->apiToken($settings);
        if ($token === null) {
            throw new AccessKeyException(
                'access_provider_not_configured',
                'Set cloudflare_api_token in NuLaunchpad Settings (Admin → Extensions → NuLaunchpad → Settings) before revoking access keys.',
                422,
            );
        }

        $target = [
            'token' => $token,
            'account' => $account,
            'app' => $app,
        ];

        $response = $this->client->request(
            'DELETE',
            '/accounts/'.$account.'/access/service_tokens/'.$externalId,
            $token,
        );

        if ($response->error !== null || $response->status === 0) {
            throw new AccessKeyException(
                'access_provider_unreachable',
                'Cloudflare Access could not be reached.',
                502,
            );
        }

        if ($response->status === 404) {
            throw new AccessKeyException(
                'access_key_not_found',
                'Cloudflare did not find this service token in the account recorded for the key, '
                    .'so NuLaunchpad did not mark it revoked. Check the service token in Cloudflare Access.',
                409,
            );
        }

        if ($response->status < 200 || $response->status >= 300 || ! $this->succeeded($response->body)) {
            throw $this->failure('revoke_failed', $response);
        }

        $this->deletePolicy($target, $policyId);

        return ['revoked' => true, 'already_revoked' => false];
    }

    /**
     * @return array{id: string, configured: bool, ready: bool, message: string|null}
     */
    private function statusResult(bool $configured, bool $ready, ?string $message): array
    {
        return [
            'id' => $this->id(),
            'configured' => $configured,
            'ready' => $ready,
            'message' => $message,
        ];
    }

    /**
     * @return array{token: string|null, account: string|null, app: string|null, configured: bool, message: string|null}
     */
    private function configuration(ExtensionSettingsRegistry $settings): array
    {
        $values = $settings->get('nulaunchpad');
        $token = $this->apiToken($settings);
        $account = $values->get('cloudflare_account_id', '');
        $app = $values->get('cloudflare_access_app_id', '');

        $missing = [];

        if ($token === null) {
            $missing[] = 'cloudflare_api_token';
        }

        if (! is_string($account) || preg_match('/^[0-9a-f]{32}$/i', trim($account)) !== 1) {
            $missing[] = 'cloudflare_account_id';
        }

        if (! is_string($app) || ! $this->isUuid(trim($app))) {
            $missing[] = 'cloudflare_access_app_id';
        }

        if ($missing !== []) {
            return [
                'token' => null,
                'account' => null,
                'app' => null,
                'configured' => false,
                'message' => 'Set '.implode(', ', $missing).' in NuLaunchpad Settings (Admin → Extensions → NuLaunchpad → Settings).',
            ];
        }

        return [
            'token' => $token,
            'account' => strtolower(trim($account)),
            'app' => strtolower(trim($app)),
            'configured' => true,
            'message' => null,
        ];
    }

    private function apiToken(ExtensionSettingsRegistry $settings): ?string
    {
        $config = $settings->get('nulaunchpad');
        $token = $config->get('cloudflare_api_token', '');

        if (! is_string($token)
            || trim($token) === ''
            || strlen($token) > 4096
            || preg_match('/[\r\n]/', $token) === 1) {
            return null;
        }

        return trim($token);
    }

    /**
     * @param array{account: string, app: string} $config
     */
    private function appPath(array $config): string
    {
        return '/accounts/'.$config['account'].'/access/apps/'.$config['app'];
    }

    /**
     * @param array{account: string, app: string} $config
     */
    private function deletePolicy(array $config, ?string $policyId): void
    {
        if (! is_string($policyId) || ! $this->isUuid($policyId)) {
            return;
        }

        try {
            $this->client->request(
                'DELETE',
                $this->appPath($config).'/policies/'.$policyId,
                $config['token'],
            );
        } catch (Throwable) {
            // Best-effort cleanup; the token deletion is the revocation.
        }
    }

    /**
     * @param array{account: string} $config
     */
    private function deleteToken(array $config, ?string $tokenId): void
    {
        if (! is_string($tokenId) || ! $this->isUuid($tokenId)) {
            return;
        }

        try {
            $this->client->request(
                'DELETE',
                '/accounts/'.$config['account'].'/access/service_tokens/'.$tokenId,
                $config['token'],
            );
        } catch (Throwable) {
            // Best-effort cleanup; the error response already tells the administrator.
        }
    }

    private function durationValue(?string $duration): string
    {
        return match ($duration) {
            '1d' => '24h',
            '7d' => '168h',
            '30d' => '720h',
            '90d' => '2160h',
            '365d' => '8760h',
            default => 'forever',
        };
    }

    /**
     * @param array<string, mixed> $token
     */
    private function expiresAt(array $token, string $duration): ?string
    {
        $value = $token['expires_at'] ?? null;

        if (is_string($value) && trim($value) !== '') {
            $timestamp = strtotime($value);
            if ($timestamp !== false) {
                return gmdate('Y-m-d H:i:s', $timestamp);
            }
        }

        if ($duration === 'forever') {
            return null;
        }

        if (preg_match('/^([1-9][0-9]*)h$/', $duration, $matches) === 1) {
            return gmdate('Y-m-d H:i:s', time() + ((int) $matches[1]) * 3600);
        }

        return null;
    }

    private function name(LaunchpadService $service, string $label): string
    {
        $slug = strtolower((string) preg_replace('/[^A-Za-z0-9]+/', '-', $label));
        $slug = trim($slug, '-');
        $slug = substr($slug === '' ? 'key' : $slug, 0, 40);
        $slug = rtrim($slug, '-');

        return 'nulaunchpad-'.$service->id.'-'.($slug === '' ? 'key' : $slug).'-'.bin2hex(random_bytes(8));
    }

    /**
     * @return array<string, mixed>
     */
    private function decode(string $body): array
    {
        $decoded = json_decode($body, true);
        $result = is_array($decoded) ? ($decoded['result'] ?? null) : null;

        if (! is_array($result)) {
            throw new AccessKeyException(
                'invalid_response',
                'Cloudflare returned an invalid Access response.',
                502,
            );
        }

        return $result;
    }

    private function succeeded(string $body): bool
    {
        $decoded = json_decode($body, true);

        return is_array($decoded) && ($decoded['success'] ?? false) === true;
    }

    private function statusMessage(CloudflareAccessResponse $response): string
    {
        if ($response->status === 401 || $response->status === 403) {
            return 'Cloudflare rejected the API token or it lacks Access: Apps and Policies permission.';
        }

        if ($response->status === 404) {
            return 'The Cloudflare Access application was not found for the configured account.';
        }

        if ($response->status === 429) {
            return 'Cloudflare is rate limiting access-key requests. Try again later.';
        }

        if ($response->status >= 500) {
            return 'Cloudflare returned a server error.';
        }

        return 'Cloudflare returned HTTP '.$response->status.'.';
    }

    private function failure(string $prefix, CloudflareAccessResponse $response): AccessKeyException
    {
        if ($response->status === 401 || $response->status === 403) {
            return new AccessKeyException(
                'access_provider_forbidden',
                'Cloudflare rejected the API token or it lacks Access: Apps and Policies Edit and Access: Service Tokens Edit.',
                422,
            );
        }

        if ($response->status === 404 || $response->status === 405) {
            return new AccessKeyException(
                'access_provider_unavailable',
                'The Cloudflare Access application or API route was not found.',
                422,
            );
        }

        if ($response->status === 429) {
            return new AccessKeyException(
                'access_provider_rate_limited',
                'Cloudflare is rate limiting access-key requests. Try again later.',
                422,
            );
        }

        if ($response->status >= 500) {
            return new AccessKeyException(
                'access_provider_error',
                'Cloudflare returned a server error while managing access keys.',
                502,
            );
        }

        return new AccessKeyException(
            $prefix,
            'Cloudflare rejected the access-key request.',
            422,
        );
    }

    private function isUuid(string $value): bool
    {
        return preg_match(
            '/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i',
            $value,
        ) === 1;
    }
}
