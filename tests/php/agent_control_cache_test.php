<?php

declare(strict_types=1);

namespace Pterodactyl\Services\Extensions {
    final class ExtensionSettingsRegistry
    {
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
         * @var list<string>
         */
        public static array $forgotten = [];

        /**
         * @var array<string, true>
         */
        public static array $locks = [];

        public static function get(string $key): mixed
        {
            return self::$values[$key] ?? null;
        }

        public static function put(string $key, mixed $value, mixed $ttl = null): bool
        {
            self::$values[$key] = $value;

            return true;
        }

        public static function forget(string $key): bool
        {
            self::$forgotten[] = $key;
            unset(self::$values[$key]);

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

            return true;
        }

        public function release(): bool
        {
            unset(Cache::$locks[$this->key]);

            return true;
        }
    }
}

namespace Illuminate\Support {
    final class Str
    {
        private static int $counter = 0;

        public static function uuid(): string
        {
            self::$counter++;

            return sprintf('00000000-0000-4000-8000-%012d', self::$counter);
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
            public readonly string $kind = 'agent',
            public readonly ?string $agent_service_id = null,
            public readonly bool $is_visible = true,
        ) {
        }

        public static function query(): FakeServiceQuery
        {
            return new FakeServiceQuery(self::$services);
        }
    }

    final class FakeServiceQuery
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

        public function find(int $id): ?LaunchpadService
        {
            foreach ($this->services as $service) {
                if ($service->id === $id) {
                    return $service;
                }
            }

            return null;
        }
    }

    final class AgentAction
    {
        public const STATE_REQUESTED = 'requested';
        public const STATE_ACCEPTED = 'accepted';
        public const STATE_SUCCEEDED = 'succeeded';
        public const STATE_FAILED = 'failed';
        public const STATE_NOOP = 'noop';
        public const STATE_UNKNOWN = 'unknown';
        public const TERMINAL_STATES = [
            self::STATE_SUCCEEDED,
            self::STATE_FAILED,
            self::STATE_NOOP,
            self::STATE_UNKNOWN,
        ];

        /**
         * @var list<AgentAction>
         */
        public static array $actions = [];

        private static int $nextId = 1;

        public int $id;
        public string $public_id = '';
        public ?int $user_id = null;
        public int $catalog_service_id = 0;
        public string $agent_service_id = '';
        public string $action = '';
        public string $agent_key_id = '';
        public string $idempotency_key = '';
        public string $request_id = '';
        public ?string $claim_token = null;
        public mixed $claim_expires_at = null;
        public mixed $dispatch_started_at = null;
        public ?string $agent_operation_id = null;
        public string $state = self::STATE_REQUESTED;
        public ?int $http_status = null;
        public ?string $error_code = null;
        public ?string $message = null;
        public mixed $acknowledged_at = null;
        public ?int $acknowledged_by = null;
        public mixed $finished_at = null;
        public mixed $created_at = null;
        public mixed $updated_at = null;

        /**
         * @param array<string, mixed> $attributes
         */
        public function __construct(array $attributes = [])
        {
            $this->id = self::$nextId++;

            foreach ($attributes as $key => $value) {
                if (property_exists($this, $key)) {
                    $this->{$key} = $value;
                }
            }

            $this->created_at ??= \now();
        }

        public static function query(): FakeActionQuery
        {
            return new FakeActionQuery(self::$actions);
        }

        public static function reset(): void
        {
            self::$actions = [];
            self::$nextId = 1;
        }

        public function refresh(): self
        {
            return $this;
        }

        public function isTerminal(): bool
        {
            return in_array($this->state, self::TERMINAL_STATES, true);
        }
    }

    final class FakeActionQuery
    {
        /**
         * @param list<AgentAction> $rows
         */
        public function __construct(private array $rows)
        {
        }

        public function where(string $column, mixed $operator, mixed $value = null): self
        {
            $argumentCount = func_num_args();
            if ($argumentCount === 2) {
                $value = $operator;
                $operator = '=';
            }

            $this->rows = array_values(array_filter(
                $this->rows,
                static function (AgentAction $row) use ($column, $operator, $value): bool {
                    if ($operator === '>') {
                        if (is_object($row->{$column}) || is_object($value)) {
                            return true;
                        }

                        return $row->{$column} > $value;
                    }

                    return $row->{$column} === $value;
                }
            ));

            return $this;
        }

        /**
         * @param list<string> $values
         */
        public function whereIn(string $column, array $values): self
        {
            $this->rows = array_values(array_filter(
                $this->rows,
                static fn (AgentAction $row): bool => in_array($row->{$column}, $values, true)
            ));

            return $this;
        }

        public function whereNull(string $column): self
        {
            $this->rows = array_values(array_filter(
                $this->rows,
                static fn (AgentAction $row): bool => $row->{$column} === null
            ));

            return $this;
        }

        public function whereKey(int $id): self
        {
            return $this->where('id', $id);
        }

        public function orderBy(string $column, string $direction = 'asc'): self
        {
            $descending = strtolower($direction) === 'desc';
            usort($this->rows, static fn (AgentAction $left, AgentAction $right): int => $left->{$column} <=> $right->{$column});

            if ($descending) {
                $this->rows = array_reverse($this->rows);
            }

            return $this;
        }

        public function orderByDesc(string $column): self
        {
            return $this->orderBy($column, 'desc');
        }

        public function first(): ?AgentAction
        {
            return $this->rows[0] ?? null;
        }

        public function exists(): bool
        {
            return $this->rows !== [];
        }

        /**
         * @return list<AgentAction>
         */
        public function get(): array
        {
            return $this->rows;
        }

        /**
         * @param array<string, mixed> $values
         */
        public function create(array $values): AgentAction
        {
            $row = new AgentAction($values);
            AgentAction::$actions[] = $row;
            $this->rows[] = $row;

            return $row;
        }

        /**
         * @param array<string, mixed> $values
         */
        public function update(array $values): int
        {
            foreach ($this->rows as $row) {
                foreach ($values as $key => $value) {
                    $row->{$key} = $value;
                }
            }

            return count($this->rows);
        }
    }
}

