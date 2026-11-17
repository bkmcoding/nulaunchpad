<?php

namespace NuLaunchpad\Services\Agent;

use Illuminate\Support\Facades\Cache;
use Illuminate\Support\Str;
use NuLaunchpad\Models\AgentAction;
use NuLaunchpad\Models\LaunchpadService;
use Pterodactyl\Services\Extensions\ExtensionSettingsRegistry;
use Throwable;

final class AgentControlService
{
    private const ACTIVE_STATES = [AgentAction::STATE_REQUESTED, AgentAction::STATE_ACCEPTED];
    private const ABSOLUTE_DEADLINE_SECONDS = 60;
    private const DISPATCH_RETRY_DELAY_MS = 250;

    /**
     * @return array{status: int, operation: array<string, mixed>}
     */
    public function request(
        ExtensionSettingsRegistry $settings,
        mixed $user,
        int $catalogServiceId,
        string $action,
    ): array {
        if (! in_array($action, ['start', 'stop'], true)) {
            throw new AgentException('invalid_action', 'Only start and stop are supported.', 422);
        }

        $config = HostAgentConfig::fromSettings($settings);
        if (! $config->enabled) {
            throw new AgentException('agent_disabled', 'The host agent is disabled.', 403);
        }
        if (! $config->controlEnabled) {
            throw new AgentException('control_disabled', 'Host agent control is disabled.', 403);
        }

        $service = LaunchpadService::query()
            ->visible()
            ->where('kind', 'agent')
            ->find($catalogServiceId);

        if (! $service || ! $service->agent_service_id) {
            throw new AgentException('service_not_found', 'The agent-backed service was not found.', 404);
        }

        $client = $this->client($config);

        $lock = Cache::lock('nulaunchpad:agent-action:' . $service->id, 30);
        if (! $lock->get()) {
            throw new AgentException('operation_in_progress', 'This service already has a control request in progress.', 409);
        }

        try {
            $this->recoverService($service, $client);
            $userId = is_object($user) && isset($user->id) ? (int) $user->id : null;

            $active = AgentAction::query()
                ->where('catalog_service_id', $service->id)
                ->whereIn('state', self::ACTIVE_STATES)
                ->orderByDesc('id')
                ->first();

            if ($active) {
                if ($active->user_id !== $userId) {
                    throw new AgentException('operation_in_progress', 'Another administrator already has a control request in progress for this service.', 409);
                }

                return ['status' => $this->responseStatus($active), 'operation' => $this->present($active)];
            }

            $unacknowledged = AgentAction::query()
                ->where('catalog_service_id', $service->id)
                ->where('user_id', $userId)
                ->where('state', AgentAction::STATE_UNKNOWN)
                ->whereNull('acknowledged_at')
                ->exists();
            if ($unacknowledged) {
                throw new AgentException('operation_unacknowledged', 'A previous unresolved outcome must be acknowledged before another action.', 409);
            }

            $this->assertAgentAction($client, $service->agent_service_id, $action);

            $now = now();
            $idempotencyKey = (string) Str::uuid();
            $requestId = HostAgentSigner::requestId();
            $claimToken = bin2hex(random_bytes(16));
            $row = AgentAction::query()->create([
                'public_id' => (string) Str::uuid(),
                'user_id' => $userId,
                'catalog_service_id' => $service->id,
                'agent_service_id' => $service->agent_service_id,
                'action' => $action,
                'agent_key_id' => $config->keyId,
                'idempotency_key' => $idempotencyKey,
                'request_id' => $requestId,
                'claim_token' => $claimToken,
                'claim_expires_at' => $now->copy()->addMilliseconds($config->controlLeaseMs),
                'state' => AgentAction::STATE_REQUESTED,
            ]);

            $dispatched = AgentAction::query()
                ->whereKey($row->id)
                ->where('claim_token', $claimToken)
                ->where('claim_expires_at', '>', $now)
                ->update([
                    'dispatch_started_at' => $now,
                    'updated_at' => $now,
                ]);

            if ($dispatched !== 1) {
                throw new AgentException('dispatch_lease_expired', 'The control dispatch lease expired before the agent call.', 504);
            }

            $row->refresh();
            $exception = null;

            for ($attempt = 1; $attempt <= 2; $attempt++) {
                try {
                    $operation = $action === 'start'
                        ? $client->start($service->agent_service_id, $idempotencyKey, $requestId)
                        : $client->stop($service->agent_service_id, $idempotencyKey, $requestId);

                    $this->applyAgentOperation($row, $claimToken, $operation);

                    return ['status' => $this->responseStatus($row->refresh()), 'operation' => $this->present($row)];
                } catch (AgentException $attemptException) {
                    $exception = $attemptException;
                    if (! $this->shouldRetry($attemptException) || $attempt === 2) {
                        break;
                    }
                    usleep(self::DISPATCH_RETRY_DELAY_MS * 1000);
                } catch (Throwable) {
                    $exception = new AgentException('dispatch_outcome_unknown', 'The host agent outcome could not be determined.', 504, true);
                    break;
                }
            }

            if ($exception !== null) {
                $this->markFailure($row, $claimToken, $exception);
                if ($exception->possiblyDispatched) {
                    throw new AgentException('operation_unknown', 'The host agent may have acted, but no dependable outcome was received.', 504, true);
                }

                throw $exception;
            }

            throw new AgentException('dispatch_outcome_unknown', 'The host agent outcome could not be determined.', 504, true);
        } finally {
            $lock->release();
        }
    }

