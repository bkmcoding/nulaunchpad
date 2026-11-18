<?php

namespace NuLaunchpad\Http\Controllers\Admin;

use DateTimeInterface;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\ValidationException;
use NuLaunchpad\Models\AccessKey;
use NuLaunchpad\Models\LaunchpadService;
use NuLaunchpad\Services\Access\AccessKeyException;
use NuLaunchpad\Services\Access\AccessKeyProvider;
use NuLaunchpad\Services\Access\AccessKeyProviderRegistry;
use Pterodactyl\Services\Extensions\ExtensionSettingsRegistry;
use Throwable;

class AccessKeyController
{
    public function __construct(
        private readonly AccessKeyProviderRegistry $providers = new AccessKeyProviderRegistry(),
    ) {
    }

    public function index(
        Request $request,
        LaunchpadService $service,
        ExtensionSettingsRegistry $settings,
    ): JsonResponse {
        if ($response = $this->authorize($request)) {
            return $response;
        }

        $provider = $this->providers->for($service);
        if (! $provider instanceof AccessKeyProvider) {
            return $this->notSupported();
        }

        $keys = AccessKey::query()
            ->where('service_id', $service->id)
            ->where('provider', $provider->id())
            ->orderByDesc('created_at')
            ->get()
            ->map(fn (AccessKey $key): array => $this->present($key))
            ->values()
            ->all();

        return new JsonResponse([
            'keys' => $keys,
            'provider' => $provider->status($settings),
        ], 200, $this->headers());
    }

    public function store(
        Request $request,
        LaunchpadService $service,
        ExtensionSettingsRegistry $settings,
    ): JsonResponse {
        if ($response = $this->authorize($request)) {
            return $response;
        }

        $provider = $this->providers->for($service);
        if (! $provider instanceof AccessKeyProvider) {
            return $this->notSupported();
        }

        if (($service->api_auth_mode ?? null) !== 'cloudflare_access_caddy_basic') {
            return $this->error(
                'access_auth_mode_required',
                'Set this service\'s API authentication mode to Cloudflare Access + Caddy Basic before creating access keys.',
                422,
            );
        }

        try {
            $data = $request->validate([
                'label' => ['required', 'string', 'max:100', 'regex:/^[^\x00-\x1F\x7F]+$/'],
                'duration' => ['nullable', 'string', 'in:1d,7d,30d,90d,365d'],
            ]);
        } catch (ValidationException $exception) {
            return $this->error(
                'validation_failed',
                (string) $exception->validator->errors()->first(),
                422,
            );
        }

        $label = trim((string) $data['label']);
        if ($label === '') {
            return $this->error('invalid_label', 'Enter a name for the access key.', 422);
        }

        $duration = isset($data['duration']) && $data['duration'] !== ''
            ? (string) $data['duration']
            : null;

        try {
            $created = $provider->create($service, $settings, $label, $duration);
        } catch (AccessKeyException $exception) {
            return $this->error($exception->errorCode, $exception->getMessage(), $exception->status);
        }

        try {
            $key = AccessKey::query()->create([
                'service_id' => $service->id,
                'provider' => $provider->id(),
                'account_id' => $created['account_id'],
                'app_id' => $created['app_id'],
                'external_id' => $created['external_id'],
                'policy_id' => $created['policy_id'],
                'client_id' => $created['client_id'],
                'label' => $label,
                'expires_at' => $created['expires_at'],
                'created_by' => $request->user()?->id,
                'last_synced_at' => now(),
            ]);
        } catch (Throwable) {
            $this->revokeAfterIndexFailure($provider, $settings, $created);

            return $this->error(
                'key_index_failed',
                'Cloudflare created the access key, but NuLaunchpad could not record it. '
                    .'Revoke the service token in Cloudflare before retrying.',
                500,
            );
        }

        return new JsonResponse([
            'credentials' => [
                'client_id' => $created['client_id'],
                'client_secret' => $created['client_secret'],
            ],
            'access_key' => $this->present($key),
        ], 201, $this->headers());
    }

