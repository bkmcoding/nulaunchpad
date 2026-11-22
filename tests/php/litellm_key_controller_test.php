<?php

declare(strict_types=1);

namespace Illuminate\Support\Facades {
    final class Crypt
    {
        public static function encryptString(string $value): string
        {
            return 'test-cipher:'.base64_encode(strrev($value));
        }

        public static function decryptString(string $value): string
        {
            if (! str_starts_with($value, 'test-cipher:')) {
                throw new \RuntimeException('invalid ciphertext');
            }

            return strrev((string) base64_decode(substr($value, strlen('test-cipher:')), true));
        }
    }
}

namespace Illuminate\Http {
    final class Request
    {
        /** @param array<string, mixed> $data */
        public function __construct(
            private readonly object $user,
            private readonly array $data = [],
        ) {
        }

        public function user(): object
        {
            return $this->user;
        }

        /**
         * @param array<string, mixed> $rules
         * @return array<string, mixed>
         */
        public function validate(array $rules): array
        {
            return $this->data;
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
        /** @var array<string, mixed> */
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
        public function __construct(
            public int $id = 8,
            public ?string $api_key_ciphertext = null,
            public string $kind = 'agent',
            public ?string $agent_service_id = 'litellm',
        ) {
        }
    }

    final class KeyCollection
    {
        /** @param list<mixed> $items */
        public function __construct(private array $items)
        {
        }

        public function map(callable $callback): self
        {
            return new self(array_map($callback, $this->items));
        }

        public function values(): self
        {
            return new self(array_values($this->items));
        }

        /** @return list<mixed> */
        public function all(): array
        {
            return $this->items;
        }
    }

    final class KeyQuery
    {
        /** @param list<LiteLlmAccessKey> $rows */
        public function __construct(private array $rows)
        {
        }

        public function where(string $column, mixed $operatorOrValue, mixed $value = null): self
        {
            if (func_num_args() === 3) {
                $operator = strtolower((string) $operatorOrValue);
                $this->rows = array_values(array_filter(
                    $this->rows,
                    static function (LiteLlmAccessKey $row) use ($column, $operator, $value): bool {
                        $actual = $row->{$column} ?? null;

                        if ($operator === 'like') {
                            return is_string($actual)
                                && str_starts_with($actual, rtrim((string) $value, '%'));
                        }

                        return $actual === $value;
                    },
                ));

                return $this;
            }

            $this->rows = array_values(array_filter(
                $this->rows,
                static fn (LiteLlmAccessKey $row): bool => ($row->{$column} ?? null) === $operatorOrValue,
            ));

            return $this;
        }

        public function orderByDesc(string $column): self
        {
            return $this;
        }

        public function get(): KeyCollection
        {
            return new KeyCollection($this->rows);
        }

        public function first(): ?LiteLlmAccessKey
        {
            return $this->rows[0] ?? null;
        }

        /** @param array<string, mixed> $data */
        public function create(array $data): LiteLlmAccessKey
        {
            return LiteLlmAccessKey::record($data);
        }
    }

    final class LiteLlmAccessKey
    {
        /** @var list<self> */
        public static array $rows = [];

        private static int $nextId = 1;

        public ?int $id = null;
        public ?int $service_id = null;
        public ?string $key_alias = null;
        public ?string $label = null;
        /** @var list<string> */
        public array $models = [];
        public mixed $max_budget = null;
        public ?string $duration = null;
        public mixed $expires_at = null;
        public mixed $created_at = null;
        public mixed $created_by = null;
        public mixed $revoked_at = null;

        /** @param array<string, mixed> $data */
        public function __construct(array $data = [])
        {
            foreach ($data as $key => $value) {
                if (property_exists($this, $key)) {
                    $this->{$key} = $value;
                }
            }
        }

        public static function query(): KeyQuery
        {
            return new KeyQuery(self::$rows);
        }

        /** @param array<string, mixed> $data */
        public static function record(array $data): self
        {
            $key = new self($data);
            $key->id = self::$nextId++;
            $key->created_at ??= gmdate(DATE_ATOM);

            self::$rows[] = $key;

            return $key;
        }

        /** @param array<string, mixed> $data */
        public function forceFill(array $data): self
        {
            foreach ($data as $key => $value) {
                if (property_exists($this, $key)) {
                    $this->{$key} = $value;
                }
            }

            return $this;
        }