    /**
     * @return array{status: int, operation: array<string, mixed>}
     */
    public function status(ExtensionSettingsRegistry $settings, mixed $user, string $publicId): array
    {
        $row = $this->findAction($user, $publicId);
        $client = null;

        try {
            $config = HostAgentConfig::fromSettings($settings);
            if ($config->enabled) {
                $client = $this->client($config);
            }
        } catch (Throwable) {
            $client = null;
        }

        $row = $this->reconcile($row, $client);

        return ['status' => 200, 'operation' => $this->present($row)];
    }

    /**
     * @return array{status: int, operation: array<string, mixed>}
     */
    public function acknowledge(mixed $user, string $publicId): array
    {
        $row = $this->findAction($user, $publicId);
        if ($row->state !== AgentAction::STATE_UNKNOWN) {
            throw new AgentException('invalid_acknowledgement', 'Only an unknown outcome can be acknowledged.', 409);
        }

        if ($row->acknowledged_at === null) {
            $row->forceFill([
                'acknowledged_at' => now(),
                'acknowledged_by' => is_object($user) && isset($user->id) ? (int) $user->id : null,
            ])->save();
        }

        return ['status' => 200, 'operation' => $this->present($row->refresh())];
    }

    private function client(HostAgentConfig $config): HostAgentClient
    {
        return new HostAgentClient($config, new CurlAgentTransport($config->caFile, $config->curlPin()));
    }

    private function assertAgentAction(HostAgentClient $client, string $agentServiceId, string $action): void
    {
        $discovery = (new AgentDiscoveryService())->discover($client);
        $service = null;
        foreach ($discovery['services'] as $candidate) {
            if ($candidate['id'] === $agentServiceId) {
                $service = $candidate;
                break;
            }
        }

        if ($service === null) {
            throw new AgentException('service_not_found', 'The mapped host agent service is not available.', 404);
        }
        if ($service['kind'] !== 'launchd') {
            throw new AgentException('action_not_allowed', 'Only launchd services can be controlled.', 403);
        }
        if (! in_array($action, $service['actions'], true)) {
            throw new AgentException('action_not_allowed', 'The host agent does not allow that action.', 403);
        }
    }

    private function recoverService(LaunchpadService $service, HostAgentClient $client): void
    {
        $rows = AgentAction::query()
            ->where('catalog_service_id', $service->id)
            ->whereIn('state', self::ACTIVE_STATES)
            ->orderBy('id')
            ->get();

        foreach ($rows as $row) {
            $this->reconcile($row, $client);
        }
    }

    private function reconcile(AgentAction $row, ?HostAgentClient $client): AgentAction
    {
        $row->refresh();
        if ($row->isTerminal()) {
            return $row;
        }

        $now = now();
        $expired = $row->claim_expires_at === null || $row->claim_expires_at->lessThanOrEqualTo($now);
        $deadlineReached = $row->created_at->copy()->addSeconds(self::ABSOLUTE_DEADLINE_SECONDS)->lessThanOrEqualTo($now);

        if ($deadlineReached) {
            if ($row->state === AgentAction::STATE_REQUESTED && $row->dispatch_started_at === null) {
                return $this->finish($row, AgentAction::STATE_FAILED, 'dispatch_lease_expired', 'The request expired before it reached the host agent.');
            }

            return $this->finish($row, AgentAction::STATE_UNKNOWN, 'dispatch_outcome_unknown', 'The control outcome could not be determined.');
        }

        if ($row->state === AgentAction::STATE_REQUESTED) {
            if ($row->dispatch_started_at === null) {
                if ($expired) {
                    return $this->finish($row, AgentAction::STATE_FAILED, 'dispatch_lease_expired', 'The request expired before it reached the host agent.');
                }

                return $row;
            }

            if (! $expired || $client === null) {
                return $row;
            }

            return $this->recoverDispatch($row, $client, $expired);
        }

        if ($row->state === AgentAction::STATE_ACCEPTED && $row->agent_operation_id !== null && $client !== null) {
            try {
                $operation = $client->operation($row->agent_operation_id, HostAgentSigner::requestId());
                $this->applyAgentOperation($row, $row->claim_token, $operation);

                return $row->refresh();
            } catch (Throwable) {
                return $row;
            }
        }

        return $row;
    }