    public function destroy(
        Request $request,
        LaunchpadService $service,
        ExtensionSettingsRegistry $settings,
        string $accessKey,
    ): JsonResponse {
        if ($response = $this->authorize($request)) {
            return $response;
        }

        $provider = $this->providers->for($service);
        if (! $provider instanceof AccessKeyProvider) {
            return $this->notSupported();
        }

        $key = AccessKey::query()
            ->where('service_id', $service->id)
            ->where('provider', $provider->id())
            ->where('id', (int) $accessKey)
            ->first();

        if (! $key instanceof AccessKey) {
            return $this->error('key_not_found', 'This access key is not managed by NuLaunchpad.', 404);
        }

        if ($key->revoked_at !== null) {
            return new JsonResponse([
                'access_key' => $this->present($key),
                'already_revoked' => true,
            ], 200, $this->headers());
        }

        try {
            $result = $provider->revoke(
                $settings,
                (string) $key->external_id,
                is_string($key->policy_id) ? $key->policy_id : null,
                (string) $key->account_id,
                (string) $key->app_id,
            );
        } catch (AccessKeyException $exception) {
            return $this->error($exception->errorCode, $exception->getMessage(), $exception->status);
        }

        $key->forceFill([
            'revoked_at' => now(),
            'last_synced_at' => now(),
        ])->save();

        return new JsonResponse([
            'access_key' => $this->present($key),
            'already_revoked' => (bool) ($result['already_revoked'] ?? false),
        ], 200, $this->headers());
    }

    private function authorize(Request $request): ?JsonResponse
    {
        if (! $request->user()?->root_admin) {
            return $this->error(
                'forbidden',
                'Only a root administrator can manage access keys.',
                403,
            );
        }

        return null;
    }

    private function notSupported(): JsonResponse
    {
        return $this->error(
            'not_access_key_service',
            'This service does not support NuLaunchpad access-key provisioning.',
            404,
        );
    }

    /**
     * @return array<string, mixed>
     */
    private function present(AccessKey $key): array
    {
        return [
            'id' => $key->id,
            'provider' => $key->provider,
            'label' => $key->label,
            'client_id' => $key->client_id,
            'expires_at' => $this->timestamp($key->expires_at),
            'created_at' => $this->timestamp($key->created_at),
            'created_by' => $key->created_by,
            'revoked_at' => $this->timestamp($key->revoked_at),
            'status' => $this->status($key),
        ];
    }

    private function status(AccessKey $key): string
    {
        if ($key->revoked_at !== null) {
            return 'revoked';
        }

        $expiresAt = $key->expires_at;
        $timestamp = $expiresAt instanceof DateTimeInterface
            ? $expiresAt->getTimestamp()
            : (is_string($expiresAt) && trim($expiresAt) !== '' ? strtotime($expiresAt) : false);

        return $timestamp !== false && $timestamp <= time() ? 'expired' : 'active';
    }

    private function timestamp(mixed $value): ?string
    {
        return $value instanceof DateTimeInterface
            ? $value->format(DATE_ATOM)
            : (is_string($value) && $value !== '' ? $value : null);
    }

    /**
     * @param array{external_id: string, policy_id: string|null, account_id: string, app_id: string, client_id: string, client_secret: string, expires_at: string|null} $created
     */
    private function revokeAfterIndexFailure(
        AccessKeyProvider $provider,
        ExtensionSettingsRegistry $settings,
        array $created,
    ): void {
        try {
            $provider->revoke(
                $settings,
                $created['external_id'],
                $created['policy_id'],
                $created['account_id'],
                $created['app_id'],
            );
        } catch (Throwable) {
            // The response tells the administrator which token to revoke manually.
        }
    }

    private function error(string $code, string $message, int $status): JsonResponse
    {
        return new JsonResponse([
            'error' => [
                'code' => $code,
                'message' => $message,
            ],
        ], $status, $this->headers());
    }

    /**
     * @return array<string, string>
     */
    private function headers(): array
    {
        return ['Cache-Control' => 'no-store, private'];
    }
}
