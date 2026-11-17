<?php

declare(strict_types=1);

namespace Illuminate\Http {
    final class Request
    {
    }

    final class JsonResponse
    {
        /**
         * @param array<string, mixed> $data
         */
        public function __construct(
            private readonly array $data,
            private readonly int $status = 200
        ) {
        }

        /**
         * @return array<string, mixed>
         */
        public function getData(bool $assoc = false): array
        {
            return $this->data;
        }

        public function getStatusCode(): int
        {
            return $this->status;
        }
    }
}

namespace GuzzleHttp\Handler {
    final class CurlHandler
    {
    }
}

namespace Illuminate\Http\Client {
    final class Pool
    {
    }

    final class Response
    {
    }
}

namespace Pterodactyl\Models {
    final class Server
    {
    }
}

namespace Pterodactyl\Services\Extensions {
    final class ExtensionSettingsRegistry
    {
        public function get(string $namespace): object
        {
            return new class {
                public function get(string $key, mixed $default = null): mixed
                {
                    return [
                        'health_timeout_ms' => 3000,
                        'health_cache_seconds' => 30,
                        'allow_private_targets' => false,
                        'refresh_seconds' => 30,
                    ][$key] ?? $default;
                }
            };
        }
    }
}

namespace NuLaunchpad\Models {
    final class LaunchpadService
    {
        /**
         * @var list<LaunchpadService>
         */
        public static array $services = [];

        public function __construct(
            public readonly int $id,
            public readonly ?string $health_url = null,
            public readonly string $kind = 'link',
            public readonly bool $is_visible = true,
            public readonly int $sort_order = 0,
            public readonly ?int $health_expected_status = null,
            public readonly bool $allow_private = false,
            public readonly mixed $updated_at = null,
            public readonly ?string $agent_service_id = null
        ) {
        }

        public static function query(): FakeQuery
        {
            return new FakeQuery(self::$services);
        }
    }

    final class FakeQuery
    {
        /**
         * @param list<LaunchpadService> $services
         */
        public function __construct(private array $services)
        {
        }

        public function visible(): self
        {
            $this->services = array_values(array_filter(
                $this->services,
                static fn (LaunchpadService $service): bool => $service->is_visible
            ));

            return $this;
        }

        public function where(string $column, mixed $value): self
        {
            $this->services = array_values(array_filter(
                $this->services,
                static fn (LaunchpadService $service): bool => $service->{$column} === $value
            ));

            return $this;
        }

        public function whereNotNull(string $column): self
        {
            $this->services = array_values(array_filter(
                $this->services,
                static fn (LaunchpadService $service): bool => $service->{$column} !== null
            ));

            return $this;
        }

        /**
         * @var list<array{0: string, 1: string}>
         */
        private array $orders = [];

        public function orderBy(string $column, string $direction = 'asc'): self
        {
            $this->orders[] = [$column, strtolower($direction)];

            return $this;
        }

        /**
         * @return list<LaunchpadService>
         */
        public function get(): array
        {
            $services = $this->services;
            $orders = $this->orders;

            usort($services, static function (LaunchpadService $left, LaunchpadService $right) use ($orders): int {
                foreach ($orders as [$column, $direction]) {
                    $comparison = $left->{$column} <=> $right->{$column};

                    if ($comparison !== 0) {
                        return $direction === 'desc' ? -$comparison : $comparison;
                    }
                }

                return 0;
            });

            return $services;
        }
    }
}

namespace Illuminate\Support\Facades {
    final class Cache
    {
        /**
         * @var array<string, mixed>
         */
        public static array $values = [];

        /**
         * @var array<string, true>
         */
        public static array $locks = [];

        /**
         * @var null|callable(): void
         */
        public static $afterLockAcquired = null;

        public static function get(string $key): mixed
        {
            return self::$values[$key] ?? null;
        }

        public static function put(string $key, mixed $value, mixed $ttl = null): bool
        {
            self::$values[$key] = $value;

            return true;
        }

        public static function forever(string $key, mixed $value): bool
        {
            self::$values[$key] = $value;

            return true;
        }

        public static function lock(string $key, int $seconds): FakeLock
        {
            return new FakeLock($key);
        }
    }