        public function save(): bool
        {
            return true;
        }

        public static function reset(): void
        {
            self::$rows = [];
            self::$nextId = 1;
        }
    }
}

namespace {
    require __DIR__.'/../../src/Services/ApiKeyVault.php';
    require __DIR__.'/../../src/Services/LiteLlm/LiteLlmResponse.php';
    require __DIR__.'/../../src/Services/LiteLlm/LiteLlmTransport.php';
    require __DIR__.'/../../src/Services/LiteLlm/LiteLlmKeyException.php';
    require __DIR__.'/../../src/Services/LiteLlm/HttpUrl.php';
    require __DIR__.'/../../src/Services/LiteLlm/LiteLlmGatewayService.php';
    require __DIR__.'/../../src/Services/LiteLlm/LiteLlmKeyService.php';
    require __DIR__.'/../../src/Http/Controllers/Admin/LiteLlmKeyController.php';

    use Illuminate\Http\JsonResponse;
    use Illuminate\Http\Request;
    use Illuminate\Support\Facades\Crypt;
    use NuLaunchpad\Http\Controllers\Admin\LiteLlmKeyController;
    use NuLaunchpad\Models\LaunchpadService;
    use NuLaunchpad\Models\LiteLlmAccessKey;
    use NuLaunchpad\Services\LiteLlm\LiteLlmGatewayService;
    use NuLaunchpad\Services\LiteLlm\LiteLlmKeyService;
    use NuLaunchpad\Services\LiteLlm\LiteLlmResponse;
    use NuLaunchpad\Services\LiteLlm\LiteLlmTransport;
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

    final class FakeLiteLlmTransport implements LiteLlmTransport
    {
        /** @var list<array{key: string, method: string, path: string, payload: array<string, mixed>|null}> */
        public array $calls = [];

        /** @var list<LiteLlmResponse> */
        public array $responses = [];

        public function getModels(string $baseUrl, string $apiKey): LiteLlmResponse
        {
            return $this->request('GET', $baseUrl, '/v1/models', $apiKey);
        }

        public function chatCompletion(
            string $baseUrl,
            ?string $apiKey,
            array $payload,
            int $timeoutMs = 20000,
        ): LiteLlmResponse {
            return $this->request('POST', $baseUrl, '/v1/chat/completions', $apiKey ?? '', $payload);
        }

        public function request(
            string $method,
            string $baseUrl,
            string $path,
            string $apiKey,
            ?array $payload = null,
        ): LiteLlmResponse {
            $this->calls[] = [
                'key' => $apiKey,
                'method' => $method,
                'path' => $path,
                'payload' => $payload,
            ];

            return array_shift($this->responses) ?? new LiteLlmResponse(0, '', 0, 'transport_error');
        }
    }

    $failures = [];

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

    function assertSame(mixed $expected, mixed $actual, string $message = ''): void
    {
        if ($expected !== $actual) {
            throw new RuntimeException(sprintf(
                'expected %s, got %s%s',
                var_export($expected, true),
                var_export($actual, true),
                $message === '' ? '' : ' ('.$message.')',
            ));
        }
    }

    function assertTrue(bool $condition, string $message): void
    {
        if (! $condition) {
            throw new RuntimeException($message);
        }
    }

    function assertError(JsonResponse $response, int $status, string $code, string $context = ''): void
    {
        assertSame($status, $response->getStatusCode(), $context);
        assertSame($code, $response->getData(true)['error']['code'] ?? null, $context);
        assertSame('no-store, private', $response->getHeaders()['Cache-Control'] ?? null, $context);
    }

    function assertNoStore(JsonResponse $response, string $context = ''): void
    {
        assertSame('no-store, private', $response->getHeaders()['Cache-Control'] ?? null, $context);
    }

    function assertNotContains(string $needle, mixed $value, string $message): void
    {
        assertTrue(
            ! str_contains(json_encode($value, JSON_THROW_ON_ERROR), $needle),
            $message,
        );
    }

    function resetState(): void
    {
        ExtensionSettingsRegistry::$settings = [
            'litellm_base_url' => 'http://host.docker.internal:4000',
            'litellm_management_key' => 'sk-management-secret',
        ];
        LiteLlmAccessKey::reset();
    }

    function settings(): ExtensionSettingsRegistry
    {
        return new ExtensionSettingsRegistry();
    }

