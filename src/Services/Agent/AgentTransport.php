<?php

namespace NuLaunchpad\Services\Agent;

interface AgentTransport
{
    /**
     * @param array<string, string> $headers
     */
    public function send(
        string $method,
        string $url,
        array $headers,
        string $body,
        int $timeoutMs,
        int $maxBytes,
    ): AgentResponse;
}
