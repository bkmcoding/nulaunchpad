<?php

namespace NuLaunchpad\Services;

use Throwable;

final class HealthFailure
{
    private const MESSAGE_TLS = 'TLS verification failed; NuLaunchpad could not verify the target.';
    private const MESSAGE_DNS = 'The target hostname could not be resolved from the Panel host.';
    private const MESSAGE_TIMEOUT = 'The health request timed out before a complete response.';
    private const MESSAGE_DOWN = 'The connection failed before a usable response was received.';
    private const MESSAGE_UNKNOWN = 'The health request could not be completed.';

    /** @var list<int> */
    private const TLS_CURL_ERRORS = [35, 51, 58, 60, 77, 83, 90, 91];

    /** @var list<int> */
    private const DOWN_CURL_ERRORS = [52, 55, 56];

    /**
     * @return array{state: 'unknown'|'down', message: string}
     */
    public static function classify(Throwable $exception): array
    {
        $message = strtolower($exception->getMessage());
        $errno = self::curlErrno($exception);

        // cURL 7 covers both "connection refused" and routing failures.
        // Only the explicit refusal is proof that the service is not listening.
        if ($errno === 7) {
            return str_contains($message, 'refused')
                ? self::down('The target refused the connection.')
                : self::unknown('The Panel host could not connect to the target.');
        }

        if ($errno === 6) {
            return self::unknown(self::MESSAGE_DNS);
        }

        if ($errno === 28) {
            return self::unknown(self::MESSAGE_TIMEOUT);
        }

        if (in_array($errno, self::TLS_CURL_ERRORS, true)) {
            return self::unknown(self::MESSAGE_TLS);
        }

        if (in_array($errno, self::DOWN_CURL_ERRORS, true)) {
            return self::down(self::MESSAGE_DOWN);
        }

        // An unclassified transport error is not evidence that the service is down.
        if ($errno !== 0) {
            return self::unknown(self::MESSAGE_UNKNOWN);
        }

        return self::classifyMessage($message);
    }

    /**
     * @return array{state: 'unknown'|'down', message: string}
     */
    private static function classifyMessage(string $message): array
    {
        // Keep TLS/DNS/timeout before connection-failure strings: a TLS
        // handshake can also surface as a reset or a generic transport error.
        if (self::containsAny($message, ['ssl', 'tls', 'certificate', 'handshake'])) {
            return self::unknown(self::MESSAGE_TLS);
        }

        if (self::containsAny($message, ['could not resolve', "couldn't resolve", 'getaddrinfo'])) {
            return self::unknown(self::MESSAGE_DNS);
        }

        if (self::containsAny($message, ['timed out', 'timeout'])) {
            return self::unknown(self::MESSAGE_TIMEOUT);
        }

        if (str_contains($message, 'connection refused')) {
            return self::down('The target refused the connection.');
        }

        if (self::containsAny($message, [
            'connection reset',
            'reset by peer',
            'empty reply',
            'send failure',
            'recv failure',
            'failure when receiving',
        ])) {
            return self::down(self::MESSAGE_DOWN);
        }

        return self::unknown(self::MESSAGE_UNKNOWN);
    }

    /**
     * @param list<string> $needles
     */
    private static function containsAny(string $haystack, array $needles): bool
    {
        foreach ($needles as $needle) {
            if (str_contains($haystack, $needle)) {
                return true;
            }
        }

        return false;
    }

    private static function curlErrno(Throwable $exception): int
    {
        for ($current = $exception; $current !== null; $current = $current->getPrevious()) {
            if (!is_callable([$current, 'getHandlerContext'])) {
                continue;
            }

            $context = $current->getHandlerContext();

            if (!is_array($context) || !isset($context['errno'])) {
                continue;
            }

            $errno = (int) $context['errno'];

            if ($errno !== 0) {
                return $errno;
            }
        }

        return 0;
    }

    /**
     * @return array{state: 'unknown', message: string}
     */
    private static function unknown(string $message): array
    {
        return ['state' => 'unknown', 'message' => $message];
    }

    /**
     * @return array{state: 'down', message: string}
     */
    private static function down(string $message): array
    {
        return ['state' => 'down', 'message' => $message];
    }
}
