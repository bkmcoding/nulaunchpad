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
    require __DIR__.'/../../src/Services/LiteLlm/LiteLlmGatewayService.php';
    require __DIR__.'/../../src/Http/Controllers/Admin/LiteLlmController.php';

    use NuLaunchpad\Http\Controllers\Admin\LiteLlmController;
    use NuLaunchpad\Models\LaunchpadService;
    use NuLaunchpad\Services\ApiKeyVault;
    use NuLaunchpad\Services\LiteLlm\LiteLlmGatewayService;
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
        /** @var list<array{base: string, key: string}> */
        public array $calls = [];

        /** @var list<LiteLlmResponse> */
        public array $responses = [];

        public function getModels(string $baseUrl, string $apiKey): LiteLlmResponse
        {
            $this->calls[] = [
                'base' => $baseUrl,
                'key' => $apiKey,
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

    test('root controller returns no-store LiteLLM details', function (): void {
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

        assertSame(200, $response->getStatusCode());
        assertSame('no-store, private', $response->getHeaders()['Cache-Control'] ?? null);
        assertSame(['local-llm'], $response->getData(true)['models'] ?? null);
    });

    if ($failures !== []) {
        fwrite(STDERR, sprintf("\n%d LiteLLM test(s) failed.\n", count($failures)));
        exit(1);
    }

    echo "\nAll LiteLLM tests passed.\n";
}