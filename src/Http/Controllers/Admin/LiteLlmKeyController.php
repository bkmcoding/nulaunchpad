<?php

namespace NuLaunchpad\Http\Controllers\Admin;

use DateTimeInterface;
use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\ValidationException;
use NuLaunchpad\Models\LaunchpadService;
use NuLaunchpad\Models\LiteLlmAccessKey;
use NuLaunchpad\Services\ApiKeyVault;
use NuLaunchpad\Services\LiteLlm\LiteLlmGatewayService;
use NuLaunchpad\Services\LiteLlm\LiteLlmKeyException;
use NuLaunchpad\Services\LiteLlm\LiteLlmKeyService;
use Pterodactyl\Services\Extensions\ExtensionSettingsRegistry;
use Throwable;

class LiteLlmKeyController
{
    public function __construct(
        private readonly LiteLlmKeyService $keys,
        private readonly LiteLlmGatewayService $gateway,
    ) {
    }

    public function index(
        Request $request,
        LaunchpadService $service,
        ExtensionSettingsRegistry $settings,
    ): JsonResponse {
        if ($response = $this->authorize($request, $service)) {
            return $response;
        }

        $keys = LiteLlmAccessKey::query()
            ->where('service_id', $service->id)
            ->where('key_alias', 'like', $this->keys->aliasPrefix($service->id).'%')
            ->orderByDesc('created_at')
            ->get()
            ->map(fn (LiteLlmAccessKey $key): array => $this->present($key))
            ->values()
            ->all();

        return new JsonResponse([
            'keys' => $keys,
            'management' => $this->keys->status($settings),
        ], 200, $this->headers());
    }

    public function store(
        Request $request,
        LaunchpadService $service,
        ExtensionSettingsRegistry $settings,
    ): JsonResponse {
        if ($response = $this->authorize($request, $service)) {
            return $response;
        }

        try {
            $data = $request->validate([
                'label' => ['required', 'string', 'max:64', 'regex:/^[^\x00-\x1F\x7F]+$/'],
                'models' => ['required', 'array', 'min:1', 'max:50'],
                'models.*' => ['required', 'string', 'distinct', 'max:120'],
                'duration' => ['nullable', 'string', 'max:16', 'regex:/^(?:[1-9][0-9]{0,4})(?:s|m|h|d)$/'],
                'max_budget' => ['nullable', 'numeric', 'min:0', 'max:1000000'],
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

        $models = array_values(array_unique(array_map(
            static fn (mixed $model): string => (string) $model,
            $data['models'],
        )));
        $duration = isset($data['duration']) && $data['duration'] !== ''
            ? (string) $data['duration']
            : null;
        $maxBudget = isset($data['max_budget']) && $data['max_budget'] !== ''
            ? (float) $data['max_budget']
            : null;

        try {
            $details = $this->gateway->inspect($service, $settings, new ApiKeyVault(), true);
            $available = array_values(array_filter(
                $details['models'] ?? [],
                static fn (mixed $model): bool => is_string($model),
            ));
        } catch (Throwable) {
            return $this->error(
                'model_list_unavailable',
                'The LiteLLM model list could not be read. Check the stored diagnostic key and gateway, then retry.',
                422,
            );
        }

        if ($available === []) {
            return $this->error(
                'model_list_unavailable',
                'The LiteLLM model list is unavailable. Check the stored diagnostic key and gateway, then retry.',
                422,
            );
        }

        if (array_diff($models, $available) !== []) {
            return $this->error(
                'unsupported_models',
                'Choose only model aliases advertised by the LiteLLM gateway.',
                422,
            );
        }

        try {
            $created = $this->keys->create(
                $service,
                $settings,
                $label,
                $models,
                $duration,
                $maxBudget,
            );
        } catch (LiteLlmKeyException $exception) {
            return $this->error($exception->errorCode, $exception->getMessage(), $exception->status);
        }

        try {
            $key = LiteLlmAccessKey::query()->create([
                'service_id' => $service->id,
                'key_alias' => $created['alias'],
                'label' => $label,
                'models' => $models,
                'max_budget' => $maxBudget,
                'duration' => $duration,
                'expires_at' => $created['expires_at'],
                'created_by' => $request->user()?->id,
                'last_synced_at' => now(),
            ]);
        } catch (Throwable) {
            $this->revokeAfterIndexFailure($created['alias'], $settings);

            return $this->error(
                'key_index_failed',
                'LiteLLM created the key, but NuLaunchpad could not record it. Revoke alias '
                    .$created['alias']
                    .' before retrying.',
                500,
            );
        }

        return new JsonResponse([
            'key' => $created['key'],
            'access_key' => $this->present($key),
        ], 201, $this->headers());
    }

    public function destroy(
        Request $request,
        LaunchpadService $service,
        ExtensionSettingsRegistry $settings,
        string $alias,
    ): JsonResponse {
        if ($response = $this->authorize($request, $service)) {
            return $response;
        }

        if (! $this->keys->isManagedAlias($alias, $service->id)) {
            return $this->error(
                'invalid_alias',
                'The access-key alias is not a valid NuLaunchpad alias for this service.',
                422,
            );
        }

        $key = LiteLlmAccessKey::query()
            ->where('service_id', $service->id)
            ->where('key_alias', 'like', $this->keys->aliasPrefix($service->id).'%')
            ->where('key_alias', $alias)
            ->first();

        if (! $key instanceof LiteLlmAccessKey) {
            return $this->error('key_not_found', 'This access key is not managed by NuLaunchpad.', 404);
        }

        if ($key->revoked_at !== null) {
            return new JsonResponse([
                'access_key' => $this->present($key),
                'already_revoked' => true,
            ], 200, $this->headers());
        }

        try {
            $result = $this->keys->revoke($alias, $settings);
        } catch (LiteLlmKeyException $exception) {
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

    private function authorize(Request $request, LaunchpadService $service): ?JsonResponse
    {
        if (! $request->user()?->root_admin) {
            return $this->error(
                'forbidden',
                'Only a root administrator can manage LiteLLM access keys.',
                403,
            );
        }

        if ($service->kind !== 'agent' || $service->agent_service_id !== 'litellm') {
            return $this->error(
                'not_litellm',
                'This service is not mapped to the LiteLLM host agent service.',
                404,
            );
        }

        return null;
    }

    /**
     * @return array<string, mixed>
     */
    private function present(LiteLlmAccessKey $key): array
    {
        return [
            'id' => $key->id,
            'alias' => $key->key_alias,
            'label' => $key->label,
            'models' => is_array($key->models) ? array_values($key->models) : [],
            'max_budget' => $key->max_budget === null ? null : (float) $key->max_budget,
            'duration' => $key->duration,
            'expires_at' => $this->timestamp($key->expires_at),
            'created_at' => $this->timestamp($key->created_at),
            'created_by' => $key->created_by,
            'revoked_at' => $this->timestamp($key->revoked_at),
            'status' => $key->revoked_at === null ? 'active' : 'revoked',
        ];
    }

    private function timestamp(mixed $value): ?string
    {
        return $value instanceof DateTimeInterface
            ? $value->format(DATE_ATOM)
            : (is_string($value) && $value !== '' ? $value : null);
    }

    private function revokeAfterIndexFailure(
        string $alias,
        ExtensionSettingsRegistry $settings,
    ): void {
        try {
            $this->keys->revoke($alias, $settings);
        } catch (Throwable) {
            // The response tells the administrator which alias to revoke manually.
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