    private function recoverDispatch(AgentAction $row, HostAgentClient $client, bool $expired): AgentAction
    {
        if (! $expired) {
            return $row;
        }

        $now = now();
        $token = bin2hex(random_bytes(16));
        $claimed = AgentAction::query()
            ->whereKey($row->id)
            ->where('state', AgentAction::STATE_REQUESTED)
            ->where(function ($query) use ($now): void {
                $query->whereNull('claim_expires_at')->orWhere('claim_expires_at', '<=', $now);
            })
            ->update([
                'claim_token' => $token,
                'claim_expires_at' => $now->copy()->addSeconds(30),
                'updated_at' => $now,
            ]);

        if ($claimed !== 1) {
            return $row->refresh();
        }

        $row->refresh();

        try {
            $operation = $row->action === 'start'
                ? $client->start($row->agent_service_id, $row->idempotency_key, $row->request_id)
                : $client->stop($row->agent_service_id, $row->idempotency_key, $row->request_id);

            $this->applyAgentOperation($row, $token, $operation);
        } catch (Throwable) {
            // Keep the same operation recoverable with the same key until the
            // absolute deadline; never create a replacement action.
        }

        return $row->refresh();
    }

    private function applyAgentOperation(AgentAction $row, ?string $claimToken, AgentOperation $operation): void
    {
        $now = now();
        $values = [
            'agent_operation_id' => $operation->id,
            'state' => match ($operation->state) {
                'queued', 'running' => AgentAction::STATE_ACCEPTED,
                default => $operation->state,
            },
            'http_status' => $operation->state === 'noop' ? 200 : 202,
            'error_code' => $operation->errorCode,
            'message' => $operation->message,
        ];

        if (in_array($values['state'], AgentAction::TERMINAL_STATES, true)) {
            $values['finished_at'] = $operation->finishedAt !== null ? $operation->finishedAt : $now;
            $values['claim_token'] = null;
            $values['claim_expires_at'] = null;
        }

        $query = AgentAction::query()->whereKey($row->id);
        if ($claimToken !== null && $row->state === AgentAction::STATE_REQUESTED) {
            $query->where('claim_token', $claimToken)->where('claim_expires_at', '>', $now);
        }

        $query->update($values + ['updated_at' => $now]);
        $row->refresh();

        (new AgentSnapshotService())->forget();
    }

    private function markFailure(AgentAction $row, ?string $claimToken, AgentException $exception): void
    {
        $row->refresh();
        if ($row->isTerminal() || ($claimToken !== null && $row->claim_token !== $claimToken)) {
            return;
        }

        $state = $exception->possiblyDispatched ? AgentAction::STATE_UNKNOWN : AgentAction::STATE_FAILED;
        $code = $exception->possiblyDispatched ? 'dispatch_outcome_unknown' : $exception->errorCode;
        $message = $exception->possiblyDispatched
            ? 'The host agent may have acted, but no dependable outcome was received.'
            : $exception->getMessage();

        $this->finish($row, $state, $code, $message);
    }

    private function finish(AgentAction $row, string $state, ?string $code, ?string $message): AgentAction
    {
        $row->forceFill([
            'state' => $state,
            'error_code' => $code,
            'message' => $message,
            'finished_at' => now(),
            'claim_token' => null,
            'claim_expires_at' => null,
        ])->save();

        (new AgentSnapshotService())->forget();

        return $row->refresh();
    }

    private function shouldRetry(AgentException $exception): bool
    {
        if ($exception->possiblyDispatched) {
            return true;
        }

        return in_array($exception->errorCode, ['unavailable', 'invalid_response', 'transport_error', 'transport_unavailable'], true);
    }

    private function findAction(mixed $user, string $publicId): AgentAction
    {
        if (! preg_match('/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/', $publicId)) {
            throw new AgentException('operation_not_found', 'The operation was not found.', 404);
        }

        $row = AgentAction::query()->where('public_id', $publicId)->first();
        if (! $row) {
            throw new AgentException('operation_not_found', 'The operation was not found.', 404);
        }

        $userId = is_object($user) && isset($user->id) ? (int) $user->id : null;
        if ($row->user_id !== $userId) {
            throw new AgentException('operation_not_found', 'The operation was not found.', 404);
        }

        return $row;
    }

    private function responseStatus(AgentAction $row): int
    {
        if ($row->state === AgentAction::STATE_NOOP) {
            return 200;
        }
        return 202;
    }

    /**
     * @return array<string, mixed>
     */
    public function present(AgentAction $row): array
    {
        return [
            'id' => $row->public_id,
            'service_id' => $row->catalog_service_id,
            'action' => $row->action,
            'state' => $row->state,
            'error_code' => $row->error_code,
            'message' => $row->message,
            'created_at' => $row->created_at?->toAtomString(),
            'finished_at' => $row->finished_at?->toAtomString(),
            'acknowledged_at' => $row->acknowledged_at?->toAtomString(),
            'can_acknowledge' => $row->state === AgentAction::STATE_UNKNOWN && $row->acknowledged_at === null,
        ];
    }
}
