<?php

namespace NuLaunchpad\Http\Controllers\Admin;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;
use NuLaunchpad\Models\LaunchpadService;
use NuLaunchpad\Services\Access\AccessKeyGuard;
use NuLaunchpad\Services\ApiKeyVault;
use NuLaunchpad\Services\LiteLlm\LiteLlmManagedKeyGuard;

class LaunchpadServiceController
{
    public function __construct(
        private readonly ApiKeyVault $apiKeyVault,
        private readonly LiteLlmManagedKeyGuard $managedKeys = new LiteLlmManagedKeyGuard(),
        private readonly AccessKeyGuard $accessKeys = new AccessKeyGuard(),
    ) {
    }

    public function index(): JsonResponse
    {
        return new JsonResponse([
            'services' => LaunchpadService::query()
                ->orderBy('sort_order')
                ->orderBy('label')
                ->get()
                ->map(fn (LaunchpadService $service) => $this->present($service))
                ->values(),
        ]);
    }

    public function store(Request $request): JsonResponse
    {
        $service = LaunchpadService::query()->create($this->normalise($request->validate($this->rules())));

        return new JsonResponse(['service' => $this->present($service)], 201);
    }

    public function update(Request $request, LaunchpadService $service): JsonResponse
    {
        $data = $this->normalise($request->validate($this->rules($service)));
        $mappingChanged = $this->managedKeys->mappingChanged(
            ['kind' => $service->kind, 'agent_service_id' => $service->agent_service_id],
            ['kind' => $data['kind'], 'agent_service_id' => $data['agent_service_id'] ?? null],
        );

        if ($mappingChanged && $this->managedKeys->hasActiveForService($service->id)) {
            return new JsonResponse([
                'error' => [
                    'code' => 'active_litellm_keys',
                    'message' => 'Revoke this service\'s managed LiteLLM access keys before changing its kind or agent mapping.',
                ],
            ], 409, ['Cache-Control' => 'no-store, private']);
        }

        if ($mappingChanged && $this->accessKeys->hasActiveForService($service->id)) {
            return new JsonResponse([
                'error' => [
                    'code' => 'active_access_keys',
                    'message' => 'Revoke this service\'s access keys, including expired keys, before changing its kind or agent mapping.',
                ],
            ], 409, ['Cache-Control' => 'no-store, private']);
        }

        $service->update($data);

        return new JsonResponse(['service' => $this->present($service->refresh())]);
    }

    public function destroy(LaunchpadService $service): JsonResponse
    {
        if ($this->managedKeys->hasActiveForService($service->id)) {
            return new JsonResponse([
                'error' => [
                    'code' => 'active_litellm_keys',
                    'message' => 'Revoke this service\'s managed LiteLLM access keys before removing it.',
                ],
            ], 409, ['Cache-Control' => 'no-store, private']);
        }

        if ($this->accessKeys->hasActiveForService($service->id)) {
            return new JsonResponse([
                'error' => [
                    'code' => 'active_access_keys',
                    'message' => 'Revoke this service\'s access keys, including expired keys, before removing it.',
                ],
            ], 409, ['Cache-Control' => 'no-store, private']);
        }

        $service->delete();

        return new JsonResponse(null, 204);
    }