    function service(?string $key = 'sk-diagnostic'): LaunchpadService
    {
        return new LaunchpadService(
            api_key_ciphertext: $key === null ? null : Crypt::encryptString($key),
        );
    }

    function rootUser(): object
    {
        return new class {
            public bool $root_admin = true;
            public int $id = 1;
        };
    }

    function nonRootUser(): object
    {
        return new class {
            public bool $root_admin = false;
            public int $id = 2;
        };
    }

    /** @param array<string, mixed> $data */
    function request(object $user, array $data = []): Request
    {
        return new Request($user, $data);
    }

    function controller(FakeLiteLlmTransport $transport): LiteLlmKeyController
    {
        return new LiteLlmKeyController(
            new LiteLlmKeyService($transport),
            new LiteLlmGatewayService($transport),
        );
    }

    /**
     * @param list<string> $models
     */
    function seedKey(
        int $serviceId,
        string $alias,
        bool $revoked = false,
        array $models = ['local-llm'],
        string $label = 'Local chat',
    ): LiteLlmAccessKey {
        $key = LiteLlmAccessKey::record([
            'service_id' => $serviceId,
            'key_alias' => $alias,
            'label' => $label,
            'models' => $models,
            'max_budget' => 5.0,
            'duration' => '30d',
            'created_by' => 1,
        ]);

        if ($revoked) {
            $key->revoked_at = '2026-11-17T00:00:00+00:00';
        }

        return $key;
    }

    test('key routes reject non-root callers with 403 before touching LiteLLM', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $controller = controller($transport);
        $service = service();
        $user = nonRootUser();

        $responses = [
            'index' => $controller->index(request($user), $service, settings()),
            'store' => $controller->store(
                request($user, ['label' => 'Blocked', 'models' => ['local-llm']]),
                $service,
                settings(),
            ),
            'destroy' => $controller->destroy(
                request($user),
                $service,
                settings(),
                'nulaunchpad-8-local-chat-abcdef12',
            ),
        ];

        foreach ($responses as $route => $response) {
            assertError($response, 403, 'forbidden', $route);
            assertNotContains('sk-diagnostic', $response->getData(true), $route.' leaked the diagnostic key');
        }

        assertSame([], $transport->calls);
    });

