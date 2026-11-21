<?php

namespace NuLaunchpad\Services\LiteLlm;

/**
 * Validates the HTTP(S) URLs stored in extension settings. Settings can be
 * written outside the panel, so each service re-checks a URL before use.
 */
final class HttpUrl
{
    /**
     * A bare origin: scheme, host, and optional port, without a trailing slash.
     */
    public static function origin(mixed $value): ?string
    {
        $url = self::valid($value, false);

        return $url === null ? null : rtrim($url, '/');
    }

    /**
     * An HTTP(S) URL that may also carry a path, for links the browser opens.
     */
    public static function url(mixed $value): ?string
    {
        return self::valid($value, true);
    }

    private static function valid(mixed $value, bool $allowPath): ?string
    {
        if (! is_string($value) || trim($value) === '') {
            return null;
        }

        $value = trim($value);
        $parts = parse_url($value);

        if (! is_array($parts)
            || ! in_array(strtolower((string) ($parts['scheme'] ?? '')), ['http', 'https'], true)
            || ! isset($parts['host'])
            || isset($parts['user'])
            || isset($parts['pass'])
            || isset($parts['query'])
            || isset($parts['fragment'])
            || (! $allowPath && ! in_array((string) ($parts['path'] ?? ''), ['', '/'], true))) {
            return null;
        }

        return $value;
    }
}
