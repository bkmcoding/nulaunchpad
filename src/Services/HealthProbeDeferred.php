<?php

namespace NuLaunchpad\Services;

use RuntimeException;

final class HealthProbeDeferred extends RuntimeException
{
    public const MESSAGE = 'The health request was not retried before the refresh deadline.';

    public function __construct()
    {
        parent::__construct(self::MESSAGE);
    }
}
