<?php

namespace NuLaunchpad\Services\Agent;

use RuntimeException;
use Throwable;

class AgentException extends RuntimeException
{
    public function __construct(
        public readonly string $errorCode,
        string $message,
        public readonly ?int $httpStatus = null,
        public readonly bool $possiblyDispatched = false,
        ?Throwable $previous = null,
        public readonly ?string $agentCode = null,
    ) {
        parent::__construct($message, 0, $previous);
    }
}
