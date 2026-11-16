<?php

declare(strict_types=1);

require __DIR__.'/../../src/Services/HealthBatch.php';
require __DIR__.'/../../src/Services/HealthFailure.php';
require __DIR__.'/../../src/Services/HealthProbeDeferred.php';
require __DIR__.'/../../src/Services/HealthPool.php';
require __DIR__.'/../../src/Services/HealthResultSet.php';
require __DIR__.'/../../src/Services/HealthStatus.php';
require __DIR__.'/../../src/Services/HealthTarget.php';
require __DIR__.'/../../src/Services/HealthTargetPolicy.php';
require __DIR__.'/../../src/Services/HealthTransport.php';

use NuLaunchpad\Services\HealthBatch;
use NuLaunchpad\Services\HealthFailure;
use NuLaunchpad\Services\HealthProbeDeferred;
use NuLaunchpad\Services\HealthPool;
use NuLaunchpad\Services\HealthResultSet;
use NuLaunchpad\Services\HealthStatus;
use NuLaunchpad\Services\HealthTarget;
use NuLaunchpad\Services\HealthTargetPolicy;
use NuLaunchpad\Services\HealthTransport;

$failures = [];

/**
 * @param callable(): void $assertion
 */
function test(string $name, callable $assertion): void
{
    global $failures;

    try {
        $assertion();
        echo "ok - {$name}\n";
    } catch (Throwable $exception) {
        $failures[] = $name.': '.$exception->getMessage();
        echo "not ok - {$name}: {$exception->getMessage()}\n";
    }
}

function assertSame(mixed $expected, mixed $actual): void
{
    if ($expected !== $actual) {
        throw new RuntimeException(sprintf('expected %s, got %s', var_export($expected, true), var_export($actual, true)));
    }
}

/**
 * @param callable(): void $callback
 */
function assertThrows(string $needle, callable $callback): void
{
    try {
        $callback();
    } catch (Throwable $exception) {
        if (!str_contains($exception->getMessage(), $needle)) {
            throw new RuntimeException(sprintf('expected error containing "%s", got "%s"', $needle, $exception->getMessage()));
        }

        return;
    }

    throw new RuntimeException('expected an exception, none was thrown');
}

function curlFailure(int $errno, string $message = 'opaque transport error'): RuntimeException
{
    $previous = new class($errno) extends RuntimeException {
        public function __construct(private readonly int $errno)
        {
            parent::__construct('transport detail');
        }

        /** @return array{errno: int} */
        public function getHandlerContext(): array
        {
            return ['errno' => $this->errno];
        }
    };

    return new RuntimeException($message, 0, $previous);
}

test('classifies default HTTP statuses', function (): void {
    assertSame('up', HealthStatus::classify(200));
    assertSame('up', HealthStatus::classify(204));
    assertSame('degraded', HealthStatus::classify(102));
    assertSame('degraded', HealthStatus::classify(302));
    assertSame('degraded', HealthStatus::classify(401));
    assertSame('degraded', HealthStatus::classify(404));
    assertSame('down', HealthStatus::classify(500));
    assertSame('down', HealthStatus::classify(503));
    assertSame('up', HealthStatus::classify(500, 500));
});

test('classifies against an expected status', function (): void {
    assertSame('up', HealthStatus::classify(204, 204));
    assertSame('degraded', HealthStatus::classify(200, 204));
    assertSame('down', HealthStatus::classify(502, 200));
});

test('adds explicit unknown results for health services omitted by the cap', function (): void {
    $checked = [
        '1' => [
            'state' => 'up',
            'http_status' => 200,
            'latency_ms' => 12,
            'checked_at' => '2026-11-14T12:35:10Z',
            'message' => null,
        ],
    ];

    $completed = HealthResultSet::withOmitted(
        $checked,
        [2, '3'],
        '2026-11-14T12:35:10Z',
        50
    );

    assertSame([1, 2, 3], array_keys($completed));
    assertSame('up', $completed['1']['state']);
    assertSame('unknown', $completed['2']['state']);
    assertSame(null, $completed['2']['http_status']);
    assertSame(null, $completed['2']['latency_ms']);
    assertSame('2026-11-14T12:35:10Z', $completed['2']['checked_at']);
    assertSame(
        'This service was not checked because the 50-service health refresh limit was reached.',
        $completed['2']['message']
    );
    assertSame('unknown', $completed['3']['state']);
});

test('selects 50 services and one omitted at the cap boundary', function (): void {
    $selection = HealthBatch::page(range(1, 51), 0, 50);

    assertSame(range(1, 50), $selection['checked']);
    assertSame([51], $selection['omitted']);
    assertSame(50, $selection['next']);

    $atLimit = HealthBatch::page(range(1, 50), 0, 50);

    assertSame(range(1, 50), $atLimit['checked']);
    assertSame([], $atLimit['omitted']);
    assertSame(0, $atLimit['next']);
});