    final class FakeLock
    {
        public function __construct(private readonly string $key)
        {
        }

        public function get(): bool
        {
            if (isset(Cache::$locks[$this->key])) {
                return false;
            }

            Cache::$locks[$this->key] = true;

            if (Cache::$afterLockAcquired !== null) {
                $callback = Cache::$afterLockAcquired;
                Cache::$afterLockAcquired = null;
                $callback();
            }

            return true;
        }

        public function release(): bool
        {
            unset(Cache::$locks[$this->key]);

            return true;
        }
    }

    final class Http
    {
        public static function __callStatic(string $method, array $arguments): never
        {
            throw new \RuntimeException('The controller health test must not make HTTP requests.');
        }
    }
}

namespace {
    require __DIR__.'/../../src/Services/HealthBatch.php';
    require __DIR__.'/../../src/Services/HealthFailure.php';
    require __DIR__.'/../../src/Services/HealthProbeDeferred.php';
    require __DIR__.'/../../src/Services/HealthPool.php';
    require __DIR__.'/../../src/Services/HealthResultSet.php';
    require __DIR__.'/../../src/Services/HealthStatus.php';
    require __DIR__.'/../../src/Services/HealthTarget.php';
    require __DIR__.'/../../src/Services/HealthTargetPolicy.php';
    require __DIR__.'/../../src/Services/HealthTransport.php';
    require __DIR__.'/../../src/Services/HealthChecker.php';
    require __DIR__.'/../../src/Services/Agent/AgentHealthService.php';
    require __DIR__.'/../../src/Http/Controllers/LaunchpadController.php';

