<?php

namespace NuLaunchpad\Http\Controllers\Admin;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use NuLaunchpad\Models\LaunchpadService;
use NuLaunchpad\Services\ApiKeyVault;
use NuLaunchpad\Services\LiteLlm\LiteLlmGatewayService;
use NuLaunchpad\Services\LiteLlm\LiteLlmKeyService;
use Pterodactyl\Services\Extensions\ExtensionSettingsRegistry;

class LiteLlmController
{
    public function __construct(
        private readonly LiteLlmKeyService $keys = new LiteLlmKeyService(),
    ) {
    }

    public function __invoke(
        Request $request,
        LaunchpadService $service,
        ExtensionSettingsRegistry $settings,
        ApiKeyVault $vault,
        LiteLlmGatewayService $gateway,
    ): JsonResponse {
        $user = $request->user();

        if (! $user?->root_admin) {
            return $this->error('forbidden', 'Only a root administrator can view LiteLLM gateway details.', 403);
        }

        if ($service->kind !== 'agent' || $service->agent_service_id !== 'litellm') {
            return $this->error('not_litellm', 'This service is not mapped to the LiteLLM host agent service.', 404);
        }

        $details = $gateway->inspect($service, $settings, $vault, true);
        $details['model_map'] = $this->keys->modelMap($settings);

        return new JsonResponse(
            $details,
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