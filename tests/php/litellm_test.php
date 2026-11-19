<?php

declare(strict_types=1);

namespace Illuminate\Support\Facades {
    final class Crypt
    {
        public static function encryptString(string $value): string
        {
            return 'test-cipher:' . base64_encode(strrev($value));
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
            public readonly int $id,
            public readonly ?string $api_key_ciphertext = null,
            public readonly string $kind = 'agent',
            public readonly ?string $agent_service_id = 'litellm',
        ) {
        }
    }
}

namespace {
    require __DIR__.'/../../src/Services/ApiKeyVault.php';
    require __DIR__.'/../../src/Services/LiteLlm/LiteLlmResponse.php';
    require __DIR__.'/../../src/Services/LiteLlm/LiteLlmTransport.php';
    require __DIR__.'/../../src/Services/LiteLlm/LiteLlmKeyException.php';
    require __DIR__.'/../../src/Services/LiteLlm/LiteLlmGatewayService.php';
    require __DIR__.'/../../src/Services/LiteLlm/LiteLlmKeyService.php';
    require __DIR__.'/../../src/Http/Controllers/Admin/LiteLlmController.php';
    require __DIR__.'/../../src/Http/Controllers/Admin/LiteLlmModelMapController.php';

    use NuLaunchpad\Http\Controllers\Admin\LiteLlmController;
    use NuLaunchpad\Http\Controllers\Admin\LiteLlmModelMapController;
    use NuLaunchpad\Models\LaunchpadService;
    use NuLaunchpad\Services\ApiKeyVault;
    use NuLaunchpad\Services\LiteLlm\LiteLlmGatewayService;
    use NuLaunchpad\Services\LiteLlm\LiteLlmKeyException;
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
        /** @var list<array{base: string, key: string, method: string, path: string, payload: array<string, mixed>|null}> */
        public array $calls = [];

        /** @var list<LiteLlmResponse> */
        public array $responses = [];

        public function getModels(string $baseUrl, string $apiKey): LiteLlmResponse
        {
            return $this->request('GET', $baseUrl, '/v1/models', $apiKey);
        }

        public function request(
            string $method,
            string $baseUrl,
            string $path,
            string $apiKey,
            ?array $payload = null,
        ): LiteLlmResponse {
            $this->calls[] = [
                'base' => $baseUrl,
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

    function resetState(string $base = 'http://host.docker.internal:4000'): void
    {
        ExtensionSettingsRegistry::$settings = [
            'litellm_base_url' => $base,
            'litellm_admin_url' => 'http://127.0.0.1:4000/ui',
            'litellm_management_key' => 'sk-management-secret',
        ];
    }

    function settings(): ExtensionSettingsRegistry
    {
        return new ExtensionSettingsRegistry();
    }

    function service(?string $key = null): LaunchpadService
    {
        return new LaunchpadService(
            8,
            $key === null ? null : \Illuminate\Support\Facades\Crypt::encryptString($key),
        );
    }

    function inspect(FakeLiteLlmTransport $transport, LaunchpadService $service, bool $rootAdmin = true): array
    {
        return (new LiteLlmGatewayService($transport))->inspect(
            $service,
            settings(),
            new ApiKeyVault(),
            $rootAdmin,
        );
    }

    function keyService(FakeLiteLlmTransport $transport): LiteLlmKeyService
    {
        return new LiteLlmKeyService($transport);
    }

    function createKey(
        FakeLiteLlmTransport $transport,
        LaunchpadService $service,
        string $label = 'Local chat',
        array $models = ['local-llm'],
        ?string $duration = '30d',
        ?float $budget = 5.0,
    ): array {
        return keyService($transport)->create(
            $service,
            settings(),
            $label,
            $models,
            $duration,
            $budget,
        );
    }

    function assertKeyException(callable $callback, string $code, int $status): LiteLlmKeyException
    {
        try {
            $callback();
        } catch (LiteLlmKeyException $exception) {
            assertSame($code, $exception->errorCode);
            assertSame($status, $exception->status);

            return $exception;
        }

        throw new RuntimeException('expected a LiteLlmKeyException');
    }

    test('valid model list produces aliases and readiness', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = new LiteLlmResponse(200, json_encode([
            'data' => [
                ['id' => 'local-llm'],
                ['id' => 'local-llm'],
                ['id' => 'local-tts'],
            ],
        ], JSON_THROW_ON_ERROR), 12);

        $result = inspect($transport, service('sk-test'));

        assertSame('up', $result['gateway']['state']);
        assertSame(200, $result['gateway']['http_status']);
        assertSame(['local-llm', 'local-tts'], $result['models']);
        assertSame('http://127.0.0.1:4000/ui', $result['admin_url']);
        assertSame('http://host.docker.internal:4000', $transport->calls[0]['base']);
        assertSame('sk-test', $transport->calls[0]['key']);
        assertTrue(! str_contains(json_encode($result, JSON_THROW_ON_ERROR), 'sk-test'), 'stored key leaked');
    });

    test('missing stored key prevents an outbound request', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();

        $result = inspect($transport, service(null));

        assertSame('unknown', $result['gateway']['state']);
        assertSame('Store a LiteLLM API key for this service in Manage links.', $result['gateway']['message']);
        assertSame([], $result['models']);
        assertSame([], $transport->calls);
    });

