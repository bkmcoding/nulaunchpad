<?php

declare(strict_types=1);

require __DIR__.'/../../src/Services/Agent/AgentException.php';
require __DIR__.'/../../src/Services/Agent/AgentOperation.php';

use NuLaunchpad\Services\Agent\AgentException;
use NuLaunchpad\Services\Agent\AgentOperation;

$failures = [];
$assert = static function (bool $condition, string $message) use (&$failures): void {
    if (! $condition) {
        $failures[] = $message;
    }
};

$operation = AgentOperation::fromPayload([
    'id' => 'op_0123456789abcdefghijklmnopqrstuv',
    'service_id' => 'llm',
    'action' => 'start',
    'state' => 'running',
    'accepted_at' => '2026-11-15T00:00:00Z',
    'started_at' => '2026-11-15T00:00:01Z',
    'finished_at' => null,
    'error_code' => null,
    'message' => null,
]);
$assert($operation->state === 'running', 'running state was not parsed');
$assert(! $operation->isTerminal(), 'running was marked terminal');

$unknown = AgentOperation::fromPayload([
    'id' => 'op_0123456789abcdefghijklmnopqrstuv',
    'service_id' => 'llm',
    'action' => 'stop',
    'state' => 'unknown',
    'accepted_at' => '2026-11-15T00:00:00Z',
    'started_at' => '2026-11-15T00:00:01Z',
    'finished_at' => '2026-11-15T00:00:10Z',
    'error_code' => 'operation_timeout',
    'message' => "See https://agent.local/service\x07 now",
]);
$assert($unknown->isTerminal(), 'unknown was not terminal');
$assert($unknown->message === 'See [redacted] now', 'unsafe operation message was not sanitized');

foreach ([
    ['id' => 'not-an-operation'],
    ['id' => 'op_0123456789abcdefghijklmnopqrstuv', 'service_id' => 'llm', 'action' => 'restart', 'state' => 'queued', 'accepted_at' => 'now'],
    ['id' => 'op_0123456789abcdefghijklmnopqrstuv', 'service_id' => 'llm', 'action' => 'start', 'state' => 'restarting', 'accepted_at' => 'now'],
] as $payload) {
    try {
        AgentOperation::fromPayload($payload);
        $failures[] = 'invalid operation payload was accepted';
    } catch (AgentException $exception) {
        $assert($exception->errorCode === 'invalid_response', 'invalid operation did not map to invalid_response');
    }
}

if ($failures !== []) {
    fwrite(STDERR, "Agent operation failures:\n- ".implode("\n- ", $failures)."\n");
    exit(1);
}

echo "agent operation: OK\n";
