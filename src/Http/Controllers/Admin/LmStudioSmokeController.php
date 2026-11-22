<?php

namespace NuLaunchpad\Http\Controllers\Admin;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use NuLaunchpad\Models\LaunchpadService;
use NuLaunchpad\Services\ApiKeyVault;
use NuLaunchpad\Services\LiteLlm\LmStudioSmokeService;
use Pterodactyl\Services\Extensions\ExtensionSettingsRegistry;

class LmStudioSmokeController
{
    public function __construct(
        private readonly LmStudioSmokeService $smoke = new LmStudioSmokeService(),
    ) {
    }

    public function __invoke(
        Request $request,
        LaunchpadService $service,
        ExtensionSettingsRegistry $settings,
        ApiKeyVault $vault,
    ): JsonResponse {
        $user = $request->user();

        if (! $user?->root_admin) {
            return $this->error('forbidden', 'Only a root administrator can smoke-test LM Studio models.', 403);
        }

        if ($service->kind !== 'agent' || $service->agent_service_id !== 'litellm') {
            return $this->error('not_litellm', 'This service is not mapped to the LiteLLM host agent service.', 404);
        }

        $validated = $request->validate([
            'model' => ['required', 'string', 'max:200', 'regex:/^[^\x00-\x1F\x7F]+$/'],
            'alias' => ['nullable', 'string', 'max:120', 'regex:~^[A-Za-z0-9][A-Za-z0-9._:/-]*$~'],
        ]);
        $alias = isset($validated['alias']) && is_string($validated['alias'])
            ? trim($validated['alias'])
            : null;

        return new JsonResponse(
            $this->smoke->run(
                $service,
                $settings,
                $vault,
                (string) $validated['model'],
                $alias === '' ? null : $alias,
            ),
            200,
            ['Cache-Control' => 'no-store, private'],
        );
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
