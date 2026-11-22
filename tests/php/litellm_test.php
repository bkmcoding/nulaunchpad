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
        /** @param array<string, mixed> $validated */
        public function __construct(
            private readonly ?object $user,
            private readonly array $validated = [],
        ) {
        }

        public function user(): ?object
        {
            return $this->user;
        }

        /** @var array<string, mixed> */
        public array $rules = [];

        /** @param array<string, mixed> $rules */
        public function validate(array $rules): array
        {
            $this->rules = $rules;

            return $this->validated;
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
    require __DIR__.'/../../src/Services/LiteLlm/LmStudioLoadOptions.php';
    require __DIR__.'/../../src/Services/LiteLlm/LmStudioTransport.php';
    require __DIR__.'/../../src/Services/LiteLlm/CurlLiteLlmTransport.php';
    require __DIR__.'/../../src/Services/Agent/AgentException.php';
    require __DIR__.'/../../src/Services/Agent/AgentOperation.php';
    require __DIR__.'/../../src/Services/Agent/AgentInventoryClient.php';
    require __DIR__.'/../../src/Services/Agent/AgentResponse.php';
    require __DIR__.'/../../src/Services/Agent/AgentTransport.php';
    require __DIR__.'/../../src/Services/Agent/HostAgentSigner.php';
    require __DIR__.'/../../src/Services/Agent/HostAgentConfig.php';
    require __DIR__.'/../../src/Services/Agent/CurlAgentTransport.php';
    require __DIR__.'/../../src/Services/Agent/HostAgentClient.php';
    require __DIR__.'/../../src/Services/LiteLlm/HttpUrl.php';
    require __DIR__.'/../../src/Services/LiteLlm/LmStudioModelService.php';
    require __DIR__.'/../../src/Services/LiteLlm/LiteLlmKeyException.php';
    require __DIR__.'/../../src/Services/LiteLlm/LiteLlmGatewayService.php';
    require __DIR__.'/../../src/Services/LiteLlm/LiteLlmKeyService.php';
    require __DIR__.'/../../src/Services/LiteLlm/LmStudioSmokeService.php';
    require __DIR__.'/../../src/Http/Controllers/Admin/LiteLlmController.php';
    require __DIR__.'/../../src/Http/Controllers/Admin/LiteLlmModelMapController.php';
    require __DIR__.'/../../src/Http/Controllers/Admin/LmStudioModelsController.php';
    require __DIR__.'/../../src/Http/Controllers/Admin/LmStudioModelControlController.php';
    require __DIR__.'/../../src/Http/Controllers/Admin/LmStudioSmokeController.php';
    require __DIR__.'/../../src/Http/Controllers/Admin/AgentMetricsController.php';

    use NuLaunchpad\Http\Controllers\Admin\AgentMetricsController;
    use NuLaunchpad\Http\Controllers\Admin\LiteLlmController;
    use NuLaunchpad\Http\Controllers\Admin\LiteLlmModelMapController;
    use NuLaunchpad\Http\Controllers\Admin\LmStudioModelControlController;
    use NuLaunchpad\Http\Controllers\Admin\LmStudioModelsController;
    use NuLaunchpad\Http\Controllers\Admin\LmStudioSmokeController;
    use NuLaunchpad\Models\LaunchpadService;
    use NuLaunchpad\Services\Agent\AgentException;
    use NuLaunchpad\Services\Agent\AgentOperation;
    use NuLaunchpad\Services\Agent\AgentInventoryClient;
    use NuLaunchpad\Services\ApiKeyVault;
    use NuLaunchpad\Services\LiteLlm\LiteLlmGatewayService;
    use NuLaunchpad\Services\LiteLlm\LiteLlmKeyException;
    use NuLaunchpad\Services\LiteLlm\LiteLlmKeyService;
    use NuLaunchpad\Services\LiteLlm\LmStudioLoadOptions;
    use NuLaunchpad\Services\LiteLlm\LmStudioModelService;
    use NuLaunchpad\Services\LiteLlm\LmStudioSmokeService;
    use NuLaunchpad\Services\LiteLlm\LmStudioTransport;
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

    final class FakeLiteLlmTransport implements LiteLlmTransport, LmStudioTransport
    {
        /** @var list<array{base: string, key: string, method: string, path: string, payload: array<string, mixed>|null}> */
        public array $calls = [];

        /** @var list<LiteLlmResponse> */
        public array $responses = [];

        /** @var list<string> */
        public array $inventoryCalls = [];

        /** @var list<LiteLlmResponse> */
        public array $inventoryResponses = [];

        /** @var list<array{action: string, base: string, identifier: string}> */
        public array $controlCalls = [];

        /** @var list<int> */
        public array $loadTimeouts = [];

        /** @var list<array<string, int|bool>> */
        public array $loadOptions = [];

        /** @var list<LiteLlmResponse> */
        public array $controlResponses = [];

        /** @var list<array{base: string, key: string|null, payload: array<string, mixed>, timeout: int}> */
        public array $chatCalls = [];

        /** @var list<LiteLlmResponse> */
        public array $chatResponses = [];

        public function chatCompletion(
            string $baseUrl,
            ?string $apiKey,
            array $payload,
            int $timeoutMs = 20000,
        ): LiteLlmResponse {
            $this->chatCalls[] = [
                'base' => $baseUrl,
                'key' => $apiKey,
                'payload' => $payload,
                'timeout' => $timeoutMs,
            ];

            return array_shift($this->chatResponses)
                ?? new LiteLlmResponse(0, '', 0, 'transport_error');
        }

        public function getInventory(string $baseUrl): LiteLlmResponse
        {
            $this->inventoryCalls[] = $baseUrl;

            return array_shift($this->inventoryResponses) ?? new LiteLlmResponse(0, '', 0, 'transport_error');
        }

        public function loadModel(
            string $baseUrl,
            string $model,
            int $timeoutMs,
            LmStudioLoadOptions $options = new LmStudioLoadOptions(),
        ): LiteLlmResponse {
            $this->controlCalls[] = ['action' => 'load', 'base' => $baseUrl, 'identifier' => $model];
            $this->loadTimeouts[] = $timeoutMs;
            $this->loadOptions[] = $options->payload();

            return array_shift($this->controlResponses) ?? new LiteLlmResponse(0, '', 0, 'transport_error');
        }

        public function unloadModel(string $baseUrl, string $instanceId): LiteLlmResponse
        {
            $this->controlCalls[] = ['action' => 'unload', 'base' => $baseUrl, 'identifier' => $instanceId];

            return array_shift($this->controlResponses) ?? new LiteLlmResponse(0, '', 0, 'transport_error');
        }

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

    final class FakeAgentInventoryClient implements AgentInventoryClient
    {
        public int $hostCalls = 0;

        /** @var list<string> */
        public array $modelCalls = [];

        /** @var array<string, mixed> */
        public array $hostPayload = ['capabilities' => ['health.http', 'inventory.http']];

        /** @var array<string, mixed> */
        public array $modelsPayload = ['message' => null, 'models' => []];

        public ?AgentException $hostError = null;

        public ?AgentException $modelsError = null;

        public function host(): array
        {
            $this->hostCalls++;

            if ($this->hostError !== null) {
                throw $this->hostError;
            }

            return $this->hostPayload;
        }

        public function models(string $serviceId): array
        {
            $this->modelCalls[] = $serviceId;

            if ($this->modelsError !== null) {
                throw $this->modelsError;
            }

            return $this->modelsPayload;
        }

        /** @var array<string, mixed> */
        public array $metricsPayload = ['metrics' => ['memory' => ['available_bytes' => null]]];

        public ?AgentException $metricsError = null;

        public int $metricsCalls = 0;

        public function hostMetrics(): array
        {
            $this->metricsCalls++;

            if ($this->metricsError !== null) {
                throw $this->metricsError;
            }

            return $this->metricsPayload;
        }

        /** @var list<array{action: string, service: string, identifier: string}> */
        public array $controlCalls = [];

        /** @var array<string, mixed> */
        public array $controlPayload = [
            'id' => 'op_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            'service_id' => 'lmstudio',
            'action' => 'load',
            'state' => 'queued',
            'accepted_at' => '2026-11-21T01:00:00Z',
            'started_at' => null,
            'finished_at' => null,
            'error_code' => null,
            'message' => null,
        ];

        public ?AgentException $controlError = null;

        /** @var list<array<string, int|bool>> */
        public array $controlOptions = [];

        public function startModelControl(
            string $serviceId,
            string $action,
            string $identifier,
            LmStudioLoadOptions $options = new LmStudioLoadOptions(),
        ): AgentOperation {
            $this->controlCalls[] = ['action' => $action, 'service' => $serviceId, 'identifier' => $identifier];
            $this->controlOptions[] = $options->payload();

            if ($this->controlError !== null) {
                throw $this->controlError;
            }

            $payload = $this->controlPayload;
            $payload['service_id'] = $serviceId;
            $payload['action'] = $action;

            return AgentOperation::fromPayload($payload);
        }

        /** @var list<array{service: string, model: string, instance: string}> */
        public array $swapCalls = [];

        /** @var list<array<string, int|bool>> */
        public array $swapOptions = [];

        public function startModelSwap(
            string $serviceId,
            string $model,
            string $instanceId,
            LmStudioLoadOptions $options = new LmStudioLoadOptions(),
        ): AgentOperation {
            $this->swapCalls[] = [
                'service' => $serviceId,
                'model' => $model,
                'instance' => $instanceId,
            ];
            $this->swapOptions[] = $options->payload();

            if ($this->controlError !== null) {
                throw $this->controlError;
            }

            $payload = $this->controlPayload;
            $payload['service_id'] = $serviceId;
            $payload['action'] = 'swap';

            return AgentOperation::fromPayload($payload);
        }

        /** @var list<array{service: string, model: string, context_length: int|null}> */
        public array $estimateCalls = [];

        /** @var array<string, mixed> */
        public array $estimatePayload = ['estimate' => null, 'message' => 'No estimate configured.'];

        public function estimateModel(string $serviceId, string $model, ?int $contextLength): array
        {
            $this->estimateCalls[] = [
                'service' => $serviceId,
                'model' => $model,
                'context_length' => $contextLength,
            ];

            return $this->estimatePayload;
        }

        /** @var list<string> */
        public array $operationCalls = [];

        /** @var array<string, mixed> */
        public array $operationPayload = [
            'id' => 'op_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            'service_id' => 'lmstudio',
            'action' => 'load',
            'state' => 'succeeded',
            'accepted_at' => '2026-11-21T01:00:00Z',
            'started_at' => '2026-11-21T01:00:00Z',
            'finished_at' => '2026-11-21T01:00:04Z',
            'error_code' => null,
            'message' => null,
        ];

        public ?AgentException $operationError = null;

        public function modelOperation(string $operationId): AgentOperation
        {
            $this->operationCalls[] = $operationId;

            if ($this->operationError !== null) {
                throw $this->operationError;
            }

            $payload = $this->operationPayload;
            $payload['id'] = $operationId;

            return AgentOperation::fromPayload($payload);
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

    function smokeService(FakeLiteLlmTransport $transport): LmStudioSmokeService
    {
        return new LmStudioSmokeService($transport);
    }

    /**
     * @param list<array<string, mixed>> $entries
     */
    function modelInfoResponse(array $entries): LiteLlmResponse
    {
        return new LiteLlmResponse(200, json_encode(
            ['data' => $entries],
            JSON_THROW_ON_ERROR,
        ), 3);
    }

    function freeTcpPort(): int
    {
        $socket = stream_socket_server('tcp://127.0.0.1:0', $errno, $error);
        if ($socket === false) {
            throw new RuntimeException('could not reserve a local test port: '.$error);
        }

        $name = stream_socket_get_name($socket, false);
        fclose($socket);
        $separator = is_string($name) ? strrpos($name, ':') : false;
        if ($separator === false) {
            throw new RuntimeException('could not determine the reserved test port');
        }

        return (int) substr($name, $separator + 1);
    }

    /**
     * Run a disposable PHP built-in server for a router script and pass its
     * base URL to the assertion. The server and temporary files are removed
     * afterwards.
     *
     * @param callable(string): void $assertion
     */
    function withTemporaryServer(string $routerSource, callable $assertion): void
    {
        $port = freeTcpPort();
        $dir = sys_get_temp_dir().'/nlp-litellm-'.bin2hex(random_bytes(4));
        if (! mkdir($dir)) {
            throw new RuntimeException('could not create the temporary server directory');
        }

        $router = $dir.'/router.php';
        if (file_put_contents($router, $routerSource) === false) {
            @rmdir($dir);
            throw new RuntimeException('could not write the temporary server router');
        }

        $process = proc_open(
            [PHP_BINARY, '-S', '127.0.0.1:'.$port, $router],
            [
                0 => ['pipe', 'r'],
                1 => ['file', $dir.'/server.out', 'a'],
                2 => ['file', $dir.'/server.err', 'a'],
            ],
            $pipes,
            $dir,
        );

        if (! is_resource($process)) {
            @unlink($router);
            @rmdir($dir);
            throw new RuntimeException('could not start the temporary test server');
        }

        if (isset($pipes[0]) && is_resource($pipes[0])) {
            fclose($pipes[0]);
        }

        try {
            $ready = false;
            for ($attempt = 0; $attempt < 50; $attempt++) {
                $socket = @fsockopen('127.0.0.1', $port, $errno, $error, 0.1);
                if ($socket !== false) {
                    fclose($socket);
                    $ready = true;
                    break;
                }
                usleep(50_000);
            }

            if (! $ready) {
                throw new RuntimeException('temporary test server did not start');
            }

            $assertion('http://127.0.0.1:'.$port);
        } finally {
            proc_terminate($process);
            proc_close($process);
            @unlink($router);
            @unlink($dir.'/server.out');
            @unlink($dir.'/server.err');
            @rmdir($dir);
        }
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

    test('model-map writes are root-admin only and return the route result', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = modelInfoResponse([
            [
                'model_name' => 'local-llm',
                'litellm_params' => [
                    'model' => 'openai/qwen/current',
                    'api_base' => 'http://127.0.0.1:1234/v1',
                ],
            ],
        ]);
        $transport->responses[] = new LiteLlmResponse(200, '{"model_id":"deployment-new"}', 1);
        $controller = new LiteLlmModelMapController(keyService($transport));

        $nonRoot = $controller->store(
            new \Illuminate\Http\Request(
                new class { public bool $root_admin = false; },
                ['alias' => 'local-tts', 'model' => 'qwen/tts'],
            ),
            service('sk-test'),
            settings(),
        );
        assertSame(403, $nonRoot->getStatusCode());
        assertSame([], $transport->calls);

        $notMapped = $controller->store(
            new \Illuminate\Http\Request(
                new class { public bool $root_admin = true; },
                ['alias' => 'local-tts', 'model' => 'qwen/tts'],
            ),
            new LaunchpadService(8, \Illuminate\Support\Facades\Crypt::encryptString('sk-test'), 'link', null),
            settings(),
        );
        assertSame(404, $notMapped->getStatusCode());
        assertSame([], $transport->calls);

        $response = $controller->store(
            new \Illuminate\Http\Request(
                new class { public bool $root_admin = true; },
                ['alias' => 'local-tts', 'model' => 'qwen/tts'],
            ),
            service('sk-test'),
            settings(),
        );
        $body = $response->getData(true);

        assertSame(200, $response->getStatusCode());
        assertSame('no-store, private', $response->getHeaders()['Cache-Control'] ?? null);
        assertSame('created', $body['action'] ?? null);
        assertSame('local-tts', $body['alias'] ?? null);
        assertSame('openai/qwen/tts', $body['upstream'] ?? null);
        assertSame(2, count($transport->calls));

        $invalid = $controller->store(
            new \Illuminate\Http\Request(
                new class { public bool $root_admin = true; },
                ['alias' => 'bad alias', 'model' => 'qwen/tts'],
            ),
            service('sk-test'),
            settings(),
        );
        assertSame(422, $invalid->getStatusCode());
        assertSame('invalid_alias', $invalid->getData(true)['error']['code'] ?? null);
        assertSame(2, count($transport->calls));
    });

    test('smoke endpoint is root-admin only and returns a no-store probe result', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $transport->chatResponses[] = new LiteLlmResponse(200, json_encode([
            'choices' => [['message' => ['content' => 'pong']]],
        ], JSON_THROW_ON_ERROR), 55);
        $controller = new LmStudioSmokeController(smokeService($transport));

        $nonRoot = $controller(
            new \Illuminate\Http\Request(
                new class { public bool $root_admin = false; },
                ['model' => 'local-llm', 'alias' => 'local-chat'],
            ),
            service('sk-test'),
            settings(),
            new ApiKeyVault(),
        );
        assertSame(403, $nonRoot->getStatusCode());
        assertSame([], $transport->chatCalls);

        $notMapped = $controller(
            new \Illuminate\Http\Request(
                new class { public bool $root_admin = true; },
                ['model' => 'local-llm', 'alias' => 'local-chat'],
            ),
            new LaunchpadService(8, \Illuminate\Support\Facades\Crypt::encryptString('sk-test'), 'link', null),
            settings(),
            new ApiKeyVault(),
        );
        assertSame(404, $notMapped->getStatusCode());
        assertSame([], $transport->chatCalls);

        $response = $controller(
            new \Illuminate\Http\Request(
                new class { public bool $root_admin = true; },
                ['model' => 'local-llm', 'alias' => 'local-chat'],
            ),
            service('sk-test'),
            settings(),
            new ApiKeyVault(),
        );
        $body = $response->getData(true);

        assertSame(200, $response->getStatusCode());
        assertSame('no-store, private', $response->getHeaders()['Cache-Control'] ?? null);
        assertSame(true, $body['ok'] ?? null);
        assertSame('litellm', $body['route'] ?? null);
        assertSame('pong', $body['response'] ?? null);
        assertSame(55, $body['latency_ms'] ?? null);
        assertSame(1, count($transport->chatCalls));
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

    test('model alias creation copies the local API base without any upstream credential', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = modelInfoResponse([
            [
                'model_name' => 'local-llm',
                'litellm_params' => [
                    'model' => 'openai/qwen/qwen3.8-27b',
                    'api_base' => 'http://127.0.0.1:1234/v1',
                    'api_key' => 'sk-upstream-secret',
                ],
            ],
        ]);
        $transport->responses[] = new LiteLlmResponse(200, '{"model_id":"deployment-new"}', 2);

        $result = keyService($transport)->upsertModelAlias(
            'qwen-local',
            'qwen/qwen3.8-27b-instruct',
            settings(),
        );

        assertSame('created', $result['action']);
        assertSame('qwen-local', $result['alias']);
        assertSame('openai/qwen/qwen3.8-27b-instruct', $result['upstream']);
        assertSame(2, count($transport->calls));
        assertSame('/model/info', $transport->calls[0]['path']);
        assertSame('/model/new', $transport->calls[1]['path']);
        assertSame('POST', $transport->calls[1]['method']);
        assertSame('sk-management-secret', $transport->calls[1]['key']);
        assertSame('qwen-local', $transport->calls[1]['payload']['model_name']);
        assertSame(
            'openai/qwen/qwen3.8-27b-instruct',
            $transport->calls[1]['payload']['litellm_params']['model'],
        );
        assertSame(
            'http://127.0.0.1:1234/v1',
            $transport->calls[1]['payload']['litellm_params']['api_base'],
        );
        assertTrue(
            ! array_key_exists('api_key', $transport->calls[1]['payload']['litellm_params']),
            'the upstream credential must not be copied into the new route',
        );
        assertTrue(
            ! str_contains(json_encode($result, JSON_THROW_ON_ERROR), 'sk-upstream-secret'),
            'upstream secret leaked',
        );
    });

    test('model alias repair updates one existing deployment and preserves its connection', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = modelInfoResponse([
            [
                'model_name' => 'local-llm',
                'model_info' => ['id' => 'deployment-old'],
                'litellm_params' => [
                    'model' => 'openai/qwen/old-model',
                    'api_base' => 'http://127.0.0.1:1234/v1',
                ],
            ],
        ]);
        $transport->responses[] = new LiteLlmResponse(200, '{"ok":true}', 1);

        $result = keyService($transport)->upsertModelAlias('local-llm', 'qwen/new-model', settings());

        assertSame('updated', $result['action']);
        assertSame('openai/qwen/new-model', $result['upstream']);
        assertSame(2, count($transport->calls));
        assertSame('/model/update', $transport->calls[1]['path']);
        assertSame('POST', $transport->calls[1]['method']);
        assertSame('deployment-old', $transport->calls[1]['payload']['model_info']['id']);
        assertSame(
            'openai/qwen/new-model',
            $transport->calls[1]['payload']['litellm_params']['model'],
        );
        assertSame(
            ['model' => 'openai/qwen/new-model'],
            $transport->calls[1]['payload']['litellm_params'],
        );
    });

    test('model alias already pointing at the inventory model is a no-op', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = modelInfoResponse([
            [
                'model_name' => 'local-llm',
                'model_info' => ['id' => 'deployment-current'],
                'litellm_params' => ['model' => 'openai/qwen/current'],
            ],
        ]);

        $result = keyService($transport)->upsertModelAlias('local-llm', 'qwen/current', settings());

        assertSame('unchanged', $result['action']);
        assertSame('openai/qwen/current', $result['upstream']);
        assertSame(1, count($transport->calls));
    });

    test('model alias repair refuses an alias with multiple deployments', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = modelInfoResponse([
            [
                'model_name' => 'local-llm',
                'model_info' => ['id' => 'deployment-a'],
                'litellm_params' => ['model' => 'openai/model-a'],
            ],
            [
                'model_name' => 'local-llm',
                'model_info' => ['id' => 'deployment-b'],
                'litellm_params' => ['model' => 'openai/model-b'],
            ],
        ]);

        assertKeyException(
            fn () => keyService($transport)->upsertModelAlias('local-llm', 'model-c', settings()),
            'ambiguous_alias',
            409,
        );
        assertSame(1, count($transport->calls));
    });

    test('model alias repair explains a config-managed route', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = modelInfoResponse([
            [
                'model_name' => 'local-llm',
                'litellm_params' => ['model' => 'openai/model-a'],
            ],
        ]);

        $exception = assertKeyException(
            fn () => keyService($transport)->upsertModelAlias('local-llm', 'model-b', settings()),
            'model_config_managed',
            422,
        );

        assertTrue(str_contains($exception->getMessage(), 'config.yaml'), 'config message');
        assertSame(1, count($transport->calls));
    });

    test('model alias creation needs one local route for its API base', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = modelInfoResponse([
            [
                'model_name' => 'cloud-model',
                'litellm_params' => ['model' => 'azure/deployment'],
            ],
        ]);

        assertKeyException(
            fn () => keyService($transport)->upsertModelAlias('local-new', 'local-new', settings()),
            'route_template_unavailable',
            422,
        );
        assertSame(1, count($transport->calls));
    });

    test('model alias creation explains a LiteLLM without database-backed models', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $transport->responses[] = modelInfoResponse([
            [
                'model_name' => 'local-llm',
                'litellm_params' => [
                    'model' => 'openai/qwen/current',
                    'api_base' => 'http://127.0.0.1:1234/v1',
                ],
            ],
        ]);
        $transport->responses[] = new LiteLlmResponse(
            500,
            '{"detail":{"error":"No DB Connected. Set STORE_MODEL_IN_DB=True."}}',
            1,
        );

        $exception = assertKeyException(
            fn () => keyService($transport)->upsertModelAlias('local-new', 'local-new', settings()),
            'model_management_unavailable',
            422,
        );

        assertTrue(str_contains($exception->getMessage(), 'STORE_MODEL_IN_DB'), 'setup message');
        assertSame(2, count($transport->calls));
    });

    test('model alias input is validated before any outbound request', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();

        assertKeyException(
            fn () => keyService($transport)->upsertModelAlias('bad alias', 'local-model', settings()),
            'invalid_alias',
            422,
        );
        assertKeyException(
            fn () => keyService($transport)->upsertModelAlias('local-alias', "bad\nmodel", settings()),
            'invalid_model',
            422,
        );
        assertSame([], $transport->calls);
    });

    test('smoke test uses the routed LiteLLM alias and returns the reply and latency', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $transport->chatResponses[] = new LiteLlmResponse(200, json_encode([
            'choices' => [['message' => ['content' => 'pong']]],
        ], JSON_THROW_ON_ERROR), 120);

        $result = smokeService($transport)->run(
            service('sk-test'),
            settings(),
            new ApiKeyVault(),
            'local-llm',
            'local-chat',
        );

        assertSame(true, $result['ok']);
        assertSame('litellm', $result['route']);
        assertSame('local-chat', $result['alias']);
        assertSame('pong', $result['response']);
        assertSame(120, $result['latency_ms']);
        assertSame(200, $result['http_status']);
        assertSame(null, $result['error']);
        assertSame(1, count($transport->chatCalls));
        assertSame('http://host.docker.internal:4000', $transport->chatCalls[0]['base']);
        assertSame('sk-test', $transport->chatCalls[0]['key']);
        assertSame(LmStudioSmokeService::TIMEOUT_MS, $transport->chatCalls[0]['timeout']);
        assertSame('local-chat', $transport->chatCalls[0]['payload']['model']);
        assertSame(LmStudioSmokeService::MAX_TOKENS, $transport->chatCalls[0]['payload']['max_tokens']);
        assertSame(LmStudioSmokeService::PROMPT, $transport->chatCalls[0]['payload']['messages'][0]['content']);
    });

    test('smoke test uses direct LM Studio for an unrouted model', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'lmstudio_base_url' => 'http://127.0.0.1:1234',
        ];
        $transport = new FakeLiteLlmTransport();
        $transport->chatResponses[] = new LiteLlmResponse(200, json_encode([
            'choices' => [['message' => ['content' => 'pong']]],
        ], JSON_THROW_ON_ERROR), 80);

        $result = smokeService($transport)->run(
            service(),
            settings(),
            new ApiKeyVault(),
            'local-llm',
        );

        assertSame(true, $result['ok']);
        assertSame('lmstudio', $result['route']);
        assertSame(null, $result['alias']);
        assertSame('pong', $result['response']);
        assertSame(80, $result['latency_ms']);
        assertSame('http://127.0.0.1:1234', $transport->chatCalls[0]['base']);
        assertSame(null, $transport->chatCalls[0]['key']);
        assertSame('local-llm', $transport->chatCalls[0]['payload']['model']);
    });

    test('smoke test reports a routing error with latency and upstream detail', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $transport->chatResponses[] = new LiteLlmResponse(404, json_encode([
            'error' => ['message' => 'Invalid model name passed in model=local-chat'],
        ], JSON_THROW_ON_ERROR), 42);

        $result = smokeService($transport)->run(
            service('sk-test'),
            settings(),
            new ApiKeyVault(),
            'local-llm',
            'local-chat',
        );

        assertSame(false, $result['ok']);
        assertSame('model_not_found', $result['error_code']);
        assertSame(42, $result['latency_ms']);
        assertSame(404, $result['http_status']);
        assertTrue(str_contains((string) $result['error'], 'could not route alias local-chat'), 'routing error');
        assertTrue(str_contains((string) $result['error'], 'Invalid model name'), 'upstream detail');
    });

    test('smoke test reports a timeout and an empty assistant response', function (): void {
        resetState();
        $timeout = new FakeLiteLlmTransport();
        $timeout->chatResponses[] = new LiteLlmResponse(0, '', 240, 'timeout');
        $timedOut = smokeService($timeout)->run(
            service('sk-test'),
            settings(),
            new ApiKeyVault(),
            'local-llm',
            'local-chat',
        );

        assertSame(false, $timedOut['ok']);
        assertSame('upstream_timeout', $timedOut['error_code']);
        assertTrue(str_contains((string) $timedOut['error'], '20-second'), 'timeout message');

        $empty = new FakeLiteLlmTransport();
        $empty->chatResponses[] = new LiteLlmResponse(200, json_encode([
            'choices' => [['message' => ['content' => '']]],
        ], JSON_THROW_ON_ERROR), 30);
        $emptyResult = smokeService($empty)->run(
            service('sk-test'),
            settings(),
            new ApiKeyVault(),
            'local-llm',
            'local-chat',
        );

        assertSame(false, $emptyResult['ok']);
        assertSame('empty_response', $emptyResult['error_code']);
        assertSame(200, $emptyResult['http_status']);
    });

    test('smoke test reports missing LiteLLM credentials without an outbound request', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();

        $result = smokeService($transport)->run(
            service(),
            settings(),
            new ApiKeyVault(),
            'local-llm',
            'local-chat',
        );

        assertSame(false, $result['ok']);
        assertSame('litellm_key_missing', $result['error_code']);
        assertSame([], $transport->chatCalls);
    });

    test('smoke test explains the direct path when LM Studio is agent-only', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'agent_lmstudio_service_id' => 'lmstudio',
        ];
        $transport = new FakeLiteLlmTransport();

        $result = smokeService($transport)->run(
            service(),
            settings(),
            new ApiKeyVault(),
            'local-llm',
        );

        assertSame(false, $result['ok']);
        assertSame('lmstudio_not_configured', $result['error_code']);
        assertTrue(str_contains((string) $result['error'], 'Route this model through LiteLLM'), 'agent-only guidance');
        assertSame([], $transport->chatCalls);
    });

    test('smoke test validates its model and alias before requesting', function (): void {
        resetState();
        $transport = new FakeLiteLlmTransport();
        $service = smokeService($transport);

        assertSame('invalid_model', $service->run(
            service('sk-test'), settings(), new ApiKeyVault(), '', 'local-chat',
        )['error_code']);
        assertSame('invalid_alias', $service->run(
            service('sk-test'), settings(), new ApiKeyVault(), 'local-llm', 'bad alias',
        )['error_code']);
        assertSame([], $transport->chatCalls);
    });

    test('curl transport accepts a realistic model map while still bounding oversized responses', function (): void {
        $port = freeTcpPort();
        $dir = sys_get_temp_dir().'/nlp-litellm-'.bin2hex(random_bytes(4));
        assertTrue(mkdir($dir), 'create temporary server directory');

        $router = $dir.'/router.php';
        file_put_contents($router, <<<'PHP'
<?php
if (($_SERVER['REQUEST_URI'] ?? '') === '/too-large') {
    header('Content-Type: text/plain');
    echo str_repeat('x', 3 * 1024 * 1024);
    return;
}
$blob = str_repeat('x', 9000);
$entries = [];
for ($i = 0; $i < 10; $i++) {
    $entries[] = [
        'model_name' => 'local-'.$i,
        'litellm_params' => [
            'model' => 'openai/model-'.$i,
            'api_base' => 'http://127.0.0.1:1234/v1',
            'metadata' => ['note' => $blob],
        ],
    ];
}
header('Content-Type: application/json');
echo json_encode(['data' => $entries], JSON_THROW_ON_ERROR);
PHP);

        $process = proc_open(
            [PHP_BINARY, '-S', '127.0.0.1:'.$port, $router],
            [
                0 => ['pipe', 'r'],
                1 => ['file', $dir.'/server.out', 'a'],
                2 => ['file', $dir.'/server.err', 'a'],
            ],
            $pipes,
            $dir,
        );
        assertTrue(is_resource($process), 'start temporary test server');
        if (isset($pipes[0]) && is_resource($pipes[0])) {
            fclose($pipes[0]);
        }

        try {
            $ready = false;
            for ($attempt = 0; $attempt < 50; $attempt++) {
                $socket = @fsockopen('127.0.0.1', $port, $errno, $error, 0.1);
                if ($socket !== false) {
                    fclose($socket);
                    $ready = true;
                    break;
                }
                usleep(50_000);
            }
            assertTrue($ready, 'temporary test server did not start');

            $client = new \NuLaunchpad\Services\LiteLlm\CurlLiteLlmTransport();
            $response = $client->request(
                'GET',
                'http://127.0.0.1:'.$port,
                '/model/info',
                'sk-management-secret',
            );

            assertSame(200, $response->status);
            assertSame(null, $response->error);
            assertTrue(strlen($response->body) > 65536, 'payload must exceed the old 64 KiB cap');
            $decoded = json_decode($response->body, true, 512, JSON_THROW_ON_ERROR);
            assertSame(10, count($decoded['data']));

            $oversized = $client->request(
                'GET',
                'http://127.0.0.1:'.$port,
                '/too-large',
                'sk-management-secret',
            );

            assertSame('response_too_large', $oversized->error);
            assertTrue(strlen($oversized->body) <= 2 * 1024 * 1024, 'oversized body must stay bounded');
        } finally {
            proc_terminate($process);
            proc_close($process);
            @unlink($router);
            @unlink($dir.'/server.out');
            @unlink($dir.'/server.err');
            @rmdir($dir);
        }
    });

    test('real curl transport classifies a connected slow unload as timeout', function (): void {
        $router = <<<'PHP'
<?php
if (($_SERVER['REQUEST_URI'] ?? '') === '/api/v1/models/unload'
    && ($_SERVER['REQUEST_METHOD'] ?? '') === 'POST') {
    sleep(2);
    header('Content-Type: application/json');
    echo json_encode(['instance_id' => 'local-llm', 'status' => 'unloaded']);
    return;
}
http_response_code(404);
PHP;

        withTemporaryServer($router, function (string $base): void {
            $client = new \NuLaunchpad\Services\LiteLlm\CurlLiteLlmTransport();
            $response = $client->unloadModel($base, 'local-llm', 300);

            assertSame('timeout', $response->error);
            assertSame(0, $response->status);
            assertTrue($response->latencyMs >= 250, 'a connected unload must wait for its timeout');
        });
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

    test('LM Studio inventory reads through the signed host agent when configured', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'agent_lmstudio_service_id' => 'lmstudio',
            'lmstudio_base_url' => '',
        ];
        $http = new FakeLiteLlmTransport();
        $agent = new FakeAgentInventoryClient();
        $agent->modelsPayload = [
            'message' => null,
            'load_timeout_ms' => 180000,
            'models' => [
                ['id' => 'google/gemma-4-e4b', 'type' => 'vlm', 'state' => 'not-loaded', 'quantization' => '8bit', 'max_context_length' => 131072],
                ['id' => 'text-embedding-nomic-embed-text-v1.5', 'type' => 'embeddings', 'state' => 'loaded', 'quantization' => 'Q4_K_M', 'max_context_length' => 2048, 'context_length' => 512],
            ],
        ];

        $inventory = (new LmStudioModelService($http, $agent))->inventory(settings());

        assertSame(null, $inventory['message']);
        assertSame('google/gemma-4-e4b', $inventory['models'][0]['id']);
        assertSame('loaded', $inventory['models'][1]['state']);
        assertSame(131072, $inventory['models'][0]['max_context_length']);
        assertSame(null, $inventory['models'][0]['context_length']);
        assertSame(512, $inventory['models'][1]['context_length']);
        assertSame(180000, $inventory['load_timeout_ms']);
        assertSame(['lmstudio'], $agent->modelCalls);
        assertSame(1, $agent->hostCalls);
        assertSame([], $http->inventoryCalls);
    });

    test('LM Studio inventory passes through the host agent upstream message', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'agent_lmstudio_service_id' => 'lmstudio',
        ];
        $agent = new FakeAgentInventoryClient();
        $agent->modelsPayload = [
            'message' => 'LM Studio returned HTTP 503 for its model list.',
            'models' => [],
        ];

        $inventory = (new LmStudioModelService(new FakeLiteLlmTransport(), $agent))->inventory(settings());

        assertSame([], $inventory['models']);
        assertSame('LM Studio returned HTTP 503 for its model list.', $inventory['message']);
    });

    test('LM Studio inventory reports host agent version skew without a models call', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'agent_lmstudio_service_id' => 'lmstudio',
        ];
        $agent = new FakeAgentInventoryClient();
        $agent->hostPayload = ['capabilities' => ['health.http', 'health.launchd']];

        $inventory = (new LmStudioModelService(new FakeLiteLlmTransport(), $agent))->inventory(settings());

        assertSame([], $inventory['models']);
        assertTrue(str_contains((string) $inventory['message'], 'inventory.http'), 'missing capability message');
        assertSame([], $agent->modelCalls);
    });

    test('LM Studio model load runs through the signed host agent when configured', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'agent_lmstudio_service_id' => 'lmstudio',
        ];
        $http = new FakeLiteLlmTransport();
        $agent = new FakeAgentInventoryClient();
        $agent->hostPayload = ['capabilities' => ['health.http', 'inventory.http', 'models.control']];

        $result = (new LmStudioModelService($http, $agent))->load(settings(), 'local-llm');

        assertSame(null, $result['result']);
        assertSame('queued', $result['operation']['state']);
        assertSame('load', $result['operation']['action']);
        assertSame(
            [['action' => 'load', 'service' => 'lmstudio', 'identifier' => 'local-llm']],
            $agent->controlCalls,
        );
        assertSame([], $http->controlCalls);
    });

    test('LM Studio model swap runs through the signed host agent as one operation', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'agent_lmstudio_service_id' => 'lmstudio',
        ];
        $http = new FakeLiteLlmTransport();
        $agent = new FakeAgentInventoryClient();
        $agent->hostPayload = ['capabilities' => ['models.control', 'models.swap']];

        $result = (new LmStudioModelService($http, $agent))->swap(
            settings(),
            'local-tts',
            'local-llm',
            new LmStudioLoadOptions(contextLength: 8192, flashAttention: true),
        );

        assertSame(null, $result['result']);
        assertSame('queued', $result['operation']['state']);
        assertSame('swap', $result['operation']['action']);
        assertSame(
            [['service' => 'lmstudio', 'model' => 'local-tts', 'instance' => 'local-llm']],
            $agent->swapCalls,
        );
        assertSame(
            [['context_length' => 8192, 'flash_attention' => true]],
            $agent->swapOptions,
        );
        assertSame([], $agent->controlCalls);
        assertSame([], $http->controlCalls);
    });

    test('LM Studio model swap requires the models.swap agent capability', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'agent_lmstudio_service_id' => 'lmstudio',
        ];
        $agent = new FakeAgentInventoryClient();
        $agent->hostPayload = ['capabilities' => ['models.control']];

        $result = (new LmStudioModelService(new FakeLiteLlmTransport(), $agent))->swap(
            settings(),
            'local-tts',
            'local-llm',
        );

        assertTrue(str_contains((string) $result['result']['message'], 'models.swap'), 'missing swap capability message');
        assertSame([], $agent->swapCalls);
    });

    test('LM Studio swap controller queues without the load-only memory conflict check', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'agent_lmstudio_service_id' => 'lmstudio',
        ];
        $agent = new FakeAgentInventoryClient();
        $agent->hostPayload = ['capabilities' => ['models.control', 'models.swap', 'metrics.host']];
        $agent->modelsPayload = [
            'message' => null,
            'models' => [[
                'id' => 'local-tts',
                'type' => 'llm',
                'state' => 'not-loaded',
                'quantization' => 'Q4',
                'size_bytes' => 32212254720,
            ]],
        ];
        $agent->metricsPayload = ['metrics' => ['memory' => ['available_bytes' => 1073741824]]];

        $controller = new LmStudioModelControlController(
            new LmStudioModelService(new FakeLiteLlmTransport(), $agent),
        );
        $response = $controller->swap(
            new \Illuminate\Http\Request(
                new class { public bool $root_admin = true; },
                ['model' => 'local-tts', 'instance_id' => 'local-llm'],
            ),
            service('sk-test'),
            settings(),
        );

        assertSame(202, $response->getStatusCode());
        assertSame(0, $agent->metricsCalls);
        assertSame(
            [['service' => 'lmstudio', 'model' => 'local-tts', 'instance' => 'local-llm']],
            $agent->swapCalls,
        );
    });

    test('LM Studio operation status is read through the signed host agent', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'agent_lmstudio_service_id' => 'lmstudio',
        ];
        $agent = new FakeAgentInventoryClient();
        $agent->hostPayload = ['capabilities' => ['models.control']];

        $result = (new LmStudioModelService(new FakeLiteLlmTransport(), $agent))->operation(
            settings(),
            'op_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
        );

        assertSame('succeeded', $result['operation']['state']);
        assertSame(['op_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa'], $agent->operationCalls);
    });

    test('LM Studio operation polling requires an agent service ID', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'agent_lmstudio_service_id' => '',
        ];
        $agent = new FakeAgentInventoryClient();

        try {
            (new LmStudioModelService(new FakeLiteLlmTransport(), $agent))->operation(
                settings(),
                'op_aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa',
            );
            throw new RuntimeException('operation polling without an agent was accepted');
        } catch (AgentException $exception) {
            assertSame('agent_not_configured', $exception->errorCode);
            assertSame([], $agent->operationCalls);
        }
    });

    test('LM Studio refuses a load that does not fit in available memory', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'agent_lmstudio_service_id' => 'lmstudio',
        ];
        $agent = new FakeAgentInventoryClient();
        $agent->hostPayload = ['capabilities' => ['models.control', 'metrics.host']];
        $agent->modelsPayload = [
            'message' => null,
            'models' => [[
                'id' => 'local-llm',
                'type' => 'llm',
                'state' => 'not-loaded',
                'quantization' => 'Q4',
                'size_bytes' => 30028713676,
            ]],
        ];
        $agent->metricsPayload = ['metrics' => ['memory' => ['available_bytes' => 10737418240]]];

        $conflict = (new LmStudioModelService(new FakeLiteLlmTransport(), $agent))->memoryConflict(
            settings(),
            'local-llm',
        );

        assertTrue(is_string($conflict), 'expected an insufficient-memory message');
        assertTrue(str_contains($conflict, 'needs'), 'message should name the model size');
        assertTrue(str_contains($conflict, 'available'), 'message should name available memory');
    });

    test('LM Studio allows a load that fits in available memory', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'agent_lmstudio_service_id' => 'lmstudio',
        ];
        $agent = new FakeAgentInventoryClient();
        $agent->hostPayload = ['capabilities' => ['models.control', 'metrics.host']];
        $agent->modelsPayload = [
            'message' => null,
            'models' => [[
                'id' => 'local-llm',
                'type' => 'llm',
                'state' => 'not-loaded',
                'quantization' => 'Q4',
                'size_bytes' => 10737418240,
            ]],
        ];
        $agent->metricsPayload = ['metrics' => ['memory' => ['available_bytes' => 34359738368]]];

        assertSame(null, (new LmStudioModelService(new FakeLiteLlmTransport(), $agent))->memoryConflict(
            settings(),
            'local-llm',
        ));
    });

    test('LM Studio applies the configured reserve to the fit estimate', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'agent_lmstudio_service_id' => 'lmstudio',
            'agent_model_memory_reserve_mb' => 4096,
        ];
        $agent = new FakeAgentInventoryClient();
        $agent->hostPayload = ['capabilities' => ['models.control', 'metrics.host']];
        $agent->modelsPayload = [
            'message' => null,
            'models' => [[
                'id' => 'local-llm',
                'type' => 'llm',
                'state' => 'not-loaded',
                'quantization' => 'Q4',
                'size_bytes' => 13958643712,
            ]],
        ];
        $agent->metricsPayload = ['metrics' => ['memory' => ['available_bytes' => 17179869184]]];

        $conflict = (new LmStudioModelService(new FakeLiteLlmTransport(), $agent))->memoryConflict(
            settings(),
            'local-llm',
        );

        assertTrue(is_string($conflict), 'expected a reserve-aware insufficient-memory message');
        assertTrue(str_contains($conflict, '4.0 GiB memory reserve'), 'message should name the reserve');
        assertTrue(str_contains($conflict, '12.0 GiB is usable'), 'message should name usable memory');
    });

    test('LM Studio allows an explicit override of the memory fit check', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'agent_lmstudio_service_id' => 'lmstudio',
        ];
        $agent = new FakeAgentInventoryClient();
        $agent->hostPayload = ['capabilities' => ['models.control', 'metrics.host']];
        $agent->modelsPayload = [
            'message' => null,
            'models' => [[
                'id' => 'local-llm',
                'type' => 'llm',
                'state' => 'not-loaded',
                'quantization' => 'Q4',
                'size_bytes' => 32212254720,
            ]],
        ];
        $agent->metricsPayload = ['metrics' => ['memory' => ['available_bytes' => 10737418240]]];

        $service = new LmStudioModelService(new FakeLiteLlmTransport(), $agent);

        assertSame(null, $service->memoryConflict(settings(), 'local-llm', true));
        assertSame(0, $agent->hostCalls);
        assertTrue(is_string($service->memoryConflict(settings(), 'local-llm')), 'the non-override check should still refuse');
    });

    test('LM Studio model load controller passes an explicit memory override', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'agent_lmstudio_service_id' => 'lmstudio',
        ];
        $agent = new FakeAgentInventoryClient();
        $agent->hostPayload = ['capabilities' => ['models.control', 'metrics.host']];
        $agent->modelsPayload = [
            'message' => null,
            'models' => [[
                'id' => 'local-llm',
                'type' => 'llm',
                'state' => 'not-loaded',
                'quantization' => 'Q4',
                'size_bytes' => 32212254720,
            ]],
        ];
        $agent->metricsPayload = ['metrics' => ['memory' => ['available_bytes' => 10737418240]]];

        $controller = new LmStudioModelControlController(
            new LmStudioModelService(new FakeLiteLlmTransport(), $agent),
        );

        $withoutOverride = $controller->load(
            new \Illuminate\Http\Request(
                new class { public bool $root_admin = true; },
                ['model' => 'local-llm'],
            ),
            service('sk-test'),
            settings(),
        );

        assertSame(409, $withoutOverride->getStatusCode());
        assertSame([], $agent->controlCalls);

        $withOverride = $controller->load(
            new \Illuminate\Http\Request(
                new class { public bool $root_admin = true; },
                ['model' => 'local-llm', 'override' => true],
            ),
            service('sk-test'),
            settings(),
        );

        assertSame(202, $withOverride->getStatusCode());
        assertSame(1, count($agent->controlCalls));
        assertSame('local-llm', $agent->controlCalls[0]['identifier']);
    });

    test('LM Studio does not read host metrics when the model size is unknown', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'agent_lmstudio_service_id' => 'lmstudio',
        ];
        $agent = new FakeAgentInventoryClient();
        $agent->hostPayload = ['capabilities' => ['models.control', 'metrics.host']];
        $agent->modelsPayload = [
            'message' => null,
            'models' => [[
                'id' => 'local-llm',
                'type' => 'llm',
                'state' => 'not-loaded',
                'quantization' => 'Q4',
            ]],
        ];

        $conflict = (new LmStudioModelService(new FakeLiteLlmTransport(), $agent))->memoryConflict(
            settings(),
            'local-llm',
        );

        assertSame(null, $conflict);
        assertSame(1, count($agent->modelCalls));
        assertSame(0, $agent->metricsCalls);
    });

    test('LM Studio only accepts a memory override on load', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'agent_lmstudio_service_id' => 'lmstudio',
        ];
        $agent = new FakeAgentInventoryClient();
        $agent->hostPayload = ['capabilities' => ['models.control', 'metrics.host']];
        $controller = new LmStudioModelControlController(
            new LmStudioModelService(new FakeLiteLlmTransport(), $agent),
        );

        $loadRequest = new \Illuminate\Http\Request(
            new class { public bool $root_admin = true; },
            ['model' => 'local-llm'],
        );
        $controller->load($loadRequest, service('sk-test'), settings());
        assertTrue(array_key_exists('override', $loadRequest->rules), 'load must validate an override');

        $unloadRequest = new \Illuminate\Http\Request(
            new class { public bool $root_admin = true; },
            ['instance_id' => 'local-llm'],
        );
        $controller->unload($unloadRequest, service('sk-test'), settings());
        assertTrue(! array_key_exists('override', $unloadRequest->rules), 'unload must not accept an override');
    });

    test('LM Studio refuses an oversized model when availability reads zero', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'agent_lmstudio_service_id' => 'lmstudio',
        ];
        $agent = new FakeAgentInventoryClient();
        $agent->hostPayload = ['capabilities' => ['models.control', 'metrics.host']];
        $agent->modelsPayload = [
            'message' => null,
            'models' => [[
                'id' => 'local-llm',
                'type' => 'llm',
                'state' => 'not-loaded',
                'quantization' => 'Q4',
                'size_bytes' => 30028713676,
            ]],
        ];
        $agent->metricsPayload = ['metrics' => ['memory' => ['available_bytes' => 0]]];

        $conflict = (new LmStudioModelService(new FakeLiteLlmTransport(), $agent))->memoryConflict(
            settings(),
            'local-llm',
        );

        assertTrue(is_string($conflict), 'zero availability must still refuse an oversized model');
        assertTrue(str_contains($conflict, '0 B'), 'message should report zero available memory');
    });

    test('LM Studio keeps a concurrent control conflict as a conflict', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'agent_lmstudio_service_id' => 'lmstudio',
        ];
        $agent = new FakeAgentInventoryClient();
        $agent->hostPayload = ['capabilities' => ['models.control']];
        $agent->controlError = new AgentException(
            'control_in_progress',
            'Another administrator is already loading or unloading a model on this host.',
            409,
        );

        try {
            (new LmStudioModelService(new FakeLiteLlmTransport(), $agent))->load(settings(), 'local-llm');
            throw new RuntimeException('a concurrent control conflict was accepted');
        } catch (AgentException $exception) {
            assertSame('control_in_progress', $exception->errorCode);
            assertSame(409, $exception->httpStatus);
        }
    });

    test('LM Studio model control requires the models.control agent capability', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'agent_lmstudio_service_id' => 'lmstudio',
        ];
        $agent = new FakeAgentInventoryClient();
        $agent->hostPayload = ['capabilities' => ['health.http', 'inventory.http']];

        $result = (new LmStudioModelService(new FakeLiteLlmTransport(), $agent))->unload(settings(), 'local-llm');

        assertTrue(str_contains((string) $result['result']['message'], 'models.control'), 'missing capability message');
        assertSame([], $agent->controlCalls);
    });

    test('LM Studio model control reaches the server directly without an agent', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'agent_lmstudio_service_id' => '',
            'lmstudio_base_url' => 'http://127.0.0.1:1234',
        ];
        $http = new FakeLiteLlmTransport();
        $http->controlResponses[] = new LiteLlmResponse(200, '{"instance_id":"local-llm"}', 5);

        $result = (new LmStudioModelService($http))->unload(settings(), 'local-llm');

        assertSame(null, $result['operation']);
        assertSame(null, $result['result']['message']);
        assertSame('unloaded', $result['result']['status']);
        assertSame(
            [['action' => 'unload', 'base' => 'http://127.0.0.1:1234', 'identifier' => 'local-llm']],
            $http->controlCalls,
        );
    });

    test('LM Studio direct load uses the configured model load timeout', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'agent_lmstudio_service_id' => '',
            'lmstudio_base_url' => 'http://127.0.0.1:1234',
        ];
        $http = new FakeLiteLlmTransport();
        $http->controlResponses[] = new LiteLlmResponse(200, '{"instance_id":"local-llm"}', 5);
        $http->controlResponses[] = new LiteLlmResponse(200, '{"instance_id":"local-llm"}', 5);

        $service = new LmStudioModelService($http);
        $service->load(settings(), 'local-llm');

        ExtensionSettingsRegistry::$settings['agent_model_load_timeout_ms'] = 240000;
        $service->load(settings(), 'local-llm');

        assertSame([180000, 240000], $http->loadTimeouts);
    });

    test('LM Studio clamps a direct load timeout to the supported range', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'agent_lmstudio_service_id' => '',
            'lmstudio_base_url' => 'http://127.0.0.1:1234',
            'agent_model_load_timeout_ms' => 1,
        ];
        $http = new FakeLiteLlmTransport();
        $http->controlResponses[] = new LiteLlmResponse(200, '{"instance_id":"local-llm"}', 5);
        $http->controlResponses[] = new LiteLlmResponse(200, '{"instance_id":"local-llm"}', 5);

        $service = new LmStudioModelService($http);
        $service->load(settings(), 'local-llm');

        ExtensionSettingsRegistry::$settings['agent_model_load_timeout_ms'] = 900000;
        $service->load(settings(), 'local-llm');

        assertSame([10000, 600000], $http->loadTimeouts);
    });

    test('LM Studio load options omit defaults and preserve an explicit flash-attention off', function (): void {
        assertSame([], (new LmStudioLoadOptions())->payload());
        assertSame(
            ['flash_attention' => false],
            (new LmStudioLoadOptions(flashAttention: false))->payload(),
        );
    });

    test('LM Studio direct load forwards the optional load settings', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'agent_lmstudio_service_id' => '',
            'lmstudio_base_url' => 'http://127.0.0.1:1234',
        ];
        $http = new FakeLiteLlmTransport();
        $http->inventoryResponses[] = new LiteLlmResponse(200, json_encode([
            'data' => [[
                'id' => 'local-llm',
                'type' => 'llm',
                'state' => 'not-loaded',
                'quantization' => 'Q4',
                'max_context_length' => 32768,
            ]],
        ], JSON_THROW_ON_ERROR), 5);
        $http->controlResponses[] = new LiteLlmResponse(200, '{"instance_id":"local-llm","status":"loaded"}', 5);

        (new LmStudioModelService($http))->load(settings(), 'local-llm', new LmStudioLoadOptions(
            contextLength: 65536,
            flashAttention: true,
            evalBatchSize: 512,
            numExperts: 8,
            offloadKvCacheToGpu: false,
        ));

        assertSame(
            [[
                'context_length' => 32768,
                'flash_attention' => true,
                'eval_batch_size' => 512,
                'num_experts' => 8,
                'offload_kv_cache_to_gpu' => false,
            ]],
            $http->loadOptions,
        );
    });

    test('LM Studio agent load forwards the optional load settings', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'agent_lmstudio_service_id' => 'lmstudio',
        ];
        $agent = new FakeAgentInventoryClient();
        $agent->hostPayload = ['capabilities' => ['inventory.http', 'models.control']];
        $agent->modelsPayload = [
            'message' => null,
            'models' => [[
                'id' => 'local-llm',
                'type' => 'llm',
                'state' => 'not-loaded',
                'quantization' => 'Q4',
                'max_context_length' => 8192,
            ]],
        ];

        (new LmStudioModelService(new FakeLiteLlmTransport(), $agent))->load(settings(), 'local-llm', new LmStudioLoadOptions(
            contextLength: 16384,
            flashAttention: true,
            evalBatchSize: 256,
            numExperts: 4,
            offloadKvCacheToGpu: true,
        ));

        assertSame(
            [[
                'context_length' => 8192,
                'flash_attention' => true,
                'eval_batch_size' => 256,
                'num_experts' => 4,
                'offload_kv_cache_to_gpu' => true,
            ]],
            $agent->controlOptions,
        );
    });

    test('LM Studio model load controller forwards the optional load settings', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'agent_lmstudio_service_id' => 'lmstudio',
        ];
        $agent = new FakeAgentInventoryClient();
        $agent->hostPayload = ['capabilities' => ['inventory.http', 'models.control']];
        $agent->modelsPayload = [
            'message' => null,
            'models' => [[
                'id' => 'local-llm',
                'type' => 'llm',
                'state' => 'not-loaded',
                'quantization' => 'Q4',
                'max_context_length' => 4096,
            ]],
        ];
        $controller = new LmStudioModelControlController(
            new LmStudioModelService(new FakeLiteLlmTransport(), $agent),
        );

        $request = new \Illuminate\Http\Request(
            new class { public bool $root_admin = true; },
            [
                'model' => 'local-llm',
                'context_length' => 100000,
                'flash_attention' => true,
                'eval_batch_size' => 512,
                'num_experts' => 8,
                'offload_kv_cache_to_gpu' => false,
            ],
        );
        $response = $controller->load($request, service('sk-test'), settings());

        assertSame(202, $response->getStatusCode());
        assertSame(['sometimes', 'integer', 'min:1'], $request->rules['eval_batch_size']);
        assertSame(['sometimes', 'integer', 'min:1'], $request->rules['num_experts']);
        assertSame(['sometimes', 'boolean'], $request->rules['offload_kv_cache_to_gpu']);
        assertSame(
            [[
                'context_length' => 4096,
                'flash_attention' => true,
                'eval_batch_size' => 512,
                'num_experts' => 8,
                'offload_kv_cache_to_gpu' => false,
            ]],
            $agent->controlOptions,
        );
    });

    test('LM Studio estimate asks the agent for the drafted context', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'agent_lmstudio_service_id' => 'lmstudio',
        ];
        $agent = new FakeAgentInventoryClient();
        $agent->hostPayload = ['capabilities' => ['inventory.http', 'models.control']];
        $agent->modelsPayload = [
            'message' => null,
            'models' => [[
                'id' => 'local-llm',
                'type' => 'llm',
                'state' => 'not-loaded',
                'quantization' => 'Q4',
                'max_context_length' => 32768,
            ]],
        ];
        $agent->estimatePayload = [
            'estimate' => [
                'model' => 'local-llm',
                'context_length' => 32768,
                'gpu_memory_bytes' => 1073741824,
                'total_memory_bytes' => 2147483648,
                'confidence' => 'LOW',
                'message' => 'This model may be loaded based on your resource guardrails settings.',
            ],
            'message' => null,
        ];

        $result = (new LmStudioModelService(new FakeLiteLlmTransport(), $agent))->estimate(
            settings(),
            'local-llm',
            65536,
        );

        assertSame(
            [['service' => 'lmstudio', 'model' => 'local-llm', 'context_length' => 32768]],
            $agent->estimateCalls,
        );
        assertSame('LOW', $result['estimate']['confidence']);
        assertSame(null, $result['message']);
    });

    test('LM Studio estimate explains that it needs the host agent', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'agent_lmstudio_service_id' => '',
        ];

        $result = (new LmStudioModelService(new FakeLiteLlmTransport()))->estimate(
            settings(),
            'local-llm',
            32768,
        );

        assertSame(null, $result['estimate']);
        assertTrue(
            is_string($result['message']) && str_contains($result['message'], 'host agent'),
            'the missing-agent estimate message did not mention the host agent',
        );
    });

    test('LM Studio model estimate controller forwards the drafted context', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'agent_lmstudio_service_id' => 'lmstudio',
        ];
        $agent = new FakeAgentInventoryClient();
        $agent->modelsPayload = [
            'message' => null,
            'models' => [[
                'id' => 'local-llm',
                'type' => 'llm',
                'state' => 'not-loaded',
                'quantization' => 'Q4',
                'max_context_length' => 4096,
            ]],
        ];
        $agent->estimatePayload = [
            'estimate' => ['model' => 'local-llm', 'total_memory_bytes' => 2147483648, 'confidence' => 'LOW'],
            'message' => null,
        ];
        $controller = new LmStudioModelControlController(
            new LmStudioModelService(new FakeLiteLlmTransport(), $agent),
        );
        $request = new \Illuminate\Http\Request(
            new class { public bool $root_admin = true; },
            ['model' => 'local-llm', 'context_length' => 100000],
        );

        $response = $controller->estimate($request, service('sk-test'), settings());

        assertSame(200, $response->getStatusCode());
        assertSame(4096, $agent->estimateCalls[0]['context_length']);
        assertSame(['sometimes', 'integer', 'min:1', 'max:10000000'], $request->rules['context_length']);
    });

    test('LM Studio direct load and unload report distinct timeouts', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'agent_lmstudio_service_id' => '',
            'lmstudio_base_url' => 'http://127.0.0.1:1234',
        ];
        $http = new FakeLiteLlmTransport();
        $http->controlResponses[] = new LiteLlmResponse(0, '', 180000, 'timeout');
        $http->controlResponses[] = new LiteLlmResponse(0, '', 15000, 'timeout');

        $service = new LmStudioModelService($http);
        $loaded = $service->load(settings(), 'local-llm');
        $unloaded = $service->unload(settings(), 'local-llm');

        assertSame(
            'LM Studio did not answer before the load timeout. The model may still be loading.',
            $loaded['result']['message'],
        );
        assertSame(
            'LM Studio did not answer before the unload timeout. The model may still be loaded.',
            $unloaded['result']['message'],
        );
    });

    test('LM Studio model control explains an LM Studio build without the v1 endpoints', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'agent_lmstudio_service_id' => '',
            'lmstudio_base_url' => 'http://127.0.0.1:1234',
        ];
        $http = new FakeLiteLlmTransport();
        $http->controlResponses[] = new LiteLlmResponse(404, '{}', 2);

        $result = (new LmStudioModelService($http))->load(settings(), 'local-llm');

        assertSame(null, $result['result']['model']);
        assertTrue(str_contains((string) $result['result']['message'], '0.4.0'), 'version guidance missing');
    });

    test('LM Studio model control reports an unknown model without blaming the build', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'agent_lmstudio_service_id' => '',
            'lmstudio_base_url' => 'http://127.0.0.1:1234',
        ];
        $http = new FakeLiteLlmTransport();
        $http->controlResponses[] = new LiteLlmResponse(
            404,
            '{"error":{"type":"model_not_found","message":"Model not found in downloaded models"}}',
            2,
        );

        $result = (new LmStudioModelService($http))->load(settings(), 'definitely/not-a-model');

        assertSame(null, $result['result']['model']);
        assertTrue(str_contains((string) $result['result']['message'], 'could not find'), 'missing-model message missing');
        assertTrue(! str_contains((string) $result['result']['message'], '0.4.0'), 'version guidance shown for a known endpoint');
    });

    test('LM Studio model control surfaces the agent upstream error', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'agent_lmstudio_service_id' => 'lmstudio',
        ];
        $agent = new FakeAgentInventoryClient();
        $agent->hostPayload = ['capabilities' => ['models.control']];
        $agent->controlError = new AgentException(
            'upstream_error',
            'LM Studio could not find that downloaded model or loaded instance.',
            502,
        );

        $result = (new LmStudioModelService(new FakeLiteLlmTransport(), $agent))->load(settings(), 'missing/model');

        assertSame(null, $result['operation']);
        assertSame(null, $result['result']['model']);
        assertSame(null, $result['result']['status']);
        assertSame('LM Studio could not find that downloaded model or loaded instance.', $result['result']['message']);
    });

    test('LM Studio inventory maps host agent failures to actionable messages', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'agent_lmstudio_service_id' => 'lmstudio',
        ];
        $agent = new FakeAgentInventoryClient();
        $agent->modelsError = new AgentException('agent_not_found', 'The host agent configuration does not match this service.', 502);

        $missing = (new LmStudioModelService(new FakeLiteLlmTransport(), $agent))->inventory(settings());
        assertSame([], $missing['models']);
        assertTrue(str_contains((string) $missing['message'], 'agent_lmstudio_service_id'), 'missing service message');

        $agent->hostError = new AgentException('agent_disabled', 'The host agent is disabled.', 403);
        $disabled = (new LmStudioModelService(new FakeLiteLlmTransport(), $agent))->inventory(settings());
        assertTrue(str_contains((string) $disabled['message'], 'disabled'), 'disabled agent message');

        $agent->hostError = new AgentException('transport_error', 'The host agent connection failed.', 502);
        $unreachable = (new LmStudioModelService(new FakeLiteLlmTransport(), $agent))->inventory(settings());
        assertTrue(str_contains((string) $unreachable['message'], 'could not be reached'), 'unreachable agent message');
    });

    test('LM Studio inventory rejects an invalid host agent payload', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'agent_lmstudio_service_id' => 'lmstudio',
        ];
        $agent = new FakeAgentInventoryClient();
        $agent->modelsPayload = ['message' => null, 'models' => 'nope'];

        $inventory = (new LmStudioModelService(new FakeLiteLlmTransport(), $agent))->inventory(settings());

        assertSame([], $inventory['models']);
        assertSame('The host agent returned an invalid model list.', $inventory['message']);
    });

    test('LM Studio inventory reports downloaded models and their load state', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'lmstudio_base_url' => 'http://host.docker.internal:1234',
        ];
        $transport = new FakeLiteLlmTransport();
        $transport->inventoryResponses[] = new LiteLlmResponse(200, json_encode([
            'data' => [
                [
                    'id' => 'google/gemma-4-e4b',
                    'type' => 'vlm',
                    'state' => 'not-loaded',
                    'quantization' => '8bit',
                    'max_context_length' => 32768,
                    'loaded_context_length' => 8192,
                    'path' => '/Users/private/models/gemma',
                ],
                [
                    'id' => 'text-embedding-nomic-embed-text-v1.5',
                    'type' => 'embeddings',
                    'state' => 'loaded',
                    'quantization' => 'Q4_K_M',
                    'max_context_length' => 2048,
                    'loaded_context_length' => 512,
                ],
            ],
        ], JSON_THROW_ON_ERROR), 7);

        $inventory = (new LmStudioModelService($transport))->inventory(settings());

        assertSame(null, $inventory['message']);
        assertSame(null, $inventory['load_timeout_ms']);
        assertSame([
            [
                'id' => 'google/gemma-4-e4b',
                'type' => 'vlm',
                'state' => 'not-loaded',
                'quantization' => '8bit',
                'size_bytes' => null,
                'max_context_length' => 32768,
                'context_length' => null,
            ],
            [
                'id' => 'text-embedding-nomic-embed-text-v1.5',
                'type' => 'embeddings',
                'state' => 'loaded',
                'quantization' => 'Q4_K_M',
                'size_bytes' => null,
                'max_context_length' => 2048,
                'context_length' => 512,
            ],
        ], $inventory['models']);
        assertSame(['http://host.docker.internal:1234'], $transport->inventoryCalls);
        assertSame([], $transport->calls);
        assertTrue(
            ! str_contains(json_encode($inventory, JSON_THROW_ON_ERROR), '/Users/private/models/gemma'),
            'model path leaked',
        );
    });

    test('LM Studio inventory needs a server URL and never probes without one', function (): void {
        ExtensionSettingsRegistry::$settings = ['litellm_base_url' => 'http://host.docker.internal:4000'];
        $transport = new FakeLiteLlmTransport();

        $inventory = (new LmStudioModelService($transport))->inventory(settings());

        assertSame([], $inventory['models']);
        assertTrue(str_contains((string) $inventory['message'], 'lmstudio_base_url'), 'missing setup message');
        assertSame([], $transport->inventoryCalls);

        ExtensionSettingsRegistry::$settings = ['lmstudio_base_url' => 'http://host.docker.internal:1234/api/v0'];
        $invalid = (new LmStudioModelService($transport))->inventory(settings());

        assertSame([], $invalid['models']);
        assertTrue(str_contains((string) $invalid['message'], 'lmstudio_base_url'), 'path rejected');
        assertSame([], $transport->inventoryCalls);
    });

    test('LM Studio inventory reports unreachable and error responses', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'lmstudio_base_url' => 'http://host.docker.internal:1234',
        ];
        $transport = new FakeLiteLlmTransport();
        $transport->inventoryResponses[] = new LiteLlmResponse(0, '', 0, 'transport_error');
        $transport->inventoryResponses[] = new LiteLlmResponse(503, '{}', 4);
        $transport->inventoryResponses[] = new LiteLlmResponse(200, '{"data":"nope"}', 2);

        $service = new LmStudioModelService($transport);

        $unreachable = $service->inventory(settings());
        assertSame([], $unreachable['models']);
        assertTrue(str_contains((string) $unreachable['message'], 'could not be reached'), 'unreachable message');

        $error = $service->inventory(settings());
        assertSame([], $error['models']);
        assertTrue(str_contains((string) $error['message'], 'HTTP 503'), 'status message');

        $invalid = $service->inventory(settings());
        assertSame([], $invalid['models']);
        assertSame('LM Studio returned an invalid model list.', $invalid['message']);
    });

    test('LM Studio inventory is served by its own root-admin endpoint', function (): void {
        ExtensionSettingsRegistry::$settings = [
            'lmstudio_base_url' => 'http://host.docker.internal:1234',
        ];
        $transport = new FakeLiteLlmTransport();
        $transport->inventoryResponses[] = new LiteLlmResponse(200, json_encode([
            'data' => [
                ['id' => 'google/gemma-4-e4b', 'type' => 'vlm', 'state' => 'not-loaded', 'quantization' => '8bit'],
            ],
        ], JSON_THROW_ON_ERROR), 3);

        $controller = new LmStudioModelsController(new LmStudioModelService($transport));

        $nonRoot = $controller(
            new \Illuminate\Http\Request(new class { public bool $root_admin = false; }),
            service('sk-test'),
            settings(),
        );
        assertSame(403, $nonRoot->getStatusCode());
        assertSame([], $transport->inventoryCalls);

        $notMapped = $controller(
            new \Illuminate\Http\Request(new class { public bool $root_admin = true; }),
            new LaunchpadService(8, \Illuminate\Support\Facades\Crypt::encryptString('sk-test'), 'link', null),
            settings(),
        );
        assertSame(404, $notMapped->getStatusCode());
        assertSame([], $transport->inventoryCalls);

        $response = $controller(
            new \Illuminate\Http\Request(new class { public bool $root_admin = true; }),
            service('sk-test'),
            settings(),
        );
        $body = $response->getData(true);

        assertSame(200, $response->getStatusCode());
        assertSame('no-store, private', $response->getHeaders()['Cache-Control'] ?? null);
        assertSame(null, $body['message']);
        assertSame('google/gemma-4-e4b', $body['models'][0]['id']);
        assertSame('not-loaded', $body['models'][0]['state']);
        assertSame(1, count($transport->inventoryCalls));
    });

    test('host metrics endpoint returns the configured memory reserve and usable bytes', function (): void {
        ExtensionSettingsRegistry::$settings = [
            // A non-default reserve proves the endpoint reads the setting.
            'agent_model_memory_reserve_mb' => 4096,
        ];
        $agent = new FakeAgentInventoryClient();
        $agent->metricsPayload = [
            'metrics' => [
                'cpu' => ['usage_percent' => 1.0, 'load_average' => [1.0, 1.0, 1.0]],
                'memory' => [
                    'total_bytes' => 68719476736,
                    'available_bytes' => 34359738368,
                    'swap_used_bytes' => 0,
                    'pressure' => 'normal',
                ],
            ],
        ];

        $response = (new AgentMetricsController($agent))(
            new \Illuminate\Http\Request(new class { public bool $root_admin = true; }),
            settings(),
        );
        $body = $response->getData(true);

        assertSame(200, $response->getStatusCode());
        assertSame(34359738368, $body['metrics']['memory']['available_bytes'] ?? null);
        assertSame(4294967296, $body['model_load']['memory_reserve_bytes'] ?? null);
        assertSame(30064771072, $body['model_load']['usable_memory_bytes'] ?? null);
        assertSame('no-store, private', $response->getHeaders()['Cache-Control'] ?? null);
    });

    test('host metrics endpoint rejects a non-root caller without probing the agent', function (): void {
        ExtensionSettingsRegistry::$settings = [];
        $agent = new FakeAgentInventoryClient();

        $response = (new AgentMetricsController($agent))(
            new \Illuminate\Http\Request(new class { public bool $root_admin = false; }),
            settings(),
        );
        $body = $response->getData(true);

        assertSame(403, $response->getStatusCode());
        assertSame('forbidden', $body['error']['code'] ?? null);
        assertSame(0, $agent->metricsCalls);
        assertSame('no-store, private', $response->getHeaders()['Cache-Control'] ?? null);
    });

    test('host metrics endpoint reports a disabled or unavailable agent as 503', function (): void {
        ExtensionSettingsRegistry::$settings = [];

        $disabled = new FakeAgentInventoryClient();
        $disabled->metricsError = new AgentException('agent_disabled', 'The host agent is disabled.', 403);
        $disabledResponse = (new AgentMetricsController($disabled))(
            new \Illuminate\Http\Request(new class { public bool $root_admin = true; }),
            settings(),
        );
        $disabledBody = $disabledResponse->getData(true);

        assertSame(503, $disabledResponse->getStatusCode());
        assertSame('agent_disabled', $disabledBody['error']['code'] ?? null);
        assertSame(
            'The host agent is disabled. Enable it in the extension settings to read host metrics.',
            $disabledBody['error']['message'] ?? null,
        );

        $unavailable = new FakeAgentInventoryClient();
        $unavailable->metricsError = new AgentException('unavailable', 'The host agent is unavailable.', 503);
        $unavailableResponse = (new AgentMetricsController($unavailable))(
            new \Illuminate\Http\Request(new class { public bool $root_admin = true; }),
            settings(),
        );

        assertSame(503, $unavailableResponse->getStatusCode());
        assertSame('unavailable', $unavailableResponse->getData(true)['error']['code'] ?? null);
    });

    test('host metrics endpoint reports an invalid agent payload as 502', function (): void {
        ExtensionSettingsRegistry::$settings = [];
        $agent = new FakeAgentInventoryClient();
        $agent->metricsPayload = ['metrics' => 'not-an-array'];

        $response = (new AgentMetricsController($agent))(
            new \Illuminate\Http\Request(new class { public bool $root_admin = true; }),
            settings(),
        );
        $body = $response->getData(true);

        assertSame(502, $response->getStatusCode());
        assertSame('invalid_response', $body['error']['code'] ?? null);
        assertSame('The host agent returned invalid host metrics.', $body['error']['message'] ?? null);
    });

    test('host metrics endpoint builds its own client when none is injected', function (): void {
        ExtensionSettingsRegistry::$settings = ['agent_enabled' => false];

        $response = (new AgentMetricsController())(
            new \Illuminate\Http\Request(new class { public bool $root_admin = true; }),
            settings(),
        );
        $body = $response->getData(true);

        assertSame(503, $response->getStatusCode());
        assertSame('agent_disabled', $body['error']['code'] ?? null);
    });

    if ($failures !== []) {
        fwrite(STDERR, sprintf("\n%d LiteLLM test(s) failed.\n", count($failures)));
        exit(1);
    }

    echo "\nAll LiteLLM tests passed.\n";
}