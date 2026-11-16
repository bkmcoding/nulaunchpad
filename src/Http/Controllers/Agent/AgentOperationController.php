<?php

namespace NuLaunchpad\Http\Controllers\Agent;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use NuLaunchpad\Services\Agent\AgentControlService;
use NuLaunchpad\Services\Agent\AgentException;
use Pterodactyl\Services\Extensions\ExtensionSettingsRegistry;
use Throwable;

class AgentOperationController
{
    public function show(
        Request $request,
        string $publicId,
        ExtensionSettingsRegistry $settings,
        AgentControlService $control,
    ): JsonResponse {
        if (! $request->user()?->root_admin) {
            return $this->error('operation_not_found', 'The operation was not found.', 404);
        }

        try {
            $result = $control->status($settings, $request->user(), $publicId);
        } catch (AgentException $exception) {
            return $this->error($exception->errorCode, $exception->getMessage(), $exception->httpStatus ?? 502);
        } catch (Throwable) {
            return $this->error('unavailable', 'The operation status could not be loaded.', 503);
        }

        return $this->json($result['operation'], $result['status']);
    }

    public function acknowledge(
        Request $request,
        string $publicId,
        AgentControlService $control,
    ): JsonResponse {
        if (! $request->user()?->root_admin) {
            return $this->error('operation_not_found', 'The operation was not found.', 404);
        }

        try {
            $result = $control->acknowledge($request->user(), $publicId);
        } catch (AgentException $exception) {
            return $this->error($exception->errorCode, $exception->getMessage(), $exception->httpStatus ?? 409);
        } catch (Throwable) {
            return $this->error('unavailable', 'The operation could not be acknowledged.', 503);
        }

        return $this->json($result['operation'], $result['status']);
    }

    private function json(array $operation, int $status): JsonResponse
    {
        return new JsonResponse(['operation' => $operation], $status, [
            'Cache-Control' => 'no-store, private',
        ]);
    }

    private function error(string $code, string $message, int $status): JsonResponse
    {
        return new JsonResponse([
            'error' => [
                'code' => $code,
                'message' => $message,
            ],
        ], $status, [
            'Cache-Control' => 'no-store, private',
        ]);
    }
}
