<?php

namespace NuLaunchpad\Http\Controllers\Admin;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\Rule;
use NuLaunchpad\Models\LaunchpadService;

class LaunchpadServiceController
{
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
        $service->update($this->normalise($request->validate($this->rules($service))));

        return new JsonResponse(['service' => $this->present($service->refresh())]);
    }

    public function destroy(LaunchpadService $service): JsonResponse
    {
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
        $data['sort_order'] = (int) ($data['sort_order'] ?? 0);
        $data['is_visible'] = (bool) ($data['is_visible'] ?? true);
        $data['allow_private'] = (bool) ($data['allow_private'] ?? false);

        foreach (['url', 'server_uuid', 'agent_service_id', 'icon', 'group_label', 'health_url', 'health_expected_status'] as $key) {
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
            $data['agent_service_id'] = null;
            $data['health_url'] = null;
            $data['health_expected_status'] = null;
            $data['allow_private'] = false;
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
            'server_uuid' => $service->server_uuid,
            'agent_service_id' => $service->agent_service_id,
            'icon' => $service->icon,
            'group_label' => $service->group_label,
            'sort_order' => $service->sort_order,
            'is_visible' => (bool) $service->is_visible,
            'health_url' => $service->health_url,
            'health_expected_status' => $service->health_expected_status,
            'allow_private' => (bool) $service->allow_private,
        ];
    }
}
