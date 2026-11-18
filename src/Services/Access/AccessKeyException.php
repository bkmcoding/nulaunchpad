<?php

namespace NuLaunchpad\Services\Access;

use RuntimeException;

final class AccessKeyException extends RuntimeException
{
    public function __construct(
        public readonly string $errorCode,
        string $message,
        public readonly int $status = 422,
    ) {
        parent::__construct($message);
    }
}
