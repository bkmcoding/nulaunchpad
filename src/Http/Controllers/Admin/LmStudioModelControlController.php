<?php

namespace NuLaunchpad\Http\Controllers\Admin;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use NuLaunchpad\Models\LaunchpadService;
use NuLaunchpad\Services\LiteLlm\LmStudioModelService;
use Pterodactyl\Services\Extensions\ExtensionSettingsRegistry;

class LmStudioModelControlController
{
    public function __construct(
        private readonly LmStudioModelService $models = new LmStudioModelService(),
    ) {
    }

    public function load(
        Request $request,
        LaunchpadService $service,
        ExtensionSettingsRegistry $settings,
    ): JsonResponse {
        return $this->respond($request, $service, $settings, 'load');
    }

    public function unload(
        Request $request,
        LaunchpadService $service,
        ExtensionSettingsRegistry $settings,
    ): JsonResponse {
        return $this->respond($request, $service, $settings, 'unload');
    }

    private function respond(
        Request $request,
        LaunchpadService $service,
        ExtensionSettingsRegistry $settings,
        string $action,
    ): JsonResponse {
        $user = $request->user();

        if (! $user?->root_admin) {
            return $this->error('forbidden', 'Only a root administrator can load or unload LM Studio models.', 403);
        }

        if ($service->kind !== 'agent' || $service->agent_service_id !== 'litellm') {
            return $this->error('not_litellm', 'This service is not mapped to the LiteLLM host agent service.', 404);
        }

        $field = $action === 'load' ? 'model' : 'instance_id';
        $validated = $request->validate([
            $field => ['required', 'string', 'max:200', 'regex:/^[^\x00-\x1F\x7F]+$/'],
        ]);
        $identifier = (string) $validated[$field];

        $result = $action === 'load'
            ? $this->models->load($settings, $identifier)
            : $this->models->unload($settings, $identifier);

        return new JsonResponse($result, 200, ['Cache-Control' => 'no-store, private']);
    }

    private function error(string $code, string $message, int $status): JsonResponse
    {
        return new JsonResponse([
            'error' => [
                'code' => $code,
                'message' => $message,
            ],
        ], $status, ['Cache-Control' => 'no-store, private']);
    }
}