namespace NuLaunchpad\Services\Agent {
    use Pterodactyl\Services\Extensions\ExtensionSettingsRegistry;

    final class HostAgentConfig
    {
        public bool $enabled = true;
        public bool $controlEnabled = true;
        public string $keyId = 'nlp-test-1';
        public int $controlLeaseMs = 15000;
        public string $caFile = '';

        public static function fromSettings(ExtensionSettingsRegistry $settings): self
        {
            return new self();
        }

        public function curlPin(): ?string
        {
            return null;
        }
    }

    final class CurlAgentTransport
    {
        public function __construct(
            private readonly string $caFile = '',
            private readonly ?string $pin = null,
        ) {
        }
    }

    final class HostAgentClient
    {
        /**
         * @var list<string>
         */
        public array $actions = [];

        public function __construct(
            private readonly HostAgentConfig $config,
            private readonly CurlAgentTransport $transport,
        ) {
        }

        public function start(string $serviceId, string $idempotencyKey, string $requestId): AgentOperation
        {
            $this->actions[] = 'start';

            return $this->completed('start');
        }

        public function stop(string $serviceId, string $idempotencyKey, string $requestId): AgentOperation
        {
            $this->actions[] = 'stop';

            return $this->completed('stop');
        }

        private function completed(string $action): AgentOperation
        {
            return new AgentOperation(
                'op_0123456789abcdefghijklmnopqrstuv',
                'litellm',
                $action,
                'succeeded',
                '2026-11-17T00:00:00Z',
            );
        }
    }