    function now(): object
    {
        return new class {
            public function toAtomString(): string
            {
                return '2026-11-15T00:00:00+00:00';
            }

            public function addSeconds(int $seconds): self
            {
                return $this;
            }
        };
    }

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
            throw new RuntimeException(sprintf(
                'expected %s, got %s',
                var_export($expected, true),
                var_export($actual, true)
            ));
        }
    }

    test('controller returns 50 checked results plus one explicit unknown for 51 visible health services', function (): void {
        \Illuminate\Support\Facades\Cache::$values = [];
        \Illuminate\Support\Facades\Cache::$locks = [];
        $checkedAt = '2026-11-15T00:00:00+00:00';
        $cached = [];
        $services = [];

        for ($id = 1; $id <= 51; $id++) {
            $services[] = new \NuLaunchpad\Models\LaunchpadService(
                id: $id,
                health_url: 'http://93.184.216.34/health',
                sort_order: $id,
            );

            if ($id <= 50) {
                $cached[$id] = [
                    'state' => 'up',
                    'http_status' => 200,
                    'latency_ms' => $id,
                    'checked_at' => $checkedAt,
                    'message' => null,
                ];
                \Illuminate\Support\Facades\Cache::$values["nulaunchpad:health:{$id}:0:0"] = $cached[$id];
            }
        }

        \NuLaunchpad\Models\LaunchpadService::$services = $services;

        $response = (new \NuLaunchpad\Http\Controllers\LaunchpadController())->health(
            new \NuLaunchpad\Services\HealthChecker(
                new \Pterodactyl\Services\Extensions\ExtensionSettingsRegistry()
            ),
            new \Pterodactyl\Services\Extensions\ExtensionSettingsRegistry()
        );
        $health = $response->getData(true)['health'] ?? null;

        assertSame(51, count($health));
        assertSame(range(1, 51), array_keys($health));

        foreach ($cached as $id => $result) {
            assertSame($result, $health[$id]);
        }

        assertSame('unknown', $health[51]['state']);
        assertSame(null, $health[51]['http_status']);
        assertSame(null, $health[51]['latency_ms']);
        assertSame($checkedAt, $health[51]['checked_at']);
        assertSame(
            'This service was not checked because the 50-service health refresh limit was reached.',
            $health[51]['message']
        );
    });

    test('controller rotates health refresh so the 51st service is checked on the next refresh', function (): void {
        \Illuminate\Support\Facades\Cache::$values = [];
        \Illuminate\Support\Facades\Cache::$locks = [];
        $checkedAt = '2026-11-15T00:00:00+00:00';
        $cached = [];
        $services = [];

        for ($id = 1; $id <= 51; $id++) {
            $services[] = new \NuLaunchpad\Models\LaunchpadService(
                id: $id,
                health_url: 'http://93.184.216.34/health',
                sort_order: $id,
            );
            $cached[$id] = [
                'state' => $id === 51 ? 'degraded' : 'up',
                'http_status' => $id === 51 ? 302 : 200,
                'latency_ms' => $id,
                'checked_at' => $checkedAt,
                'message' => null,
            ];
            \Illuminate\Support\Facades\Cache::$values["nulaunchpad:health:{$id}:0:0"] = $cached[$id];
        }

        \NuLaunchpad\Models\LaunchpadService::$services = $services;

        $controller = new \NuLaunchpad\Http\Controllers\LaunchpadController();
        $checker = new \NuLaunchpad\Services\HealthChecker(
            new \Pterodactyl\Services\Extensions\ExtensionSettingsRegistry()
        );

        $first = $controller->health($checker, new \Pterodactyl\Services\Extensions\ExtensionSettingsRegistry())->getData(true)['health'];
        assertSame('unknown', $first[51]['state']);

        $second = $controller->health($checker, new \Pterodactyl\Services\Extensions\ExtensionSettingsRegistry())->getData(true)['health'];
        assertSame($cached[51], $second[51]);
        assertSame('unknown', $second[50]['state']);

        $third = $controller->health($checker, new \Pterodactyl\Services\Extensions\ExtensionSettingsRegistry())->getData(true)['health'];
        assertSame($cached[50], $third[50]);
        assertSame($cached[51], $third[51]);
        assertSame(range(1, 51), array_keys($third));
    });

    test('controller reads the rotation cursor only after acquiring the refresh lock', function (): void {
        \Illuminate\Support\Facades\Cache::$values = [];
        \Illuminate\Support\Facades\Cache::$locks = [];
        \Illuminate\Support\Facades\Cache::$afterLockAcquired = null;
        $checkedAt = '2026-11-15T00:00:00+00:00';
        $cached = [
            'state' => 'up',
            'http_status' => 200,
            'latency_ms' => 1,
            'checked_at' => $checkedAt,
            'message' => null,
        ];
        $services = [];

        for ($id = 1; $id <= 51; $id++) {
            $services[] = new \NuLaunchpad\Models\LaunchpadService(
                id: $id,
                health_url: 'http://93.184.216.34/health',
                sort_order: $id,
            );
            \Illuminate\Support\Facades\Cache::$values["nulaunchpad:health:{$id}:0:0"] = $cached;
        }

        \NuLaunchpad\Models\LaunchpadService::$services = $services;
        $controller = new \NuLaunchpad\Http\Controllers\LaunchpadController();
        $checker = new \NuLaunchpad\Services\HealthChecker(
            new \Pterodactyl\Services\Extensions\ExtensionSettingsRegistry()
        );

        // Simulate a delayed request: another refresh has already advanced the
        // cursor by the time this request acquires the lock. A pre-lock
        // selection would replay 1-50; the current code must select from 50.
        \Illuminate\Support\Facades\Cache::$afterLockAcquired = static function (): void {
            \Illuminate\Support\Facades\Cache::$values['nulaunchpad:health:cursor'] = 50;
        };

        $health = $controller->health($checker, new \Pterodactyl\Services\Extensions\ExtensionSettingsRegistry())->getData(true)['health'];

        assertSame($cached, $health[51]);
        assertSame('unknown', $health[50]['state']);
        assertSame(49, \Illuminate\Support\Facades\Cache::$values['nulaunchpad:health:cursor']);
    });

    test('controller serves the last probe snapshot while another refresh holds the lock', function (): void {
        \Illuminate\Support\Facades\Cache::$values = [];
        \Illuminate\Support\Facades\Cache::$locks = [];
        $checkedAt = '2026-11-15T00:00:00+00:00';
        $services = [];

        for ($id = 1; $id <= 51; $id++) {
            $services[] = new \NuLaunchpad\Models\LaunchpadService(
                id: $id,
                health_url: 'http://93.184.216.34/health',
                sort_order: $id,
            );

            if ($id <= 50) {
                \Illuminate\Support\Facades\Cache::$values["nulaunchpad:health:{$id}:0:0"] = [
                    'state' => 'up',
                    'http_status' => 200,
                    'latency_ms' => $id,
                    'checked_at' => $checkedAt,
                    'message' => null,
                ];
            }
        }

        \NuLaunchpad\Models\LaunchpadService::$services = $services;
        $controller = new \NuLaunchpad\Http\Controllers\LaunchpadController();
        $checker = new \NuLaunchpad\Services\HealthChecker(
            new \Pterodactyl\Services\Extensions\ExtensionSettingsRegistry()
        );

        $first = $controller->health($checker, new \Pterodactyl\Services\Extensions\ExtensionSettingsRegistry())->getData(true);

        // Change a per-target cache entry; a stale response must still come
        // from the last probe snapshot, not a new probe or the changed cache.
        \Illuminate\Support\Facades\Cache::$values['nulaunchpad:health:49:0:0'] = [
            'state' => 'down',
            'http_status' => 503,
            'latency_ms' => 99,
            'checked_at' => $checkedAt,
            'message' => 'changed',
        ];

        $lock = \Illuminate\Support\Facades\Cache::lock('nulaunchpad:health:refresh-lock', 30);
        assertSame(true, $lock->get());

        $stale = $controller->health($checker, new \Pterodactyl\Services\Extensions\ExtensionSettingsRegistry())->getData(true);

        assertSame($first['checked_at'], $stale['checked_at']);

        for ($id = 1; $id <= 49; $id++) {
            assertSame($first['health'][$id], $stale['health'][$id]);
        }

        // The cursor rotated to 50 before the stale request. Service 50 is now
        // cap-omitted, and service 51 was missing from the snapshot batch.
        assertSame('unknown', $stale['health'][50]['state']);
        assertSame(
            'This service was not checked because the 50-service health refresh limit was reached.',
            $stale['health'][50]['message']
        );
        assertSame('unknown', $stale['health'][51]['state']);
        assertSame('The health refresh is already in progress.', $stale['health'][51]['message']);

        $lock->release();
    });

    test('controller stores probe results and recomputes cap omissions during a stale rotation', function (): void {
        \Illuminate\Support\Facades\Cache::$values = [];
        \Illuminate\Support\Facades\Cache::$locks = [];
        $checkedAt = '2026-11-15T00:00:00+00:00';
        $cached = [];
        $services = [];

        for ($id = 1; $id <= 51; $id++) {
            $services[] = new \NuLaunchpad\Models\LaunchpadService(
                id: $id,
                health_url: 'http://93.184.216.34/health',
                sort_order: $id,
            );
            $cached[$id] = [
                'state' => 'up',
                'http_status' => 200,
                'latency_ms' => $id,
                'checked_at' => $checkedAt,
                'message' => null,
            ];
            \Illuminate\Support\Facades\Cache::$values["nulaunchpad:health:{$id}:0:0"] = $cached[$id];
        }

        \NuLaunchpad\Models\LaunchpadService::$services = $services;
        $controller = new \NuLaunchpad\Http\Controllers\LaunchpadController();
        $checker = new \NuLaunchpad\Services\HealthChecker(
            new \Pterodactyl\Services\Extensions\ExtensionSettingsRegistry()
        );

        $controller->health($checker, new \Pterodactyl\Services\Extensions\ExtensionSettingsRegistry());
        $second = $controller->health($checker, new \Pterodactyl\Services\Extensions\ExtensionSettingsRegistry())->getData(true);
        $snapshot = \Illuminate\Support\Facades\Cache::$values['nulaunchpad:health:snapshot'];

        // The second batch checks 51 and 1-49. Its cap result for 50 is a
        // response placeholder, not a probe result, so the snapshot omits it.
        assertSame(50, count($snapshot['health']));
        assertSame(false, isset($snapshot['health'][50]));
        assertSame('unknown', $second['health'][50]['state']);

        $lock = \Illuminate\Support\Facades\Cache::lock('nulaunchpad:health:refresh-lock', 30);
        assertSame(true, $lock->get());

        $stale = $controller->health($checker, new \Pterodactyl\Services\Extensions\ExtensionSettingsRegistry())->getData(true);

        assertSame(range(1, 51), array_keys($stale['health']));
        assertSame($second['checked_at'], $stale['checked_at']);
        assertSame($cached[51], $stale['health'][51]);
        assertSame($cached[1], $stale['health'][1]);

        // The current rotation checks 50 and omits 49. The snapshot has a
        // real result for 49, but the current cap must still win.
        assertSame('unknown', $stale['health'][49]['state']);
        assertSame(
            'This service was not checked because the 50-service health refresh limit was reached.',
            $stale['health'][49]['message']
        );

        // 50 was omitted by the snapshot batch, so the stale response has no
        // result for it and reports that the refresh is in progress.
        assertSame('unknown', $stale['health'][50]['state']);
        assertSame('The health refresh is already in progress.', $stale['health'][50]['message']);

        $lock->release();
    });

    test('controller returns an explicit unknown for an agent service while the agent is disabled', function (): void {
        \Illuminate\Support\Facades\Cache::$values = [];
        \Illuminate\Support\Facades\Cache::$locks = [];
        \NuLaunchpad\Models\LaunchpadService::$services = [
            new \NuLaunchpad\Models\LaunchpadService(
                id: 90,
                kind: 'agent',
                sort_order: 1,
                agent_service_id: 'llm',
            ),
        ];

        $settings = new \Pterodactyl\Services\Extensions\ExtensionSettingsRegistry();
        $response = (new \NuLaunchpad\Http\Controllers\LaunchpadController())->health(
            new \NuLaunchpad\Services\HealthChecker($settings),
            $settings
        );
        $health = $response->getData(true)['health'] ?? null;

        assertSame([90], array_keys($health));
        assertSame('unknown', $health[90]['state']);
        assertSame(null, $health[90]['http_status']);
        assertSame('The host agent is disabled or unavailable.', $health[90]['message']);
        assertSame('2026-11-15T00:00:00+00:00', $health[90]['checked_at']);
    });

    test('controller returns per-target cached results when the lock is held before any snapshot exists', function (): void {
        \Illuminate\Support\Facades\Cache::$values = [];
        \Illuminate\Support\Facades\Cache::$locks = [];
        $checkedAt = '2026-11-15T00:00:00+00:00';
        $cached = [];
        $services = [];

        for ($id = 1; $id <= 51; $id++) {
            $services[] = new \NuLaunchpad\Models\LaunchpadService(
                id: $id,
                health_url: 'http://93.184.216.34/health',
                sort_order: $id,
            );

            if ($id <= 49) {
                $cached[$id] = [
                    'state' => 'up',
                    'http_status' => 200,
                    'latency_ms' => $id,
                    'checked_at' => $checkedAt,
                    'message' => null,
                ];
                \Illuminate\Support\Facades\Cache::$values["nulaunchpad:health:{$id}:0:0"] = $cached[$id];
            }
        }

        \NuLaunchpad\Models\LaunchpadService::$services = $services;
        $controller = new \NuLaunchpad\Http\Controllers\LaunchpadController();
        $checker = new \NuLaunchpad\Services\HealthChecker(
            new \Pterodactyl\Services\Extensions\ExtensionSettingsRegistry()
        );

        $lock = \Illuminate\Support\Facades\Cache::lock('nulaunchpad:health:refresh-lock', 30);
        assertSame(true, $lock->get());

        $health = $controller->health($checker, new \Pterodactyl\Services\Extensions\ExtensionSettingsRegistry())->getData(true)['health'];

        assertSame(range(1, 51), array_keys($health));

        foreach ($cached as $id => $result) {
            assertSame($result, $health[$id]);
        }

        assertSame('unknown', $health[50]['state']);
        assertSame('The health refresh is already in progress.', $health[50]['message']);
        assertSame('unknown', $health[51]['state']);
        assertSame(
            'This service was not checked because the 50-service health refresh limit was reached.',
            $health[51]['message']
        );

        $lock->release();
    });

    if ($failures !== []) {
        fwrite(STDERR, sprintf("\n%d controller health test(s) failed.\n", count($failures)));
        exit(1);
    }

    echo "\nAll controller health tests passed.\n";
}