test('rotates and normalizes the health batch cursor', function (): void {
    $selection = HealthBatch::page(range(1, 51), 50, 50);

    assertSame([51, ...range(1, 49)], $selection['checked']);
    assertSame([50], $selection['omitted']);
    assertSame(49, $selection['next']);

    $wrapped = HealthBatch::page([1, 2, 3], 5, 2);

    assertSame([3, 1], $wrapped['checked']);
    assertSame([2], $wrapped['omitted']);
    assertSame(1, $wrapped['next']);

    assertSame(
        ['checked' => [], 'omitted' => [], 'next' => 0],
        HealthBatch::page([], 10, 50)
    );
});

test('does not overwrite an existing result when completing omitted services', function (): void {
    $existing = [
        '2' => [
            'state' => 'down',
            'http_status' => 503,
            'latency_ms' => 8,
            'checked_at' => '2026-11-14T12:35:10Z',
            'message' => null,
        ],
    ];

    $completed = HealthResultSet::withOmitted($existing, [2], '2026-11-14T12:35:10Z', 50);

    assertSame('down', $completed['2']['state']);
    assertSame(503, $completed['2']['http_status']);
});

test('requires cURL with a supported pinning option', function (): void {
    assertSame(true, HealthTransport::supports(true, true, true));
    assertSame(false, HealthTransport::supports(false, true, true));
    assertSame(false, HealthTransport::supports(true, false, true));
    assertSame(false, HealthTransport::supports(true, true, false));
    assertSame(
        'Health checks require cURL DNS pinning; the target was not checked.',
        HealthTransport::PINNING_REQUIRED_MESSAGE
    );
});

test('bounds worst-case serial fallback at the refresh deadline', function (): void {
    $now = 0.0;
    $probed = [];

    $responses = HealthPool::collect(
        range(1, 50),
        function (): array {
            throw new RuntimeException('pool failed');
        },
        function (int|string $id) use (&$probed, &$now): never {
            $probed[] = $id;
            $now += 3.0;

            throw new RuntimeException('timeout');
        },
        20.0,
        3.0,
        function () use (&$now): float {
            return $now;
        }
    );

    assertSame(1, count($probed));
    assertSame(1, $probed[0]);
    assertSame(50, count($responses));
    assertSame(true, $responses[1] instanceof RuntimeException);
    assertSame(49, count(array_filter(
        $responses,
        static fn (mixed $response): bool => $response instanceof HealthProbeDeferred
    )));
    assertSame(HealthProbeDeferred::MESSAGE, $responses[50]->getMessage());
});

test('preserves per-target outcomes when the health pool throws', function (): void {
    $probed = [];

    $responses = HealthPool::collect(
        [11, 22, 33],
        function (): array {
            throw new RuntimeException('pool failed');
        },
        function (int|string $id) use (&$probed): array {
            $probed[] = $id;

            if ($id === 22) {
                throw new RuntimeException('target 22 failed');
            }

            return ['target' => $id];
        }
    );

    assertSame([11, 22, 33], $probed);
    assertSame(['target' => 11], $responses[11]);
    assertSame(true, $responses[22] instanceof RuntimeException);
    assertSame('target 22 failed', $responses[22]->getMessage());
    assertSame(['target' => 33], $responses[33]);
});

test('fills only missing targets after a partial pool response', function (): void {
    $probed = [];

    $responses = HealthPool::collect(
        [11, 22],
        fn (): array => [11 => ['target' => 11]],
        function (int|string $id) use (&$probed): array {
            $probed[] = $id;

            return ['target' => $id];
        }
    );

    assertSame([22], $probed);
    assertSame(['target' => 11], $responses[11]);
    assertSame(['target' => 22], $responses[22]);
});

test('does not probe individually when the pool returns every target', function (): void {
    $probeCalls = 0;

    $responses = HealthPool::collect(
        [11, 22],
        fn (): array => [11 => 'up', 22 => 'down'],
        function () use (&$probeCalls): string {
            $probeCalls++;

            return 'unexpected';
        }
    );

    assertSame(0, $probeCalls);
    assertSame('up', $responses[11]);
    assertSame('down', $responses[22]);
});

