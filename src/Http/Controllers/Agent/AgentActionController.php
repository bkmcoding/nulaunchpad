<?php

namespace NuLaunchpad\Http\Controllers\Agent;

use Illuminate\Http\JsonResponse;
use Illuminate\Http\Request;
use NuLaunchpad\Services\Agent\AgentControlService;
use NuLaunchpad\Services\Agent\AgentException;
use Pterodactyl\Services\Extensions\ExtensionSettingsRegistry;
use Throwable;

class AgentActionController
{
    public function store(
        Request $request,
        string $service,
        ExtensionSettingsRegistry $settings,
        AgentControlService $control,
    ): JsonResponse {
        if (! $request->user()?->root_admin) {
            return $this->error('forbidden', 'Only a root administrator can control host agent services.', 403);
        }

        if (! $request->isJson()) {
            return $this->error('invalid_request', 'The action request must be JSON.', 415);
        }

        if (strlen($request->getContent()) > 1024) {
            return $this->error('payload_too_large', 'The action request is too large.', 413);
        }

        $payload = $request->json()->all();
        if (! is_array($payload)
            || array_keys($payload) !== ['action']
            || ! in_array($payload['action'] ?? null, ['start', 'stop'], true)) {
            return $this->error('invalid_request', 'Send exactly one action: start or stop.', 422);
        }

        if (! preg_match('/^[0-9]+$/', $service)) {
            return $this->error('service_not_found', 'The agent-backed service was not found.', 404);
        }

        try {
            $result = $control->request($settings, $request->user(), (int) $service, $payload['action']);
        } catch (AgentException $exception) {
            return $this->exception($exception);
        } catch (Throwable) {
            return $this->error('unavailable', 'The host agent control request failed.', 503);
        }

        return $this->json($result['operation'], $result['status']);
    }

    private function exception(AgentException $exception): JsonResponse
    {
        return $this->error(
            $exception->errorCode,
            $exception->getMessage(),
            $exception->httpStatus ?? 502,
        );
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
