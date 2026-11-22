<?php

namespace NuLaunchpad\Services\Agent;

final class AgentOperation
{
    public const STATES = ['queued', 'running', 'succeeded', 'failed', 'noop', 'unknown'];
    private const ID_PATTERN = '/^op_[A-Za-z0-9_-]{20,64}$/';
    private const SERVICE_PATTERN = '/^[a-z0-9][a-z0-9-]{0,63}$/';

    public function __construct(
        public readonly string $id,
        public readonly string $serviceId,
        public readonly string $action,
        public readonly string $state,
        public readonly string $acceptedAt,
        public readonly ?string $startedAt = null,
        public readonly ?string $finishedAt = null,
        public readonly ?string $errorCode = null,
        public readonly ?string $message = null,
    ) {
    }

    /**
     * @param array<string, mixed> $payload
     */
    public static function fromPayload(array $payload): self
    {
        $id = $payload['id'] ?? null;
        $serviceId = $payload['service_id'] ?? null;
        $action = $payload['action'] ?? null;
        $state = $payload['state'] ?? null;
        $acceptedAt = $payload['accepted_at'] ?? null;
        $startedAt = $payload['started_at'] ?? null;
        $finishedAt = $payload['finished_at'] ?? null;
        $errorCode = $payload['error_code'] ?? null;
        $message = $payload['message'] ?? null;

        if (! is_string($id) || ! preg_match(self::ID_PATTERN, $id)) {
            throw new AgentException('invalid_response', 'The host agent returned an invalid operation ID.', 502);
        }
        if (! is_string($serviceId) || ! preg_match(self::SERVICE_PATTERN, $serviceId)) {
            throw new AgentException('invalid_response', 'The host agent returned an invalid operation service.', 502);
        }
        if (! in_array($action, ['start', 'stop', 'load', 'unload', 'swap'], true)) {
            throw new AgentException('invalid_response', 'The host agent returned an invalid operation action.', 502);
        }
        if (! is_string($state) || ! in_array($state, self::STATES, true)) {
            throw new AgentException('invalid_response', 'The host agent returned an invalid operation state.', 502);
        }
        if (! is_string($acceptedAt) || strtotime($acceptedAt) === false) {
            throw new AgentException('invalid_response', 'The host agent returned an invalid operation timestamp.', 502);
        }
        foreach ([$startedAt, $finishedAt] as $timestamp) {
            if ($timestamp !== null && (! is_string($timestamp) || strtotime($timestamp) === false)) {
                throw new AgentException('invalid_response', 'The host agent returned an invalid operation timestamp.', 502);
            }
        }
        if ($errorCode !== null && (! is_string($errorCode) || ! preg_match('/^[a-z0-9_]{1,64}$/', $errorCode))) {
            throw new AgentException('invalid_response', 'The host agent returned an invalid operation error.', 502);
        }
        if ($message !== null && ! is_string($message)) {
            throw new AgentException('invalid_response', 'The host agent returned an invalid operation message.', 502);
        }

        return new self(
            $id,
            $serviceId,
            $action,
            $state,
            $acceptedAt,
            $startedAt,
            $finishedAt,
            $errorCode,
            $message === null
                ? null
                : substr(preg_replace(
                    '/[\x00-\x1F\x7F]/',
                    '',
                    preg_replace('~https?://\S+~i', '[redacted]', $message) ?? $message,
                ) ?? $message, 0, 240),
        );
    }

    public function isTerminal(): bool
    {
        return in_array($this->state, ['succeeded', 'failed', 'noop', 'unknown'], true);
    }

    /**
     * @return array<string, mixed>
     */
    public function toArray(): array
    {
        return [
            'id' => $this->id,
            'service_id' => $this->serviceId,
            'action' => $this->action,
            'state' => $this->state,
            'accepted_at' => $this->acceptedAt,
            'started_at' => $this->startedAt,
            'finished_at' => $this->finishedAt,
            'error_code' => $this->errorCode,
            'message' => $this->message,
        ];
    }
}
