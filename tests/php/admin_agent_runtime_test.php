<?php

declare(strict_types=1);

namespace {
    require_once __DIR__.'/../../src/Services/Agent/AgentSnapshotService.php';
}

namespace Illuminate\Http {
    final class Request
    {
        public function __construct(private readonly ?object $user)
        {
        }

        public function user(): ?object
        {
            return $this->user;
        }
    }

    final class JsonResponse
    {
        /**
         * @param array<string, mixed> $data
         * @param array<string, string> $headers
         */
        public function __construct(
            private readonly array $data,
            private readonly int $status = 200,
            private readonly array $headers = [],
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

        /**
         * @return array<string, string>
         */
        public function getHeaders(): array
        {
            return $this->headers;
        }
    }
}

namespace Pterodactyl\Services\Extensions {
    final class ExtensionSettingsRegistry
    {
        /**
         * @var array<string, mixed>
         */
        public static array $settings = [];

        public function get(string $namespace): object
        {
            return new class {
                public function get(string $key, mixed $default = null): mixed
                {
                    return ExtensionSettingsRegistry::$settings[$key] ?? $default;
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
            public readonly string $label = 'Service',
            public readonly string $kind = 'link',
            public readonly ?string $agent_service_id = null,
            public readonly int $sort_order = 0,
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

        public function orderBy(string $column, string $direction = 'asc'): self
        {
            usort($this->services, static fn (LaunchpadService $left, LaunchpadService $right): int => $left->{$column} <=> $right->{$column});

            return $this;
        }

        /**
         * @return list<LaunchpadService>
         */
        public function get(): array
        {
            return $this->services;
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

        public function __construct(
            public readonly int $catalog_service_id,
            public readonly int $user_id = 1,
            public readonly string $public_id = '5b2f6c1e-3a4d-4e5f-8a7b-1c2d3e4f5a6b',
            public readonly string $action = 'start',
            public readonly string $state = self::STATE_SUCCEEDED,
            public readonly ?string $error_code = null,
            public readonly ?string $message = null,
            public readonly mixed $created_at = null,
            public readonly mixed $finished_at = null,
            public readonly mixed $acknowledged_at = null,
        ) {
        }

        public static function query(): FakeActionQuery
        {
            return new FakeActionQuery(self::$actions);
        }
    }

    final class FakeActionQuery
    {
        /**
         * @param list<AgentAction> $actions
         */
        public function __construct(private array $actions)
        {
        }

        /**
         * @param list<int> $values
         */
        public function whereIn(string $column, array $values): self
        {
            $this->actions = array_values(array_filter(
                $this->actions,
                static fn (AgentAction $action): bool => in_array($action->{$column}, $values, true)
            ));

            return $this;
        }

        public function where(string $column, mixed $value): self
        {
            $this->actions = array_values(array_filter(
                $this->actions,
                static fn (AgentAction $action): bool => $action->{$column} === $value
            ));

            return $this;
        }

        public function orderByDesc(string $column): self
        {
            usort($this->actions, static fn (AgentAction $left, AgentAction $right): int => $right->{$column} <=> $left->{$column});

            return $this;
        }

        /**
         * @return list<AgentAction>
         */
        public function get(): array
        {
            return $this->actions;
        }
    }
}

namespace NuLaunchpad\Services\Agent {
    use Pterodactyl\Services\Extensions\ExtensionSettingsRegistry;

    final class FakeSnapshotService extends AgentSnapshotService
    {
        /**
         * @param array<string, mixed> $value
         */
        public function __construct(private readonly array $value)
        {
        }

        public function snapshot(ExtensionSettingsRegistry $settings): array
        {
            return $this->value;
        }
    }
}

namespace {
    require __DIR__.'/../../src/Services/Agent/AgentException.php';
    require __DIR__.'/../../src/Services/Agent/AgentCatalogPresenter.php';
    require __DIR__.'/../../src/Services/Agent/AgentControlService.php';
    require __DIR__.'/../../src/Services/Agent/AgentOperationLookup.php';
    require_once __DIR__.'/../../src/Services/Agent/AgentSnapshotService.php';
    require __DIR__.'/../../src/Http/Controllers/Admin/AgentRuntimeController.php';

    use NuLaunchpad\Http\Controllers\Admin\AgentRuntimeController;
    use NuLaunchpad\Models\AgentAction;
    use NuLaunchpad\Models\LaunchpadService;
    use NuLaunchpad\Services\Agent\AgentCatalogPresenter;
    use NuLaunchpad\Services\Agent\FakeSnapshotService;
    use Pterodactyl\Services\Extensions\ExtensionSettingsRegistry;

    function now(): object
    {
        return new class {
            public function toAtomString(): string
            {
                return '2026-11-17T00:00:00+00:00';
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

    function assertTrue(bool $condition, string $message): void
    {
        if (! $condition) {
            throw new RuntimeException($message);
        }
    }

    /**
     * @param array<string, mixed> $snapshot
     */
    function runtime(array $snapshot, ?object $user = null): \Illuminate\Http\JsonResponse
    {
        $user ??= new class {
            public bool $root_admin = true;
            public int $id = 1;
        };

        return (new AgentRuntimeController())(
            new \Illuminate\Http\Request($user),
            new ExtensionSettingsRegistry(),
            new FakeSnapshotService($snapshot),
            new AgentCatalogPresenter(),
        );
    }

    /**
     * @param list<array<string, mixed>> $services
     * @param array<string, mixed> $overrides
     * @return array<string, mixed>
     */
    function snapshot(array $services = [], array $overrides = []): array
    {
        return array_replace([
            'available' => true,
            'host' => [
                'api_version' => '1.1',
                'agent_version' => '0.1.0',
                'hostname' => 'mac-mini',
            ],
            'services' => $services,
            'message' => null,
            'checked_at' => '2026-11-17T00:00:00+00:00',
        ], $overrides);
    }

    /**
     * @param array<string, mixed> $data
     * @return array<string, mixed>
     */
    function serviceRow(array $data, int $id = 8): array
    {
        foreach ($data['services'] as $row) {
            if (($row['id'] ?? null) === $id) {
                return $row;
            }
        }

        throw new RuntimeException('runtime service row not found');
    }

    test('non-root users receive a 403 without runtime data', function (): void {
        ExtensionSettingsRegistry::$settings = ['agent_control_enabled' => true];
        LaunchpadService::$services = [
            new LaunchpadService(8, 'LiteLLM', 'agent', 'litellm'),
        ];

        $response = runtime(snapshot([
            'litellm' => [
                'id' => 'litellm',
                'name' => 'LiteLLM',
                'kind' => 'launchd',
                'actions' => ['health', 'start', 'stop'],
                'state' => 'running',
                'last_health' => null,
            ],
        ]), new class {
            public bool $root_admin = false;
            public int $id = 2;
        });

        assertSame(403, $response->getStatusCode());
        assertSame(false, isset($response->getData(true)['services']));
    });

    test('root admin receives running state, advertised actions, latest operation, and raw values are absent', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'agent_enabled' => true,
            'agent_control_enabled' => true,
            'agent_base_url' => 'https://secret-agent.example.test',
            'agent_key_secret' => 'super-secret-value',
        ];
        LaunchpadService::$services = [
            new LaunchpadService(8, 'LiteLLM', 'agent', 'litellm'),
        ];
        AgentAction::$actions = [
            new AgentAction(8, public_id: 'operation-1', action: 'start', state: 'succeeded'),
        ];

        $response = runtime(snapshot([
            'litellm' => [
                'id' => 'litellm',
                'name' => 'LiteLLM',
                'kind' => 'launchd',
                'actions' => ['health', 'start', 'stop'],
                'state' => 'running',
                'last_health' => [
                    'state' => 'up',
                    'http_status' => 200,
                    'latency_ms' => 12,
                    'checked_at' => '2026-11-17T00:00:00+00:00',
                    'message' => null,
                ],
            ],
        ]));
        $data = $response->getData(true);
        $row = serviceRow($data);
        $body = json_encode($data, JSON_THROW_ON_ERROR);

        assertSame(200, $response->getStatusCode());
        assertSame(true, $data['host']['available']);
        assertSame(true, $data['host']['enabled']);
        assertSame('mac-mini', $data['host']['hostname']);
        assertSame('running', $row['agent_state']);
        assertSame(['health', 'start', 'stop'], $row['agent_actions']);
        assertSame(true, $row['can_control']);
        assertSame(null, $row['control_unavailable_reason']);
        assertSame('operation-1', $row['agent_operation']['id']);
        assertSame('no-store, private', $response->getHeaders()['Cache-Control'] ?? null);
        assertTrue(! str_contains($body, 'secret-agent.example.test'), 'agent base URL leaked');
        assertTrue(! str_contains($body, 'super-secret-value'), 'agent secret leaked');
        assertTrue(! str_contains($body, 'plist'), 'plist path leaked');
    });

    test('control disabled and missing control actions produce safe read-only reasons', function (): void {
        ExtensionSettingsRegistry::$settings = ['agent_control_enabled' => false];
        LaunchpadService::$services = [
            new LaunchpadService(8, 'LiteLLM', 'agent', 'litellm'),
        ];

        $disabled = serviceRow(runtime(snapshot([
            'litellm' => [
                'id' => 'litellm',
                'name' => 'LiteLLM',
                'kind' => 'launchd',
                'actions' => ['health', 'start', 'stop'],
                'state' => 'running',
                'last_health' => null,
            ],
        ]))->getData(true));
        assertSame(false, $disabled['can_control']);
        assertSame('control_disabled', $disabled['control_unavailable_reason']);

        ExtensionSettingsRegistry::$settings = ['agent_control_enabled' => true];
        $healthOnly = serviceRow(runtime(snapshot([
            'litellm' => [
                'id' => 'litellm',
                'name' => 'LiteLLM',
                'kind' => 'launchd',
                'actions' => ['health'],
                'state' => 'running',
                'last_health' => null,
            ],
        ]))->getData(true));
        assertSame(false, $healthOnly['can_control']);
        assertSame('actions_not_advertised', $healthOnly['control_unavailable_reason']);
    });

    test('non-launchd mappings are read-only', function (): void {
        ExtensionSettingsRegistry::$settings = ['agent_control_enabled' => true];
        LaunchpadService::$services = [
            new LaunchpadService(8, 'LiteLLM', 'agent', 'litellm'),
        ];

        $row = serviceRow(runtime(snapshot([
            'litellm' => [
                'id' => 'litellm',
                'name' => 'LiteLLM',
                'kind' => 'http',
                'actions' => ['health'],
                'state' => 'running',
                'last_health' => null,
            ],
        ]))->getData(true));

        assertSame(false, $row['can_control']);
        assertSame('not_launchd', $row['control_unavailable_reason']);
    });

    test('hidden services stay read-only for a root administrator', function (): void {
        ExtensionSettingsRegistry::$settings = ['agent_control_enabled' => true];
        LaunchpadService::$services = [
            new LaunchpadService(8, 'LiteLLM', 'agent', 'litellm', 0, false),
        ];

        $row = serviceRow(runtime(snapshot([
            'litellm' => [
                'id' => 'litellm',
                'name' => 'LiteLLM',
                'kind' => 'launchd',
                'actions' => ['health', 'start', 'stop'],
                'state' => 'running',
                'last_health' => null,
            ],
        ]))->getData(true));

        assertSame(false, $row['can_control']);
        assertSame('service_hidden', $row['control_unavailable_reason']);
    });

    test('an unavailable host agent leaves the catalog row visible with a reason', function (): void {
        ExtensionSettingsRegistry::$settings = ['agent_control_enabled' => true];
        LaunchpadService::$services = [
            new LaunchpadService(8, 'LiteLLM', 'agent', 'litellm'),
        ];

        $response = runtime(snapshot([], [
            'available' => false,
            'host' => null,
            'message' => 'The host agent could not be reached.',
        ]));
        $data = $response->getData(true);
        $row = serviceRow($data);

        assertSame(200, $response->getStatusCode());
        assertSame(false, $data['host']['available']);
        assertSame(false, $data['host']['enabled']);
        assertSame('The host agent could not be reached.', $data['host']['message']);
        assertSame(8, $row['id']);
        assertSame('unknown', $row['agent_state']);
        assertSame(false, $row['can_control']);
        assertSame('agent_unavailable', $row['control_unavailable_reason']);
    });

    if ($failures !== []) {
        fwrite(STDERR, sprintf("\n%d admin agent runtime test(s) failed.\n", count($failures)));
        exit(1);
    }

    echo "\nAll admin agent runtime tests passed.\n";
}
