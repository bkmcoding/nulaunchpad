<?php

namespace NuLaunchpad\Services\LiteLlm;

use RuntimeException;

final class LiteLlmKeyException extends RuntimeException
{
    public function __construct(
        public readonly string $errorCode,
        string $message,
        public readonly int $status = 422,
    ) {
        parent::__construct($message);
    }
}
