<?php

namespace NuLaunchpad\Services\Agent;

final class AgentResponse
{
    /**
     * @param array<string, list<string>> $headers lower-cased names
     */
    public function __construct(
        public readonly int $status,
        public readonly array $headers,
        public readonly string $body,
    ) {
    }

    /**
     * @return list<string>
     */
    public function header(string $name): array
    {
        return $this->headers[strtolower($name)] ?? [];
    }
}
