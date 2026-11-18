<?php

declare(strict_types=1);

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
            public string $kind = 'agent',
            public ?string $agent_service_id = 'comfyui',
            public string $api_auth_mode = 'cloudflare_access_caddy_basic',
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
        /** @param list<AccessKey> $rows */
        public function __construct(private array $rows)
        {
        }

        public function where(string $column, mixed $operatorOrValue, mixed $value = null): self
        {
            if (func_num_args() === 3) {
                $operator = strtolower((string) $operatorOrValue);
                $this->rows = array_values(array_filter(
                    $this->rows,
                    static function (AccessKey $row) use ($column, $operator, $value): bool {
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
                static fn (AccessKey $row): bool => ($row->{$column} ?? null) === $operatorOrValue,
            ));

            return $this;
        }

        public function whereNull(string $column): self
        {
            $this->rows = array_values(array_filter(
                $this->rows,
                static fn (AccessKey $row): bool => ($row->{$column} ?? null) === null,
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

        public function first(): ?AccessKey
        {
            return $this->rows[0] ?? null;
        }

        public function exists(): bool
        {
            return $this->rows !== [];
        }

        /** @param array<string, mixed> $data */
        public function create(array $data): AccessKey
        {
            return AccessKey::record($data);
        }
    }

    final class AccessKey
    {
        /** @var list<self> */
        public static array $rows = [];

        private static int $nextId = 1;

        public ?int $id = null;
        public ?int $service_id = null;
        public ?string $provider = null;
        public ?string $account_id = null;
        public ?string $app_id = null;
        public ?string $external_id = null;
        public ?string $policy_id = null;
        public ?string $client_id = null;
        public ?string $label = null;
        public mixed $expires_at = null;
        public mixed $created_at = null;
        public mixed $created_by = null;
        public mixed $revoked_at = null;
        public mixed $last_synced_at = null;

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
            $key->created_at ??= '2026-11-18T00:00:00+00:00';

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
    require __DIR__.'/../../src/Services/Access/AccessKeyException.php';
    require __DIR__.'/../../src/Services/Access/AccessKeyProvider.php';
    require __DIR__.'/../../src/Services/Access/CloudflareAccessResponse.php';
    require __DIR__.'/../../src/Services/Access/CloudflareAccessClient.php';
    require __DIR__.'/../../src/Services/Access/CloudflareAccessKeyProvider.php';
    require __DIR__.'/../../src/Services/Access/AccessKeyProviderRegistry.php';
    require __DIR__.'/../../src/Services/Access/AccessKeyGuard.php';
    require __DIR__.'/../../src/Http/Controllers/Admin/AccessKeyController.php';

    use Illuminate\Http\JsonResponse;
    use Illuminate\Http\Request;
    use NuLaunchpad\Http\Controllers\Admin\AccessKeyController;
    use NuLaunchpad\Models\AccessKey;
    use NuLaunchpad\Models\LaunchpadService;
    use NuLaunchpad\Services\Access\AccessKeyException;
    use NuLaunchpad\Services\Access\AccessKeyGuard;
    use NuLaunchpad\Services\Access\AccessKeyProviderRegistry;
    use NuLaunchpad\Services\Access\CloudflareAccessClient;
    use NuLaunchpad\Services\Access\CloudflareAccessKeyProvider;
    use NuLaunchpad\Services\Access\CloudflareAccessResponse;
    use Pterodactyl\Services\Extensions\ExtensionSettingsRegistry;

    function now(): object
    {
        return new class {
            public function toAtomString(): string
            {
                return '2026-11-18T00:00:00+00:00';
            }
        };
    }

    final class FakeCloudflareClient implements CloudflareAccessClient
    {
        /** @var list<array{method: string, path: string, token: string, payload: array<string, mixed>|null}> */
        public array $calls = [];

        /** @var list<CloudflareAccessResponse> */
        public array $responses = [];

        public function request(
            string $method,
            string $path,
            string $apiToken,
            ?array $payload = null,
        ): CloudflareAccessResponse {
            $this->calls[] = [
                'method' => $method,
                'path' => $path,
                'token' => $apiToken,
                'payload' => $payload,
            ];

            return array_shift($this->responses) ?? new CloudflareAccessResponse(0, '', 0, 'transport_error');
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

    function resetState(bool $configured = true): void
    {
        ExtensionSettingsRegistry::$settings = $configured
            ? [
                'cloudflare_api_token' => 'cf-api-token-secret',
                'cloudflare_account_id' => str_repeat('a', 32),
                'cloudflare_access_app_id' => '11111111-1111-1111-1111-111111111111',
            ]
            : [];

        AccessKey::reset();
    }

    function settings(): ExtensionSettingsRegistry
    {
        return new ExtensionSettingsRegistry();
    }

    function service(int $id = 8, string $kind = 'agent', ?string $agent = 'comfyui'): LaunchpadService
    {
        return new LaunchpadService($id, $kind, $agent);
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

    function controller(FakeCloudflareClient $client): AccessKeyController
    {
        return new AccessKeyController(
            new AccessKeyProviderRegistry(new CloudflareAccessKeyProvider($client)),
        );
    }

    /** @param array<string, mixed> $result */
    function cloudflareResponse(int $status, array $result = [], bool $success = true): CloudflareAccessResponse
    {
        return new CloudflareAccessResponse(
            $status,
            json_encode(['success' => $success, 'result' => $result], JSON_THROW_ON_ERROR),
            4,
        );
    }

    function seedKey(
        int $serviceId,
        string $provider = 'cloudflare_access',
        bool $revoked = false,
        int $id = 1,
        ?string $accountId = null,
        ?string $appId = null,
        ?string $expiresAt = null,
    ): AccessKey {
        $key = AccessKey::record([
            'service_id' => $serviceId,
            'provider' => $provider,
            'account_id' => $accountId ?? str_repeat('a', 32),
            'app_id' => $appId ?? '11111111-1111-1111-1111-111111111111',
            'expires_at' => $expiresAt,
            'external_id' => '22222222-2222-2222-2222-222222222222',
            'policy_id' => '33333333-3333-3333-3333-333333333333',
            'client_id' => 'seeded-client.access',
            'label' => 'Seeded client',
            'created_by' => 1,
        ]);

        if ($revoked) {
            $key->revoked_at = '2026-11-17T00:00:00+00:00';
        }

        return $key;
    }

    test('key routes reject non-root callers with 403 before touching Cloudflare', function (): void {
        resetState();
        $transport = new FakeCloudflareClient();
        $controller = controller($transport);
        $service = service();
        $user = nonRootUser();

        $responses = [
            'index' => $controller->index(request($user), $service, settings()),
            'store' => $controller->store(
                request($user, ['label' => 'Blocked']),
                $service,
                settings(),
            ),
            'destroy' => $controller->destroy(request($user), $service, settings(), '1'),
        ];

        foreach ($responses as $route => $response) {
            assertError($response, 403, 'forbidden', $route);
            assertNotContains('cf-api-token-secret', $response->getData(true), $route.' leaked the API token');
        }

        assertSame([], $transport->calls);
    });

    test('key routes reject services without an access-key provider', function (): void {
        resetState();
        $transport = new FakeCloudflareClient();
        $controller = controller($transport);
        $user = rootUser();

        $services = [
            'link service' => service(8, 'link', null),
            'litellm service' => service(8, 'agent', 'litellm'),
        ];

        foreach ($services as $description => $service) {
            $responses = [
                'index' => $controller->index(request($user), $service, settings()),
                'store' => $controller->store(request($user, ['label' => 'Blocked']), $service, settings()),
                'destroy' => $controller->destroy(request($user), $service, settings(), '1'),
            ];

            foreach ($responses as $route => $response) {
                assertError($response, 404, 'not_access_key_service', $description.' '.$route);
            }
        }

        assertSame([], $transport->calls);
    });

    test('index reports provider readiness and lists only this service keys', function (): void {
        resetState();
        seedKey(8);
        seedKey(9);
        $transport = new FakeCloudflareClient();
        $transport->responses[] = cloudflareResponse(200, ['id' => '11111111-1111-1111-1111-111111111111']);

        $response = controller($transport)->index(request(rootUser()), service(), settings());
        $body = $response->getData(true);

        assertSame(200, $response->getStatusCode());
        assertNoStore($response);
        assertSame(true, $body['provider']['ready'] ?? null);
        assertSame('cloudflare_access', $body['provider']['id'] ?? null);
        assertSame(1, count($body['keys']));
        assertSame('seeded-client.access', $body['keys'][0]['client_id'] ?? null);
        assertTrue(! array_key_exists('client_secret', $body['keys'][0]), 'list exposed a secret field');
        assertNotContains('cf-api-token-secret', $body, 'API token leaked');
        assertSame('/accounts/'.str_repeat('a', 32).'/access/apps/11111111-1111-1111-1111-111111111111', $transport->calls[0]['path']);
    });

    test('index reports a past-expiry key as expired', function (): void {
        resetState();
        seedKey(8, expiresAt: '2020-01-01 00:00:00');
        $transport = new FakeCloudflareClient();
        $transport->responses[] = cloudflareResponse(200, ['id' => '11111111-1111-1111-1111-111111111111']);

        $response = controller($transport)->index(request(rootUser()), service(), settings());
        $body = $response->getData(true);

        assertSame(200, $response->getStatusCode());
        assertSame('expired', $body['keys'][0]['status'] ?? null);
    });

    test('expired keys still block service mapping and deletion', function (): void {
        resetState();
        seedKey(8, expiresAt: '2020-01-01 00:00:00');

        $guard = new AccessKeyGuard();

        assertTrue($guard->hasActiveForService(8), 'an expired key should still block this service');
        assertTrue($guard->hasAnyActive(), 'an expired key should still block a full restore');
        assertSame(false, $guard->hasActiveForService(9), 'other services should not be blocked');
    });

    test('index reports missing Cloudflare settings without an outbound request', function (): void {
        resetState(false);
        $transport = new FakeCloudflareClient();

        $response = controller($transport)->index(request(rootUser()), service(), settings());
        $body = $response->getData(true);

        assertSame(200, $response->getStatusCode());
        assertSame(false, $body['provider']['configured'] ?? null);
        assertSame(false, $body['provider']['ready'] ?? null);
        assertTrue(str_contains((string) $body['provider']['message'], 'cloudflare_api_token'), 'missing setup message');
        assertSame([], $transport->calls);
    });

    test('store creates a service token and non-identity policy and returns the secret once', function (): void {
        resetState();
        $transport = new FakeCloudflareClient();
        $transport->responses[] = cloudflareResponse(200, [
            'id' => '22222222-2222-2222-2222-222222222222',
            'client_id' => 'created-client.access',
            'client_secret' => 'created-secret-once',
        ]);
        $transport->responses[] = cloudflareResponse(200, ['id' => '33333333-3333-3333-3333-333333333333']);

        $response = controller($transport)->store(
            request(rootUser(), ['label' => 'Living room', 'duration' => '30d']),
            service(),
            settings(),
        );
        $body = $response->getData(true);

        assertSame(201, $response->getStatusCode());
        assertNoStore($response);
        assertSame('created-client.access', $body['credentials']['client_id'] ?? null);
        assertSame('created-secret-once', $body['credentials']['client_secret'] ?? null);
        assertSame('Living room', $body['access_key']['label'] ?? null);
        assertSame('active', $body['access_key']['status'] ?? null);

        assertSame(2, count($transport->calls));
        assertSame('POST', $transport->calls[0]['method']);
        assertSame('/accounts/'.str_repeat('a', 32).'/access/service_tokens', $transport->calls[0]['path']);
        assertTrue(
            str_starts_with((string) $transport->calls[0]['payload']['name'], 'nulaunchpad-8-living-room-'),
            'service token name prefix',
        );
        assertSame('720h', $transport->calls[0]['payload']['duration'] ?? null);

        assertSame('POST', $transport->calls[1]['method']);
        assertSame(
            '/accounts/'.str_repeat('a', 32).'/access/apps/11111111-1111-1111-1111-111111111111/policies',
            $transport->calls[1]['path'],
        );
        assertSame('non_identity', $transport->calls[1]['payload']['decision'] ?? null);
        assertSame(
            '22222222-2222-2222-2222-222222222222',
            $transport->calls[1]['payload']['include'][0]['service_token']['token_id'] ?? null,
        );

        assertSame(1, count(AccessKey::$rows));
        $row = AccessKey::$rows[0];
        assertSame('cloudflare_access', $row->provider);
        assertSame('22222222-2222-2222-2222-222222222222', $row->external_id);
        assertSame('33333333-3333-3333-3333-333333333333', $row->policy_id);
        assertSame(str_repeat('a', 32), $row->account_id);
        assertSame('11111111-1111-1111-1111-111111111111', $row->app_id);
        assertSame('created-client.access', $row->client_id);
        assertNotContains(
            'created-secret-once',
            [$row->external_id, $row->client_id, $row->label, $row->policy_id],
            'plaintext secret persisted in the index',
        );
        assertNotContains('cf-api-token-secret', $body, 'API token leaked');
    });

    test('store cleans up the service token when policy creation fails', function (): void {
        resetState();
        $transport = new FakeCloudflareClient();
        $transport->responses[] = cloudflareResponse(200, [
            'id' => '22222222-2222-2222-2222-222222222222',
            'client_id' => 'created-client.access',
            'client_secret' => 'created-secret-once',
        ]);
        $transport->responses[] = cloudflareResponse(500);
        $transport->responses[] = cloudflareResponse(200);

        $response = controller($transport)->store(
            request(rootUser(), ['label' => 'Living room']),
            service(),
            settings(),
        );

        assertError($response, 502, 'access_provider_error');
        assertSame(3, count($transport->calls));
        assertSame('DELETE', $transport->calls[2]['method']);
        assertSame(
            '/accounts/'.str_repeat('a', 32).'/access/service_tokens/22222222-2222-2222-2222-222222222222',
            $transport->calls[2]['path'],
        );
        assertSame([], AccessKey::$rows);
        assertNotContains('created-secret-once', $response->getData(true), 'secret leaked after cleanup');
    });

    test('store refuses creation when the service does not use Cloudflare Access auth', function (): void {
        resetState();
        $transport = new FakeCloudflareClient();
        $service = service();
        $service->api_auth_mode = 'none';

        $response = controller($transport)->store(
            request(rootUser(), ['label' => 'Living room']),
            $service,
            settings(),
        );

        assertError($response, 422, 'access_auth_mode_required');
        assertSame([], $transport->calls);
        assertSame([], AccessKey::$rows);
    });

    test('store reports missing settings without creating anything', function (): void {
        resetState(false);
        $transport = new FakeCloudflareClient();

        $response = controller($transport)->store(
            request(rootUser(), ['label' => 'Living room']),
            service(),
            settings(),
        );

        assertError($response, 422, 'access_provider_not_configured');
        assertSame([], $transport->calls);
        assertSame([], AccessKey::$rows);
    });

    test('provider maps authorization failures without leaking the token', function (): void {
        resetState();
        $transport = new FakeCloudflareClient();
        $transport->responses[] = cloudflareResponse(403);

        $response = controller($transport)->store(
            request(rootUser(), ['label' => 'Living room']),
            service(),
            settings(),
        );

        assertError($response, 422, 'access_provider_forbidden');
        assertNotContains('cf-api-token-secret', $response->getData(true), 'API token leaked');
        assertSame([], AccessKey::$rows);
    });

    test('destroy deletes the token and policy recorded for the key and marks the row revoked', function (): void {
        resetState();
        $key = seedKey(8);
        $transport = new FakeCloudflareClient();
        $transport->responses[] = cloudflareResponse(200);
        $transport->responses[] = cloudflareResponse(200);

        $response = controller($transport)->destroy(
            request(rootUser()),
            service(),
            settings(),
            (string) $key->id,
        );
        $body = $response->getData(true);

        assertSame(200, $response->getStatusCode());
        assertNoStore($response);
        assertSame('revoked', $body['access_key']['status'] ?? null);
        assertSame(false, $body['already_revoked'] ?? null);
        assertSame(2, count($transport->calls));
        assertSame('DELETE', $transport->calls[0]['method']);
        assertSame(
            '/accounts/'.str_repeat('a', 32).'/access/service_tokens/22222222-2222-2222-2222-222222222222',
            $transport->calls[0]['path'],
        );
        assertSame('DELETE', $transport->calls[1]['method']);
        assertSame(
            '/accounts/'.str_repeat('a', 32).'/access/apps/11111111-1111-1111-1111-111111111111/policies/33333333-3333-3333-3333-333333333333',
            $transport->calls[1]['path'],
        );
        assertTrue($key->revoked_at !== null, 'index row should be marked revoked');
    });

    test('destroy reports missing settings without calling Cloudflare', function (): void {
        resetState(false);
        $key = seedKey(8);
        $transport = new FakeCloudflareClient();

        $response = controller($transport)->destroy(
            request(rootUser()),
            service(),
            settings(),
            (string) $key->id,
        );

        assertError($response, 422, 'access_provider_not_configured');
        assertSame([], $transport->calls);
        assertSame(null, $key->revoked_at);
    });

    test('destroy uses the account and application recorded at creation after settings change', function (): void {
        resetState();
        $transport = new FakeCloudflareClient();
        $transport->responses[] = cloudflareResponse(200, [
            'id' => '22222222-2222-2222-2222-222222222222',
            'client_id' => 'created-client.access',
            'client_secret' => 'created-secret-once',
        ]);
        $transport->responses[] = cloudflareResponse(200, ['id' => '33333333-3333-3333-3333-333333333333']);

        $controller = controller($transport);
        $created = $controller->store(
            request(rootUser(), ['label' => 'Living room']),
            service(),
            settings(),
        );
        $keyId = (string) ($created->getData(true)['access_key']['id'] ?? '');

        $key = AccessKey::$rows[0];
        assertSame(str_repeat('a', 32), $key->account_id);
        assertSame('11111111-1111-1111-1111-111111111111', $key->app_id);

        ExtensionSettingsRegistry::$settings['cloudflare_account_id'] = str_repeat('b', 32);
        ExtensionSettingsRegistry::$settings['cloudflare_access_app_id'] = '44444444-4444-4444-4444-444444444444';

        $transport->responses[] = cloudflareResponse(200);
        $transport->responses[] = cloudflareResponse(200);

        $response = $controller->destroy(request(rootUser()), service(), settings(), $keyId);

        assertSame(200, $response->getStatusCode());
        assertTrue($key->revoked_at !== null, 'index row should be marked revoked');
        assertSame(4, count($transport->calls));
        assertSame(
            '/accounts/'.str_repeat('a', 32).'/access/service_tokens/22222222-2222-2222-2222-222222222222',
            $transport->calls[2]['path'],
        );
        assertSame(
            '/accounts/'.str_repeat('a', 32).'/access/apps/11111111-1111-1111-1111-111111111111/policies/33333333-3333-3333-3333-333333333333',
            $transport->calls[3]['path'],
        );
    });

    test('destroy does not mark the key revoked when Cloudflare cannot find the token', function (): void {
        resetState();
        $key = seedKey(8);

        ExtensionSettingsRegistry::$settings['cloudflare_account_id'] = str_repeat('b', 32);
        ExtensionSettingsRegistry::$settings['cloudflare_access_app_id'] = '44444444-4444-4444-4444-444444444444';

        $transport = new FakeCloudflareClient();
        $transport->responses[] = cloudflareResponse(404);

        $response = controller($transport)->destroy(
            request(rootUser()),
            service(),
            settings(),
            (string) $key->id,
        );

        assertError($response, 409, 'access_key_not_found');
        assertSame(null, $key->revoked_at);
        assertSame(1, count($transport->calls));
        assertSame(
            '/accounts/'.str_repeat('a', 32).'/access/service_tokens/22222222-2222-2222-2222-222222222222',
            $transport->calls[0]['path'],
        );
    });

    test('destroy leaves the key active when the token deletion fails', function (): void {
        resetState();
        $key = seedKey(8);
        $transport = new FakeCloudflareClient();
        $transport->responses[] = cloudflareResponse(500);

        $response = controller($transport)->destroy(
            request(rootUser()),
            service(),
            settings(),
            (string) $key->id,
        );

        assertError($response, 502, 'access_provider_error');
        assertSame(null, $key->revoked_at);
        assertSame(1, count($transport->calls));
        assertSame(
            '/accounts/'.str_repeat('a', 32).'/access/service_tokens/22222222-2222-2222-2222-222222222222',
            $transport->calls[0]['path'],
        );
    });

    test('destroy succeeds when policy cleanup fails after the token is deleted', function (): void {
        resetState();
        $key = seedKey(8);
        $transport = new FakeCloudflareClient();
        $transport->responses[] = cloudflareResponse(200);
        $transport->responses[] = cloudflareResponse(500);

        $response = controller($transport)->destroy(
            request(rootUser()),
            service(),
            settings(),
            (string) $key->id,
        );
        $body = $response->getData(true);

        assertSame(200, $response->getStatusCode());
        assertNoStore($response);
        assertSame('revoked', $body['access_key']['status'] ?? null);
        assertSame(false, $body['already_revoked'] ?? null);
        assertSame(2, count($transport->calls));
        assertSame('DELETE', $transport->calls[0]['method']);
        assertSame(
            '/accounts/'.str_repeat('a', 32).'/access/service_tokens/22222222-2222-2222-2222-222222222222',
            $transport->calls[0]['path'],
        );
        assertSame('DELETE', $transport->calls[1]['method']);
        assertSame(
            '/accounts/'.str_repeat('a', 32).'/access/apps/11111111-1111-1111-1111-111111111111/policies/33333333-3333-3333-3333-333333333333',
            $transport->calls[1]['path'],
        );
        assertTrue($key->revoked_at !== null, 'index row should be marked revoked');
    });

    test('destroy revokes an expired key', function (): void {
        resetState();
        $key = seedKey(8, expiresAt: '2020-01-01 00:00:00');
        $transport = new FakeCloudflareClient();
        $transport->responses[] = cloudflareResponse(200);
        $transport->responses[] = cloudflareResponse(200);

        $response = controller($transport)->destroy(
            request(rootUser()),
            service(),
            settings(),
            (string) $key->id,
        );

        assertSame(200, $response->getStatusCode());
        assertSame('revoked', $response->getData(true)['access_key']['status'] ?? null);
        assertTrue($key->revoked_at !== null, 'the expired key should be marked revoked');
        assertSame(2, count($transport->calls));
    });

    test('destroy reports an already-revoked key without calling Cloudflare', function (): void {
        resetState();
        $key = seedKey(8, 'cloudflare_access', true);
        $transport = new FakeCloudflareClient();

        $response = controller($transport)->destroy(
            request(rootUser()),
            service(),
            settings(),
            (string) $key->id,
        );

        assertSame(200, $response->getStatusCode());
        assertSame(true, $response->getData(true)['already_revoked'] ?? null);
        assertSame([], $transport->calls);
    });

    test('destroy rejects a key owned by another service', function (): void {
        resetState();
        $foreign = seedKey(9);
        $transport = new FakeCloudflareClient();

        $response = controller($transport)->destroy(
            request(rootUser()),
            service(),
            settings(),
            (string) $foreign->id,
        );

        assertError($response, 404, 'key_not_found');
        assertSame([], $transport->calls);
    });

    test('provider maps Cloudflare authorization and invalid reference failures', function (): void {
        resetState();
        $transport = new FakeCloudflareClient();
        $provider = new CloudflareAccessKeyProvider($transport);

        try {
            $provider->revoke(
                settings(),
                '../etc/passwd',
                null,
                str_repeat('a', 32),
                '11111111-1111-1111-1111-111111111111',
            );
            throw new RuntimeException('expected an AccessKeyException');
        } catch (AccessKeyException $exception) {
            assertSame('invalid_key_reference', $exception->errorCode);
            assertSame(422, $exception->status);
        }

        $transport->responses[] = cloudflareResponse(401);
        try {
            $provider->create(service(), settings(), 'Living room', null);
            throw new RuntimeException('expected an AccessKeyException');
        } catch (AccessKeyException $exception) {
            assertSame('access_provider_forbidden', $exception->errorCode);
        }

        assertSame([], array_filter(
            $transport->calls,
            static fn (array $call): bool => str_contains((string) $call['path'], '..'),
        ));
    });

    test('provider status reports rejected credentials without leaking them', function (): void {
        resetState();
        $transport = new FakeCloudflareClient();
        $transport->responses[] = cloudflareResponse(403);

        $status = (new CloudflareAccessKeyProvider($transport))->status(settings());

        assertSame(true, $status['configured']);
        assertSame(false, $status['ready']);
        assertTrue(str_contains((string) $status['message'], 'rejected'), 'forbidden status message');
        assertNotContains('cf-api-token-secret', $status, 'API token leaked');
    });

    test('provider maps a missing duration to a non-expiring token', function (): void {
        resetState();
        $transport = new FakeCloudflareClient();
        $transport->responses[] = cloudflareResponse(200, [
            'id' => '22222222-2222-2222-2222-222222222222',
            'client_id' => 'created-client.access',
            'client_secret' => 'created-secret-once',
        ]);
        $transport->responses[] = cloudflareResponse(200, ['id' => '33333333-3333-3333-3333-333333333333']);

        $created = (new CloudflareAccessKeyProvider($transport))->create(
            service(),
            settings(),
            'Living room',
            null,
        );

        assertSame('forever', $transport->calls[0]['payload']['duration'] ?? null);
        assertSame(null, $created['expires_at']);
    });

    if ($failures !== []) {
        fwrite(STDERR, sprintf("\n%d access-key controller test(s) failed.\n", count($failures)));
        exit(1);
    }

    echo "\nAll access-key controller tests passed.\n";
}
