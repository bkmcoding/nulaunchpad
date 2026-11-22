<?php

namespace NuLaunchpad\Http\Controllers\Admin;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use Illuminate\Validation\ValidationException;
use NuLaunchpad\Models\LaunchpadService;
use NuLaunchpad\Services\LiteLlm\LiteLlmKeyException;
use NuLaunchpad\Services\LiteLlm\LiteLlmKeyService;
use Pterodactyl\Services\Extensions\ExtensionSettingsRegistry;

class LiteLlmModelMapController
{
    public function __construct(
        private readonly LiteLlmKeyService $keys = new LiteLlmKeyService(),
    ) {
    }

    public function __invoke(
        Request $request,
        LaunchpadService $service,
        ExtensionSettingsRegistry $settings,
    ): JsonResponse {
        if ($response = $this->authorize($request, $service, 'view')) {
            return $response;
        }

        return new JsonResponse(
            $this->keys->modelMap($settings),
            200,
            $this->headers(),
        );
    }

    public function store(
        Request $request,
        LaunchpadService $service,
        ExtensionSettingsRegistry $settings,
    ): JsonResponse {
        if ($response = $this->authorize($request, $service, 'change')) {
            return $response;
        }

        try {
            $data = $request->validate([
                'alias' => ['required', 'string', 'max:120', 'regex:~^[A-Za-z0-9][A-Za-z0-9._:/-]*$~'],
                'model' => ['required', 'string', 'max:200', 'regex:/^[^\x00-\x1F\x7F]+$/'],
            ]);
        } catch (ValidationException $exception) {
            return $this->error(
                'validation_failed',
                (string) $exception->validator->errors()->first(),
                422,
            );
        }

        $alias = trim((string) ($data['alias'] ?? ''));
        $model = trim((string) ($data['model'] ?? ''));

        if ($alias === '' || $model === '') {
            return $this->error('validation_failed', 'Enter an alias and choose a downloaded model.', 422);
        }

        try {
            $result = $this->keys->upsertModelAlias($alias, $model, $settings);
        } catch (LiteLlmKeyException $exception) {
            return $this->error($exception->errorCode, $exception->getMessage(), $exception->status);
        }

        return new JsonResponse($result, 200, $this->headers());
    }

    private function authorize(
        Request $request,
        LaunchpadService $service,
        string $action,
    ): ?JsonResponse {
        if (! $request->user()?->root_admin) {
            return $this->error(
                'forbidden',
                'Only a root administrator can '.$action.' the LiteLLM model map.',
                403,
            );
        }

        if ($service->kind !== 'agent' || $service->agent_service_id !== 'litellm') {
            return $this->error('not_litellm', 'This service is not mapped to the LiteLLM host agent service.', 404);
        }

        return null;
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