    /**
     * @return array<string, array<int, string>>
     */
    private function rules(?LaunchpadService $service = null): array
    {
        return [
            'label' => ['required', 'string', 'max:100'],
            'kind' => ['required', 'string', 'in:link,pterodactyl,agent'],
            'url' => ['nullable', 'string', 'required_if:kind,link', 'url', 'regex:/^https?:\/\//i', 'max:2048'],
            'api_auth_mode' => ['nullable', 'string', 'in:none,cloudflare_access_caddy_basic'],
            'api_key' => ['nullable', 'string', 'max:4096'],
            'clear_api_key' => ['nullable', 'boolean'],
            'api_base_url' => [
                'nullable',
                'string',
                'url',
                'regex:/^https?:\/\//i',
                'max:2048',
                function (string $attribute, mixed $value, \Closure $fail): void {
                    if (! is_string($value) || trim($value) === '') {
                        return;
                    }

                    $parts = parse_url(trim($value));
                    if (! is_array($parts)
                        || ! isset($parts['host'])
                        || ! in_array(strtolower((string) ($parts['scheme'] ?? '')), ['http', 'https'], true)
                        || isset($parts['user'])
                        || isset($parts['pass'])
                        || isset($parts['query'])
                        || isset($parts['fragment'])) {
                        $fail('The application API base URL must be an HTTP(S) URL without credentials, a query string, or a fragment.');
                    }
                },
            ],
            'server_uuid' => ['nullable', 'string', 'required_if:kind,pterodactyl', 'uuid', 'exists:servers,uuid'],
            'agent_service_id' => [
                'nullable',
                'string',
                'required_if:kind,agent',
                'regex:/^[a-z0-9][a-z0-9-]{0,63}$/',
                Rule::unique('ext_nulaunchpad_services', 'agent_service_id')->ignore($service?->id),
            ],
            'icon' => ['nullable', 'string', 'max:64'],
            'group_label' => ['nullable', 'string', 'max:100'],
            'sort_order' => ['nullable', 'integer', 'min:0', 'max:10000'],
            'is_visible' => ['nullable', 'boolean'],
            'health_url' => ['nullable', 'string', 'url', 'regex:/^https?:\/\//i', 'max:2048'],
            'health_expected_status' => ['nullable', 'integer', 'min:100', 'max:599'],
            'allow_private' => ['nullable', 'boolean'],
        ];
    }

    /**
     * @param array<string, mixed> $data
     * @return array<string, mixed>
     */
    private function normalise(array $data): array
    {
        $apiKey = $data['api_key'] ?? null;
        $clearApiKey = (bool) ($data['clear_api_key'] ?? false);
        unset($data['api_key'], $data['clear_api_key']);

        $data['sort_order'] = (int) ($data['sort_order'] ?? 0);
        $data['is_visible'] = (bool) ($data['is_visible'] ?? true);
        $data['allow_private'] = (bool) ($data['allow_private'] ?? false);
        $data['api_auth_mode'] = $data['api_auth_mode'] ?? 'none';

        foreach (['url', 'api_base_url', 'server_uuid', 'agent_service_id', 'icon', 'group_label', 'health_url', 'health_expected_status'] as $key) {
            if (($data[$key] ?? null) === '') {
                $data[$key] = null;
            }
        }

        if ($data['kind'] === 'link') {
            $data['server_uuid'] = null;
            $data['agent_service_id'] = null;
        } elseif ($data['kind'] === 'agent') {
            $data['url'] = null;
            $data['server_uuid'] = null;
            $data['health_url'] = null;
            $data['health_expected_status'] = null;
            $data['allow_private'] = false;
        } else {
            $data['url'] = null;
            $data['api_base_url'] = null;
            $data['api_auth_mode'] = 'none';
            $data['agent_service_id'] = null;
            $data['health_url'] = null;
            $data['health_expected_status'] = null;
            $data['allow_private'] = false;
        }

        if ($data['kind'] === 'pterodactyl') {
            $data['api_key_ciphertext'] = null;
        } elseif (is_string($apiKey) && $apiKey !== '') {
            $data['api_key_ciphertext'] = $this->apiKeyVault->encrypt($apiKey);
        } elseif ($clearApiKey) {
            $data['api_key_ciphertext'] = null;
        }

        return $data;
    }

    /**
     * @return array<string, mixed>
     */
    private function present(LaunchpadService $service): array
    {
        return [
            'id' => $service->id,
            'label' => $service->label,
            'kind' => $service->kind,
            'url' => $service->url,
            'api_base_url' => $service->api_base_url,
            'api_auth_mode' => $service->api_auth_mode ?: 'none',
            'server_uuid' => $service->server_uuid,
            'agent_service_id' => $service->agent_service_id,
            'icon' => $service->icon,
            'group_label' => $service->group_label,
            'sort_order' => $service->sort_order,
            'is_visible' => (bool) $service->is_visible,
            'health_enabled' => $service->health_url !== null,
            'health_url' => $service->health_url,
            'health_expected_status' => $service->health_expected_status,
            'allow_private' => (bool) $service->allow_private,
            'api_key_set' => $service->api_key_ciphertext !== null && $service->api_key_ciphertext !== '',
            'api_key_masked' => $this->apiKeyVault->mask($service->api_key_ciphertext),
            'blocking_keys' => [
                'litellm' => $this->managedKeys->activeCountForService($service->id),
                'access' => $this->accessKeys->activeCountForService($service->id),
            ],
        ];
    }
}
