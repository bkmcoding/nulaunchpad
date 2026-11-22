<?php

namespace NuLaunchpad\Http\Controllers\Admin;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use NuLaunchpad\Models\LaunchpadService;
use NuLaunchpad\Services\Agent\AgentException;
use NuLaunchpad\Services\LiteLlm\LmStudioLoadOptions;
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

    public function estimate(
        Request $request,
        LaunchpadService $service,
        ExtensionSettingsRegistry $settings,
    ): JsonResponse {
        $user = $request->user();

        if (! $user?->root_admin) {
            return $this->error('forbidden', 'Only a root administrator can estimate LM Studio memory.', 403);
        }

        if ($service->kind !== 'agent' || $service->agent_service_id !== 'litellm') {
            return $this->error('not_litellm', 'This service is not mapped to the LiteLLM host agent service.', 404);
        }

        $validated = $request->validate([
            'model' => ['required', 'string', 'max:200', 'regex:/^[^\x00-\x1F\x7F]+$/'],
            'context_length' => ['sometimes', 'integer', 'min:1', 'max:'.LmStudioModelService::MAX_CONTEXT_LENGTH],
        ]);

        try {
            $result = $this->models->estimate(
                $settings,
                (string) $validated['model'],
                array_key_exists('context_length', $validated) ? (int) $validated['context_length'] : null,
            );
        } catch (AgentException $exception) {
            return $this->error(
                $exception->errorCode,
                $exception->getMessage(),
                $exception->httpStatus ?? 502,
            );
        }

        return new JsonResponse($result, 200, ['Cache-Control' => 'no-store, private']);
    }

    public function operation(
        Request $request,
        LaunchpadService $service,
        ExtensionSettingsRegistry $settings,
        string $operation,
    ): JsonResponse {
        $user = $request->user();

        if (! $user?->root_admin) {
            return $this->error('forbidden', 'Only a root administrator can read model operations.', 403);
        }

        if ($service->kind !== 'agent' || $service->agent_service_id !== 'litellm') {
            return $this->error('not_litellm', 'This service is not mapped to the LiteLLM host agent service.', 404);
        }

        try {
            return new JsonResponse(
                $this->models->operation($settings, $operation),
                200,
                ['Cache-Control' => 'no-store, private'],
            );
        } catch (AgentException $exception) {
            return $this->error(
                $exception->errorCode,
                $exception->getMessage(),
                $exception->httpStatus ?? 502,
            );
        }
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
        $rules = [
            $field => ['required', 'string', 'max:200', 'regex:/^[^\x00-\x1F\x7F]+$/'],
        ];
        if ($action === 'load') {
            $rules['override'] = ['sometimes', 'boolean'];
            $rules['context_length'] = ['sometimes', 'integer', 'min:1', 'max:'.LmStudioModelService::MAX_CONTEXT_LENGTH];
            $rules['flash_attention'] = ['sometimes', 'boolean'];
            $rules['eval_batch_size'] = ['sometimes', 'integer', 'min:1'];
            $rules['num_experts'] = ['sometimes', 'integer', 'min:1'];
            $rules['offload_kv_cache_to_gpu'] = ['sometimes', 'boolean'];
        }
        $validated = $request->validate($rules);
        $identifier = (string) $validated[$field];
        $override = (bool) ($validated['override'] ?? false);
        $options = new LmStudioLoadOptions(
            contextLength: array_key_exists('context_length', $validated) ? (int) $validated['context_length'] : null,
            flashAttention: (bool) ($validated['flash_attention'] ?? false),
            evalBatchSize: array_key_exists('eval_batch_size', $validated) ? (int) $validated['eval_batch_size'] : null,
            numExperts: array_key_exists('num_experts', $validated) ? (int) $validated['num_experts'] : null,
            offloadKvCacheToGpu: array_key_exists('offload_kv_cache_to_gpu', $validated)
                ? (bool) $validated['offload_kv_cache_to_gpu']
                : null,
        );

        if ($action === 'load') {
            $conflict = $this->models->memoryConflict($settings, $identifier, $override);

            if ($conflict !== null) {
                return $this->error('insufficient_memory', $conflict, 409);
            }
        }

        try {
            $result = $action === 'load'
                ? $this->models->load($settings, $identifier, $options)
                : $this->models->unload($settings, $identifier);
        } catch (AgentException $exception) {
            return $this->error(
                $exception->errorCode,
                $exception->getMessage(),
                $exception->httpStatus ?? 409,
            );
        }

        $state = is_array($result['operation'] ?? null) ? ($result['operation']['state'] ?? null) : null;
        $status = in_array($state, ['queued', 'running'], true) ? 202 : 200;

        return new JsonResponse($result, $status, ['Cache-Control' => 'no-store, private']);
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