    test('key routes reject services that are not mapped to LiteLLM with 404', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $controller = controller($transport);
        $user = rootUser();

        $services = [
            'link service' => new LaunchpadService(id: 8, kind: 'link', agent_service_id: null),
            'other agent' => new LaunchpadService(id: 8, kind: 'agent', agent_service_id: 'comfyui'),
        ];

        foreach ($services as $description => $service) {
            $responses = [
                'index' => $controller->index(request($user), $service, settings()),
                'store' => $controller->store(
                    request($user, ['label' => 'Blocked', 'models' => ['local-llm']]),
                    $service,
                    settings(),
                ),
                'destroy' => $controller->destroy(
                    request($user),
                    $service,
                    settings(),
                    'nulaunchpad-8-local-chat-abcdef12',
                ),
            ];

            foreach ($responses as $route => $response) {
                assertError($response, 404, 'not_litellm', $description.' '.$route);
            }
        }

        assertSame([], $transport->calls);
    });

    test('malformed aliases are rejected before revoking anything', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $controller = controller($transport);
        $service = service();

        $aliases = [
            'nulaunchpad-8-',
            'nulaunchpad-8-../other',
            'nulaunchpad-8-UPPER',
            'nulaunchpad-8-'.str_repeat('a', 120),
            'nulaunchpad-8-local chat',
            '../../etc/passwd',
        ];

        foreach ($aliases as $alias) {
            $response = $controller->destroy(request(rootUser()), $service, settings(), $alias);

            assertError($response, 422, 'invalid_alias', $alias);
        }

        assertSame([], $transport->calls);
    });

    test('aliases belonging to another service are rejected', function (): void {
        resetState();
        seedKey(9, 'nulaunchpad-9-local-chat-abcdef12');
        $transport = new FakeLiteLlmTransport();
        $controller = controller($transport);
        $service = service();

        $aliases = [
            'nulaunchpad-9-local-chat-abcdef12',
            'nulaunchpad-80-local-chat-abcdef12',
            'other-8-local-chat-abcdef12',
        ];

        foreach ($aliases as $alias) {
            $response = $controller->destroy(request(rootUser()), $service, settings(), $alias);

            assertError($response, 422, 'invalid_alias', $alias);
        }

        assertSame([], $transport->calls);
        assertSame(1, count(LiteLlmAccessKey::$rows));
        assertSame(null, LiteLlmAccessKey::$rows[0]->revoked_at);
    });

    test('owned aliases without an index row are reported as not found', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $controller = controller($transport);

        $response = $controller->destroy(
            request(rootUser()),
            service(),
            settings(),
            'nulaunchpad-8-local-chat-abcdef12',
        );

        assertError($response, 404, 'key_not_found');
        assertSame([], $transport->calls);
    });

    test('duplicate aliases return 409 without retrying or writing an index row', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = new LiteLlmResponse(
            200,
            json_encode(['data' => [['id' => 'local-llm']]], JSON_THROW_ON_ERROR),
            4,
        );
        $transport->responses[] = new LiteLlmResponse(400, json_encode([
            'error' => [
                'message' => "Key with alias 'nulaunchpad-8-local-chat-1234abcd' already exists. Unique key aliases across all keys are required.",
                'type' => 'bad_request_error',
                'param' => 'key_alias',
                'code' => '400',
            ],
        ], JSON_THROW_ON_ERROR), 6);

        $response = controller($transport)->store(
            request(rootUser(), [
                'label' => 'Local chat',
                'models' => ['local-llm'],
                'duration' => '30d',
                'max_budget' => 5,
            ]),
            service(),
            settings(),
        );

        assertError($response, 409, 'duplicate_alias');
        assertTrue(
            str_contains((string) ($response->getData(true)['error']['message'] ?? ''), 'already has a key'),
            'duplicate message',
        );
        assertSame(2, count($transport->calls));
        assertSame('/key/generate', $transport->calls[1]['path']);
        assertSame([], LiteLlmAccessKey::$rows);
        assertNotContains('sk-management-secret', $response->getData(true), 'management key leaked');
    });

    test('store rejects unsupported models without generating a key or recording it', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = new LiteLlmResponse(
            200,
            json_encode(['data' => [['id' => 'local-llm']]], JSON_THROW_ON_ERROR),
            3,
        );

        $response = controller($transport)->store(
            request(rootUser(), [
                'label' => 'Local chat',
                'models' => ['local-tts'],
            ]),
            service(),
            settings(),
        );

        assertError($response, 422, 'unsupported_models');
        assertSame(1, count($transport->calls));
        assertSame('/v1/models', $transport->calls[0]['path']);
        assertSame([], LiteLlmAccessKey::$rows);
    });

    test('store reports an unavailable model list without generating a key or recording it', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = new LiteLlmResponse(500, '{}', 5);

        $response = controller($transport)->store(
            request(rootUser(), [
                'label' => 'Local chat',
                'models' => ['local-llm'],
            ]),
            service(),
            settings(),
        );

        assertError($response, 422, 'model_list_unavailable');
        assertSame(1, count($transport->calls));
        assertSame('/v1/models', $transport->calls[0]['path']);
        assertSame([], LiteLlmAccessKey::$rows);
    });

    test('index lists only this service\'s keys and is never cached', function (): void {
        resetState();
        seedKey(8, 'nulaunchpad-8-local-chat-aaaa1111');
        seedKey(8, 'nulaunchpad-8-ops-bbbb2222', true, ['local-llm', 'local-tts'], 'Ops');
        seedKey(9, 'nulaunchpad-9-foreign-cccc3333');

        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = new LiteLlmResponse(200, '{"data":[]}', 2);

        $response = controller($transport)->index(request(rootUser()), service(), settings());
        $body = $response->getData(true);

        assertSame(200, $response->getStatusCode());
        assertNoStore($response);
        assertSame(true, $body['management']['ready'] ?? null);
        assertSame(1, count($transport->calls));
        assertSame('/key/list?size=1', $transport->calls[0]['path']);

        $aliases = array_column($body['keys'], 'alias');
        sort($aliases);
        assertSame(['nulaunchpad-8-local-chat-aaaa1111', 'nulaunchpad-8-ops-bbbb2222'], $aliases);

        $statuses = [];
        foreach ($body['keys'] as $key) {
            assertTrue(! array_key_exists('key', $key), 'index exposed a secret field');
            $statuses[$key['alias']] = $key['status'];
        }

        assertSame('active', $statuses['nulaunchpad-8-local-chat-aaaa1111']);
        assertSame('revoked', $statuses['nulaunchpad-8-ops-bbbb2222']);
        assertNotContains('sk-management-secret', $body, 'management key leaked');
    });

    test('store returns the created secret once and persists no plaintext', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = new LiteLlmResponse(
            200,
            json_encode(['data' => [['id' => 'local-llm'], ['id' => 'local-tts']]], JSON_THROW_ON_ERROR),
            3,
        );
        $transport->responses[] = new LiteLlmResponse(
            200,
            json_encode(['key' => 'sk-created-once', 'expires' => '2026-12-17T00:00:00Z'], JSON_THROW_ON_ERROR),
            7,
        );

        $response = controller($transport)->store(
            request(rootUser(), [
                'label' => 'Local chat',
                'models' => ['local-llm'],
                'duration' => '30d',
                'max_budget' => 5,
            ]),
            service(),
            settings(),
        );
        $body = $response->getData(true);

        assertSame(201, $response->getStatusCode());
        assertNoStore($response);
        assertSame('sk-created-once', $body['key'] ?? null);
        assertTrue(
            str_starts_with((string) ($body['access_key']['alias'] ?? ''), 'nulaunchpad-8-local-chat-'),
            'created alias',
        );
        assertSame('Local chat', $body['access_key']['label'] ?? null);
        assertSame(['local-llm'], $body['access_key']['models'] ?? null);
        assertSame(5.0, $body['access_key']['max_budget'] ?? null);
        assertSame('2026-12-17 00:00:00', $body['access_key']['expires_at'] ?? null);
        assertSame('active', $body['access_key']['status'] ?? null);

        assertSame(1, count(LiteLlmAccessKey::$rows));
        $row = LiteLlmAccessKey::$rows[0];
        assertSame(8, $row->service_id);
        assertSame($body['access_key']['alias'], $row->key_alias);
        assertNotContains(
            'sk-created-once',
            [$row->key_alias, $row->label, $row->models, $row->duration],
            'plaintext key persisted in the index',
        );

        assertSame('GET', $transport->calls[0]['method']);
        assertSame('/v1/models', $transport->calls[0]['path']);
        assertSame('POST', $transport->calls[1]['method']);
        assertSame('/key/generate', $transport->calls[1]['path']);
    });

    test('destroy revokes an active key and marks the index row', function (): void {
        resetState();
        seedKey(8, 'nulaunchpad-8-local-chat-aaaa1111');
        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = new LiteLlmResponse(
            200,
            '{"deleted_keys":["nulaunchpad-8-local-chat-aaaa1111"]}',
            4,
        );

        $response = controller($transport)->destroy(
            request(rootUser()),
            service(),
            settings(),
            'nulaunchpad-8-local-chat-aaaa1111',
        );
        $body = $response->getData(true);

        assertSame(200, $response->getStatusCode());
        assertNoStore($response);
        assertSame(false, $body['already_revoked'] ?? null);
        assertSame('revoked', $body['access_key']['status'] ?? null);
        assertSame(1, count($transport->calls));
        assertSame('/key/delete', $transport->calls[0]['path']);
        assertSame(
            ['nulaunchpad-8-local-chat-aaaa1111'],
            $transport->calls[0]['payload']['key_aliases'] ?? null,
        );
        assertTrue(LiteLlmAccessKey::$rows[0]->revoked_at !== null, 'index row should be marked revoked');
    });

    test('destroy reports an already-revoked key without calling LiteLLM', function (): void {
        resetState();
        seedKey(8, 'nulaunchpad-8-local-chat-aaaa1111', true);
        $transport = new FakeLiteLlmTransport();

        $response = controller($transport)->destroy(
            request(rootUser()),
            service(),
            settings(),
            'nulaunchpad-8-local-chat-aaaa1111',
        );

        assertSame(200, $response->getStatusCode());
        assertNoStore($response);
        assertSame(true, $response->getData(true)['already_revoked'] ?? null);
        assertSame('revoked', $response->getData(true)['access_key']['status'] ?? null);
        assertSame([], $transport->calls);
    });

    if ($failures !== []) {
        fwrite(STDERR, sprintf("\n%d LiteLLM key controller test(s) failed.\n", count($failures)));
        exit(1);
    }

    echo "\nAll LiteLLM key controller tests passed.\n";
}
