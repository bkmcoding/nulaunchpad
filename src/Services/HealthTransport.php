<?php

namespace NuLaunchpad\Services;

/**
 * DNS pinning is only effective when the health request is guaranteed to use
 * cURL. Laravel's pool uses Guzzle's default handler, so HealthChecker also
 * disables Guzzle's stream transport and forces CurlHandler for fallback
 * probes. If this guard fails, no health request is sent.
 */
final class HealthTransport
{
    public const PINNING_REQUIRED_MESSAGE = 'Health checks require cURL DNS pinning; the target was not checked.';

    public static function supportsPinnedDns(): bool
    {
        return self::supports(
            extension_loaded('curl'),
            defined('CURLOPT_RESOLVE'),
            function_exists('curl_exec')
        );
    }

    /**
     * @internal Kept separate so the fail-closed conditions are testable.
     */
    public static function supports(bool $curlLoaded, bool $resolveDefined, bool $curlExecAvailable): bool
    {
        return $curlLoaded && $resolveDefined && $curlExecAvailable;
    }
}