    final class AgentDiscoveryService
    {
        /**
         * @return array{host: array<string, mixed>, services: list<array<string, mixed>>}
         */
        public function discover(HostAgentClient $client): array
        {
            return [
                'host' => [
                    'api_version' => '1.1',
                    'signing_revision' => 2,
                    'agent_version' => '0.1.0',
                    'hostname' => 'mac-mini',
                ],
                'services' => [[
                    'id' => 'litellm',
                    'name' => 'LiteLLM',
                    'kind' => 'launchd',
                    'actions' => ['health', 'start', 'stop'],
                    'state' => 'running',
                    'last_health' => null,
                ]],
            ];
        }
    }
}

namespace {
    require __DIR__.'/../../src/Services/Agent/AgentException.php';
    require __DIR__.'/../../src/Services/Agent/AgentOperation.php';
    require __DIR__.'/../../src/Services/Agent/HostAgentSigner.php';
    require __DIR__.'/../../src/Services/Agent/AgentSnapshotService.php';
    require __DIR__.'/../../src/Services/Agent/AgentControlService.php';

    use Illuminate\Support\Facades\Cache;
    use NuLaunchpad\Models\AgentAction;
    use NuLaunchpad\Models\LaunchpadService;
    use NuLaunchpad\Services\Agent\AgentControlService;
    use Pterodactyl\Services\Extensions\ExtensionSettingsRegistry;

    function now(): object
    {
        return new class {
            public function toAtomString(): string
            {
                return '2026-11-17T00:00:00+00:00';
            }

            public function copy(): self
            {
                return clone $this;
            }

            public function addMilliseconds(int $milliseconds): self
            {
                return $this;
            }

            public function addSeconds(int $seconds): self
            {
                return $this;
            }

            public function lessThanOrEqualTo(object $other): bool
            {
                return false;
            }
        };
    }

    function assertTrue(bool $condition, string $message): void
    {
        if (! $condition) {
            throw new RuntimeException($message);
        }
    }

    $failures = [];

    foreach (['start', 'stop'] as $action) {
        try {
            AgentAction::reset();
            Cache::$values = [];
            Cache::$forgotten = [];
            Cache::$locks = [];
            LaunchpadService::$services = [
                new LaunchpadService(8, 'agent', 'litellm'),
            ];

            $cachedSnapshot = [
                'available' => true,
                'host' => ['hostname' => 'mac-mini'],
                'services' => [
                    'litellm' => [
                        'id' => 'litellm',
                        'state' => 'stopped',
                    ],
                ],
                'message' => null,
                'checked_at' => '2026-11-17T00:00:00+00:00',
            ];
            Cache::$values['nulaunchpad:agent:snapshot'] = $cachedSnapshot;
            assertTrue(
                array_key_exists('nulaunchpad:agent:snapshot', Cache::$values),
                'the test did not seed a cached agent snapshot'
            );

            $result = (new AgentControlService())->request(
                new ExtensionSettingsRegistry(),
                (object) ['id' => 1],
                8,
                $action,
            );

            assertTrue($result['status'] === 202, 'the control request did not return 202');
            assertTrue(
                ($result['operation']['action'] ?? null) === $action,
                'the control request returned the wrong action'
            );
            assertTrue(
                ($result['operation']['state'] ?? null) === 'succeeded',
                'the control operation did not reach the terminal state'
            );
            assertTrue(
                ! array_key_exists('nulaunchpad:agent:snapshot', Cache::$values),
                "the {$action} operation left the cached agent snapshot in place"
            );
            assertTrue(
                in_array('nulaunchpad:agent:snapshot', Cache::$forgotten, true),
                "the {$action} operation did not call forget on the cached agent snapshot"
            );

            echo "ok - {$action} clears the cached agent snapshot\n";
        } catch (Throwable $exception) {
            $failures[] = "{$action}: {$exception->getMessage()}";
            echo "not ok - {$action}: {$exception->getMessage()}\n";
        }
    }

    if ($failures !== []) {
        fwrite(STDERR, "Agent control cache failures:\n- ".implode("\n- ", $failures)."\n");
        exit(1);
    }

    echo "agent control cache: OK\n";
}