test('classifies transport failures as unknown or confirmed down', function (): void {
    $unknown = HealthFailure::classify(new RuntimeException('cURL error 6: Could not resolve host: jellyfin.lan'));
    assertSame('unknown', $unknown['state']);

    $timeout = HealthFailure::classify(new RuntimeException('cURL error 28: Operation timed out after 3000 milliseconds'));
    assertSame('unknown', $timeout['state']);

    $tls = HealthFailure::classify(new RuntimeException('cURL error 60: SSL certificate problem: unable to get local issuer certificate'));
    assertSame('unknown', $tls['state']);

    $refused = HealthFailure::classify(new RuntimeException('cURL error 7: Failed to connect: Connection refused'));
    assertSame('down', $refused['state']);

    $reset = HealthFailure::classify(new RuntimeException('cURL error 56: Recv failure: Connection reset by peer'));
    assertSame('down', $reset['state']);
});

test('uses the underlying curl error context when present', function (): void {
    $previous = new class('transport detail') extends RuntimeException {
        /** @return array{errno: int} */
        public function getHandlerContext(): array
        {
            return ['errno' => 35];
        }
    };

    $failure = HealthFailure::classify(new RuntimeException('opaque transport error', 0, $previous));
    assertSame('unknown', $failure['state']);
});

test('maps explicit curl failures and walks nested context', function (): void {
    assertSame('unknown', HealthFailure::classify(curlFailure(7, 'cURL error 7: Failed to connect'))['state']);

    foreach ([52, 55, 56] as $errno) {
        assertSame('down', HealthFailure::classify(curlFailure($errno))['state']);
    }

    $inner = new class('inner') extends RuntimeException {
        /** @return array{errno: int} */
        public function getHandlerContext(): array
        {
            return ['errno' => 28];
        }
    };

    $middle = new RuntimeException('middle', 0, $inner);
    $outer = new RuntimeException('outer', 0, $middle);

    assertSame('unknown', HealthFailure::classify($outer)['state']);
});

test('falls back to transport messages when curl context is absent', function (): void {
    $send = HealthFailure::classify(new RuntimeException('cURL error 55: Send failure: Broken pipe'));
    assertSame('down', $send['state']);

    $reset = HealthFailure::classify(new RuntimeException('cURL error 56: Recv failure: Connection reset by peer'));
    assertSame('down', $reset['state']);

    $connect = HealthFailure::classify(new RuntimeException('cURL error 7: Failed to connect to example.test'));
    assertSame('unknown', $connect['state']);
});

test('allows a public numeric target', function (): void {
    $target = (new HealthTargetPolicy(false))->resolve('http://93.184.216.34/health', false);

    assertSame('93.184.216.34', $target->ip);
    assertSame(80, $target->port);
    assertSame('93.184.216.34', $target->host);
});

test('supports HTTPS default ports', function (): void {
    $target = (new HealthTargetPolicy(false))->resolve('https://93.184.216.34', false);

    assertSame(443, $target->port);
});

test('blocks loopback, metadata, unspecified, and mapped loopback targets', function (): void {
    $policy = new HealthTargetPolicy(true);

    assertThrows('blocked address', fn () => $policy->resolve('http://127.0.0.1', true));
    assertThrows('blocked address', fn () => $policy->resolve('http://169.254.169.254/latest/meta-data', true));
    assertThrows('blocked address', fn () => $policy->resolve('http://0.0.0.0', true));
    assertThrows('blocked address', fn () => $policy->resolve('http://[::1]', true));
    assertThrows('blocked address', fn () => $policy->resolve('http://[::ffff:127.0.0.1]', true));
});

test('requires both the global and per-entry private opt-in', function (): void {
    assertThrows(
        'disabled by the administrator',
        fn () => (new HealthTargetPolicy(false))->resolve('http://10.0.0.5/health', true)
    );

    assertThrows(
        'not opted in',
        fn () => (new HealthTargetPolicy(true))->resolve('http://10.0.0.5/health', false)
    );

    $target = (new HealthTargetPolicy(true))->resolve('http://10.0.0.5/health', true);
    assertSame('10.0.0.5', $target->ip);

    $target = (new HealthTargetPolicy(true))->resolve('http://[fc00::1]/health', true);
    assertSame('fc00::1', $target->ip);
});

test('rejects non-HTTP schemes, credentials, and malformed URLs', function (): void {
    $policy = new HealthTargetPolicy(false);

    assertThrows('HTTP or HTTPS', fn () => $policy->resolve('ftp://93.184.216.34/health', false));
    assertThrows('credentials', fn () => $policy->resolve('http://user:pass@93.184.216.34/health', false));
    assertThrows('malformed', fn () => $policy->resolve('http:///health', false));
});

if ($failures !== []) {
    fwrite(STDERR, sprintf("\n%d PHP policy test(s) failed.\n", count($failures)));
    exit(1);
}

echo "\nAll PHP policy tests passed.\n";