    test('authentication failures are degraded, not up', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = new LiteLlmResponse(401, '{}', 5);

        $result = inspect($transport, service('sk-test'));

        assertSame('degraded', $result['gateway']['state']);
        assertSame(401, $result['gateway']['http_status']);
        assertSame('LiteLLM rejected the stored API key.', $result['gateway']['message']);
    });

    test('server errors are down and transport failures are unknown', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = new LiteLlmResponse(500, '{}', 8);
        $transport->responses[] = new LiteLlmResponse(0, '', 0, 'transport_error');

        $server = inspect($transport, service('sk-test'));
        $transportError = inspect($transport, service('sk-test'));

        assertSame('down', $server['gateway']['state']);
        assertSame('unknown', $transportError['gateway']['state']);
        assertSame(null, $transportError['gateway']['http_status']);
    });

    test('invalid model JSON is unknown', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = new LiteLlmResponse(200, 'not-json', 3);

        $result = inspect($transport, service('sk-test'));

        assertSame('unknown', $result['gateway']['state']);
        assertSame('LiteLLM returned an invalid model list.', $result['gateway']['message']);
        assertSame(1, count($transport->calls));
    });

    test('admin URL is withheld when the caller is not a root administrator', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = new LiteLlmResponse(200, '{"data":[]}', 1);

        $result = inspect($transport, service('sk-test'), false);

        assertSame(null, $result['admin_url']);
    });

    test('controller rejects non-root callers and non-LiteLLM mappings before probing', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $gateway = new LiteLlmGatewayService($transport);
        $controller = new LiteLlmController();
        $vault = new ApiKeyVault();

        $nonRoot = $controller(
            new \Illuminate\Http\Request(new class { public bool $root_admin = false; }),
            service('sk-test'),
            settings(),
            $vault,
            $gateway,
        );
        $notMapped = $controller(
            new \Illuminate\Http\Request(new class { public bool $root_admin = true; }),
            new LaunchpadService(8, \Illuminate\Support\Facades\Crypt::encryptString('sk-test'), 'link', null),
            settings(),
            $vault,
            $gateway,
        );

        assertSame(403, $nonRoot->getStatusCode());
        assertSame(404, $notMapped->getStatusCode());
        assertSame([], $transport->calls);
    });

    test('root controller returns no-store LiteLLM details without the model map', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = new LiteLlmResponse(200, '{"data":[{"id":"local-llm"}]}', 2);

        $response = (new LiteLlmController())(
            new \Illuminate\Http\Request(new class { public bool $root_admin = true; }),
            service('sk-test'),
            settings(),
            new ApiKeyVault(),
            new LiteLlmGatewayService($transport),
        );
        $body = $response->getData(true);

        assertSame(200, $response->getStatusCode());
        assertSame('no-store, private', $response->getHeaders()['Cache-Control'] ?? null);
        assertSame(['local-llm'], $body['models'] ?? null);
        assertTrue(! array_key_exists('model_map', $body), 'model map should not ride on details');
        assertSame('/v1/models', $transport->calls[0]['path']);
        assertSame(1, count($transport->calls));
    });

    test('model map is served by its own root-admin endpoint', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = new LiteLlmResponse(200, json_encode([
            'data' => [
                [
                    'model_name' => 'local-llm',
                    'litellm_params' => [
                        'model' => 'openai/qwen/qwen3.8-27b',
                        'api_key' => 'sk-upstream-secret',
                    ],
                ],
            ],
        ], JSON_THROW_ON_ERROR), 3);

        $controller = new LiteLlmModelMapController(new LiteLlmKeyService($transport));

        $nonRoot = $controller(
            new \Illuminate\Http\Request(new class { public bool $root_admin = false; }),
            service('sk-test'),
            settings(),
        );
        assertSame(403, $nonRoot->getStatusCode());
        assertSame([], $transport->calls);

        $notMapped = $controller(
            new \Illuminate\Http\Request(new class { public bool $root_admin = true; }),
            new LaunchpadService(8, \Illuminate\Support\Facades\Crypt::encryptString('sk-test'), 'link', null),
            settings(),
        );
        assertSame(404, $notMapped->getStatusCode());
        assertSame([], $transport->calls);

        $response = $controller(
            new \Illuminate\Http\Request(new class { public bool $root_admin = true; }),
            service('sk-test'),
            settings(),
        );
        $body = $response->getData(true);

        assertSame(200, $response->getStatusCode());
        assertSame('no-store, private', $response->getHeaders()['Cache-Control'] ?? null);
        assertSame(null, $body['message']);
        assertSame(
            [['alias' => 'local-llm', 'upstream' => 'openai/qwen/qwen3.8-27b']],
            $body['models'],
        );
        assertSame('/model/info', $transport->calls[0]['path']);
        assertSame('sk-management-secret', $transport->calls[0]['key']);
        assertSame(1, count($transport->calls));
        assertTrue(! str_contains(json_encode($body, JSON_THROW_ON_ERROR), 'sk-upstream-secret'), 'upstream secret leaked');
    });

    test('key management status probes the scoped management key', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = new LiteLlmResponse(200, '{}', 2);

        $status = keyService($transport)->status(settings());

        assertSame(true, $status['configured']);
        assertSame(true, $status['ready']);
        assertSame(null, $status['message']);
        assertSame('GET', $transport->calls[0]['method']);
        assertSame('/key/list?size=1', $transport->calls[0]['path']);
        assertSame('sk-management-secret', $transport->calls[0]['key']);
    });

    test('missing management key produces a setup state without an outbound request', function (): void {
        resetState();
        ExtensionSettingsRegistry::$settings = ['litellm_base_url' => 'http://host.docker.internal:4000'];
        $transport = new FakeLiteLlmTransport();

        $status = keyService($transport)->status(settings());

        assertSame(false, $status['configured']);
        assertSame(false, $status['ready']);
        assertTrue(str_contains((string) $status['message'], 'litellm_management_key'), 'missing setup message');
        assertSame([], $transport->calls);
    });

    test('rejected management keys are reported as not ready', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = new LiteLlmResponse(403, '{}', 2);

        $status = keyService($transport)->status(settings());

        assertSame(true, $status['configured']);
        assertSame(false, $status['ready']);
        assertTrue(str_contains((string) $status['message'], 'management key'), 'forbidden setup message');
        assertTrue(! str_contains(json_encode($status, JSON_THROW_ON_ERROR), 'sk-management-secret'), 'management key leaked');
    });

    test('model map reads aliases and upstreams with the management key only', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = new LiteLlmResponse(200, json_encode([
            'data' => [
                [
                    'model_name' => 'local-llm',
                    'litellm_params' => [
                        'model' => 'openai/qwen/qwen3.8-27b',
                        'api_base' => 'http://user:pass@127.0.0.1:1234/v1',
                        'api_key' => 'sk-upstream-secret',
                    ],
                ],
                [
                    'model_name' => 'local-llm',
                    'litellm_params' => ['model' => 'openai/qwen/qwen3.8-27b'],
                ],
                [
                    'model_name' => "local-\x01tts",
                    'litellm_params' => ['model' => 'openai/tts-1'],
                ],
                ['model_name' => '', 'litellm_params' => ['model' => 'ignored']],
                'not-an-entry',
                [
                    'model_name' => str_repeat('a', 300),
                    'litellm_params' => ['model' => str_repeat('b', 300)],
                ],
            ],
        ], JSON_THROW_ON_ERROR), 7);

        $map = keyService($transport)->modelMap(settings());

        assertSame(null, $map['message']);
        assertTrue(! array_key_exists('state', $map), 'state should be gone');
        assertSame([
            ['alias' => 'local-llm', 'upstream' => 'openai/qwen/qwen3.8-27b'],
            ['alias' => 'local-tts', 'upstream' => 'openai/tts-1'],
            ['alias' => str_repeat('a', 120), 'upstream' => str_repeat('b', 200)],
        ], $map['models']);
        assertSame('GET', $transport->calls[0]['method']);
        assertSame('/model/info', $transport->calls[0]['path']);
        assertSame('sk-management-secret', $transport->calls[0]['key']);
        assertTrue(! str_contains(json_encode($map, JSON_THROW_ON_ERROR), 'sk-upstream-secret'), 'upstream secret leaked');
        assertTrue(! str_contains(json_encode($map, JSON_THROW_ON_ERROR), 'api_base'), 'api base leaked');
        assertTrue(! str_contains(json_encode($map, JSON_THROW_ON_ERROR), 'sk-management-secret'), 'management key leaked');
    });

    test('model map reports missing management configuration without an outbound request', function (): void {
        resetState();
        ExtensionSettingsRegistry::$settings = ['litellm_base_url' => 'http://host.docker.internal:4000'];
        $transport = new FakeLiteLlmTransport();

        $missingKey = keyService($transport)->modelMap(settings());

        assertSame([], $missingKey['models']);
        assertTrue($missingKey['message'] !== null, 'missing key message');
        assertTrue(str_contains((string) $missingKey['message'], 'litellm_management_key'), 'missing key setup text');
        assertSame([], $transport->calls);

        ExtensionSettingsRegistry::$settings = ['litellm_management_key' => 'sk-management-secret'];
        $missingBase = keyService(new FakeLiteLlmTransport())->modelMap(settings());

        assertTrue($missingBase['message'] !== null, 'missing base message');
        assertTrue(str_contains((string) $missingBase['message'], 'LiteLLM server URL'), 'missing base setup text');
    });

    test('model map failures are reported without leaking the management key', function (): void {
        resetState();

        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = new LiteLlmResponse(403, '{}', 2);
        $forbidden = keyService($transport)->modelMap(settings());

        assertTrue(str_contains((string) $forbidden['message'], 'management key'), 'forbidden message');
        assertTrue(! str_contains(json_encode($forbidden, JSON_THROW_ON_ERROR), 'sk-management-secret'), 'management key leaked');

        $statusTransport = new FakeLiteLlmTransport();
        $statusTransport->responses[] = new LiteLlmResponse(403, '{}', 1);
        assertSame(keyService($statusTransport)->status(settings())['message'], $forbidden['message']);

        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = new LiteLlmResponse(200, 'not-json', 2);
        $invalid = keyService($transport)->modelMap(settings());

        assertSame('LiteLLM returned an invalid model map.', $invalid['message']);
        assertSame([], $invalid['models']);

        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = new LiteLlmResponse(200, '{"data":"nope"}', 1);

        assertSame('LiteLLM returned an invalid model map.', keyService($transport)->modelMap(settings())['message']);

        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = new LiteLlmResponse(0, '', 0, 'transport_error');
        $unreachable = keyService($transport)->modelMap(settings());

        assertSame('The LiteLLM gateway could not be reached.', $unreachable['message']);

        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = new LiteLlmResponse(200, '{"data":[]}', 1);
        $empty = keyService($transport)->modelMap(settings());

        assertSame(null, $empty['message']);
        assertSame([], $empty['models']);
    });

    test('key creation sends a scoped payload and returns the secret once', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = new LiteLlmResponse(200, json_encode([
            'key' => 'sk-created-once',
            'expires' => '2026-12-17T00:00:00Z',
        ], JSON_THROW_ON_ERROR), 3);

        $created = createKey($transport, service(), 'Local chat', ['local-llm'], '30d', 5.0);

        assertSame('sk-created-once', $created['key']);
        assertSame('2026-12-17 00:00:00', $created['expires_at']);
        assertTrue(str_starts_with($created['alias'], 'nulaunchpad-8-local-chat-'), 'alias prefix');
        assertSame(1, count($transport->calls));
        assertSame('/key/generate', $transport->calls[0]['path']);
        assertSame('POST', $transport->calls[0]['method']);
        assertSame('sk-management-secret', $transport->calls[0]['key']);
        assertSame('llm_api', $transport->calls[0]['payload']['key_type']);
        assertSame(['local-llm'], $transport->calls[0]['payload']['models']);
        assertSame('30d', $transport->calls[0]['payload']['duration']);
        assertSame(5.0, $transport->calls[0]['payload']['max_budget']);
        assertSame('nulaunchpad', $transport->calls[0]['payload']['metadata']['managed_by']);
        assertSame(8, $transport->calls[0]['payload']['metadata']['service_id']);
    });

    test('generated aliases are unique, prefixed, and valid for their service', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = new LiteLlmResponse(200, '{"key":"sk-one"}', 1);
        $transport->responses[] = new LiteLlmResponse(200, '{"key":"sk-two"}', 1);

        $service = service();
        $keys = keyService($transport);
        $first = createKey($transport, $service);
        $second = createKey($transport, $service);

        assertTrue(str_starts_with($first['alias'], 'nulaunchpad-8-'), 'first alias prefix');
        assertTrue(str_starts_with($second['alias'], 'nulaunchpad-8-'), 'second alias prefix');
        assertTrue($first['alias'] !== $second['alias'], 'aliases should be unique');
        assertTrue(strlen($first['alias']) <= 128, 'alias should fit the index column');
        assertTrue($keys->isManagedAlias($first['alias'], 8), 'generated alias should be valid');
        assertTrue(! $keys->isManagedAlias($first['alias'], 9), 'alias must belong to its service');
        assertTrue(! $keys->isManagedAlias($keys->aliasPrefix(8).'', 8), 'empty suffix must be rejected');
        assertTrue(! $keys->isManagedAlias($keys->aliasPrefix(8).'../other', 8), 'path-like suffix must be rejected');
        assertTrue(! $keys->isManagedAlias($keys->aliasPrefix(8).'UPPER', 8), 'non-lowercase suffix must be rejected');
        assertTrue(! $keys->isManagedAlias($keys->aliasPrefix(8).str_repeat('a', 120), 8), 'oversized suffix must be rejected');
    });

    test('managed aliases reject leading, trailing, and repeated hyphens', function (): void {
        resetState();
        $keys = keyService(new FakeLiteLlmTransport());
        $prefix = $keys->aliasPrefix(8);

        assertTrue($keys->isManagedAlias($prefix.'local-chat-abcdef12', 8), '8-hex suffix should be accepted');
        assertTrue($keys->isManagedAlias($prefix.'local-chat-abcdef1234567890', 8), '16-hex suffix should be accepted');
        assertTrue($keys->isManagedAlias($prefix.'a', 8), 'single-segment suffix should be accepted');
        assertTrue($keys->isManagedAlias($prefix.'a1-b2-c3', 8), 'multi-segment suffix should be accepted');

        assertTrue(! $keys->isManagedAlias($prefix.'-local-chat-abcdef12', 8), 'leading hyphen must be rejected');
        assertTrue(! $keys->isManagedAlias($prefix.'local-chat-abcdef12-', 8), 'trailing hyphen must be rejected');
        assertTrue(! $keys->isManagedAlias($prefix.'local--chat-abcdef12', 8), 'repeated hyphens must be rejected');
        assertTrue(! $keys->isManagedAlias($prefix.'-', 8), 'a bare hyphen must be rejected');

        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = new LiteLlmResponse(200, '{"key":"sk-generated"}', 1);

        $created = createKey($transport, service());

        assertTrue($keys->isManagedAlias($created['alias'], 8), 'generated alias should satisfy the tightened validator');
        assertTrue(
            preg_match('/[0-9a-f]{16}$/', $created['alias']) === 1,
            'generated alias should use a 16-hex suffix',
        );
    });

    test('truncated labels do not leave a trailing alias hyphen', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = new LiteLlmResponse(200, '{"key":"sk-one"}', 1);

        $created = createKey($transport, service(), str_repeat('a', 39).' b');

        assertTrue(! str_contains($created['alias'], '--'), 'alias should not contain a double hyphen');
        assertTrue(keyService($transport)->isManagedAlias($created['alias'], 8), 'trimmed alias should remain valid');
    });

    test('key creation maps auth failures and malformed responses without leaking the secret', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = new LiteLlmResponse(401, '{}', 1);

        $auth = assertKeyException(
            fn () => createKey($transport, service()),
            'key_management_forbidden',
            422,
        );
        assertTrue(! str_contains($auth->getMessage(), 'sk-management-secret'), 'management key leaked');

        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = new LiteLlmResponse(200, '{"ok":true}', 1);

        $malformed = assertKeyException(
            fn () => createKey($transport, service()),
            'invalid_response',
            502,
        );
        assertTrue(! str_contains($malformed->getMessage(), 'sk-'), 'unexpected secret material in an error');
    });

    test('duplicate aliases are reported without retrying', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = new LiteLlmResponse(400, json_encode([
            'error' => [
                'message' => "Key with alias 'nulaunchpad-8-local-chat-1234abcd' already exists. Unique key aliases across all keys are required.",
                'type' => 'bad_request_error',
                'param' => 'key_alias',
                'code' => '400',
            ],
        ], JSON_THROW_ON_ERROR), 2);

        $exception = assertKeyException(
            fn () => createKey($transport, service()),
            'duplicate_alias',
            409,
        );

        assertTrue(str_contains($exception->getMessage(), 'already has a key'), 'duplicate message');
        assertTrue(! str_contains($exception->getMessage(), 'sk-management-secret'), 'management key leaked');
        assertSame(1, count($transport->calls));
    });

    test('key revocation reports already-deleted aliases accurately', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = new LiteLlmResponse(404, '{}', 1);

        $result = keyService($transport)->revoke('nulaunchpad-8-local-chat-abcd', settings());

        assertSame(true, $result['revoked']);
        assertSame(true, $result['already_revoked']);
        assertSame('/key/delete', $transport->calls[0]['path']);
        assertSame(['nulaunchpad-8-local-chat-abcd'], $transport->calls[0]['payload']['key_aliases']);
    });

    test('key revocation maps server failures', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = new LiteLlmResponse(500, '{}', 1);

        $exception = assertKeyException(
            fn () => keyService($transport)->revoke('nulaunchpad-8-local-chat-abcd', settings()),
            'gateway_error',
            502,
        );
        assertTrue(! str_contains($exception->getMessage(), 'sk-management-secret'), 'management key leaked');
    });

    if ($failures !== []) {
        fwrite(STDERR, sprintf("\n%d LiteLLM test(s) failed.\n", count($failures)));
        exit(1);
    }

    echo "\nAll LiteLLM tests passed.\n";
}