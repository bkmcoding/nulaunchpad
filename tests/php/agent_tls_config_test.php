<?php

declare(strict_types=1);

namespace Illuminate\Http {
    final class Request
    {
        public function __construct(private readonly ?object $user = null)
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

namespace {
    require __DIR__.'/../../src/Services/Agent/AgentException.php';
    require __DIR__.'/../../src/Services/Agent/AgentResponse.php';
    require __DIR__.'/../../src/Services/Agent/AgentOperation.php';
    require __DIR__.'/../../src/Services/Agent/AgentInventoryClient.php';
    require __DIR__.'/../../src/Services/Agent/AgentTransport.php';
    require __DIR__.'/../../src/Services/Agent/CurlAgentTransport.php';
    require __DIR__.'/../../src/Services/Agent/HostAgentConfig.php';
    require __DIR__.'/../../src/Services/Agent/HostAgentSigner.php';
    require __DIR__.'/../../src/Services/Agent/HostAgentClient.php';
    require __DIR__.'/../../src/Services/LiteLlm/LiteLlmResponse.php';
    require __DIR__.'/../../src/Services/LiteLlm/LiteLlmTransport.php';
    require __DIR__.'/../../src/Services/LiteLlm/LmStudioTransport.php';
    require __DIR__.'/../../src/Services/LiteLlm/CurlLiteLlmTransport.php';
    require __DIR__.'/../../src/Services/LiteLlm/LmStudioModelService.php';
    require __DIR__.'/../../src/Http/Controllers/Admin/AgentMetricsController.php';

    use NuLaunchpad\Http\Controllers\Admin\AgentMetricsController;
    use NuLaunchpad\Services\Agent\AgentException;
    use NuLaunchpad\Services\Agent\CurlAgentTransport;
    use NuLaunchpad\Services\Agent\HostAgentClient;
    use NuLaunchpad\Services\Agent\HostAgentConfig;
    use NuLaunchpad\Services\LiteLlm\CurlLiteLlmTransport;
    use NuLaunchpad\Services\LiteLlm\LmStudioModelService;
    use Pterodactyl\Services\Extensions\ExtensionSettingsRegistry;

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

    function configureAgent(string $baseUrl, string $caFile, string $pin): ExtensionSettingsRegistry
    {
        ExtensionSettingsRegistry::$settings = [
            'agent_enabled' => true,
            'agent_base_url' => $baseUrl,
            'agent_key_id' => 'nlp-test-1',
            'agent_key_secret' => rtrim(strtr(base64_encode(str_repeat('s', 32)), '+/', '-_'), '='),
            'agent_ca_certificate' => $caFile,
            'agent_public_key_pin' => $pin,
            'agent_lmstudio_service_id' => 'lmstudio-inventory',
        ];

        return new ExtensionSettingsRegistry();
    }

    function assertTransportConfig(HostAgentClient $client, string $caFile, string $pin): void
    {
        $clientProperty = new ReflectionProperty($client, 'transport');
        $clientProperty->setAccessible(true);
        $transport = $clientProperty->getValue($client);

        assertTrue($transport instanceof CurlAgentTransport, 'client did not build a cURL transport');

        $caProperty = new ReflectionProperty($transport, 'caFile');
        $caProperty->setAccessible(true);
        assertSame($caFile, $caProperty->getValue($transport));

        $pinProperty = new ReflectionProperty($transport, 'pin');
        $pinProperty->setAccessible(true);
        assertSame('sha256//'.base64_encode((string) hex2bin($pin)), $pinProperty->getValue($transport));
    }

    function metricsClient(ExtensionSettingsRegistry $settings): HostAgentClient
    {
        $controller = new AgentMetricsController();
        $config = HostAgentConfig::fromSettings($settings);
        $method = new ReflectionMethod($controller, 'client');
        $method->setAccessible(true);

        $client = $method->invoke($controller, $config);

        if (! $client instanceof HostAgentClient) {
            throw new RuntimeException('host metrics did not build a host agent client');
        }

        return $client;
    }

    /**
     * @return array{cert: string, key: string, config: string, pin: string}
     */
    function generateSelfSignedCertificate(): array
    {
        $configFile = tempnam(sys_get_temp_dir(), 'nlp-agent-openssl-');
        if ($configFile === false) {
            throw new RuntimeException('could not create an OpenSSL config');
        }

        file_put_contents($configFile, <<<CONF
[req]
distinguished_name = dn
x509_extensions = v3
prompt = no
[dn]
CN = localhost
[v3]
subjectAltName = DNS:localhost,IP:127.0.0.1
CONF);

        $key = openssl_pkey_new([
            'private_key_bits' => 2048,
            'private_key_type' => OPENSSL_KEYTYPE_RSA,
        ]);
        if ($key === false) {
            throw new RuntimeException('could not generate a TLS key');
        }

        $csr = openssl_csr_new(
            ['commonName' => 'localhost'],
            $key,
            ['config' => $configFile, 'digest_alg' => 'sha256', 'req_extensions' => 'v3'],
        );
        if ($csr === false) {
            throw new RuntimeException('could not generate a TLS CSR');
        }

        $certificate = openssl_csr_sign(
            $csr,
            null,
            $key,
            1,
            ['config' => $configFile, 'digest_alg' => 'sha256', 'x509_extensions' => 'v3'],
            424242,
        );
        if ($certificate === false) {
            throw new RuntimeException('could not sign the TLS certificate');
        }

        if (! openssl_x509_export($certificate, $certPem) || ! openssl_pkey_export($key, $keyPem)) {
            throw new RuntimeException('could not export the TLS certificate or key');
        }

        $certFile = tempnam(sys_get_temp_dir(), 'nlp-agent-cert-');
        $keyFile = tempnam(sys_get_temp_dir(), 'nlp-agent-key-');
        if ($certFile === false || $keyFile === false) {
            throw new RuntimeException('could not create TLS files');
        }

        file_put_contents($certFile, $certPem);
        file_put_contents($keyFile, $keyPem);
        chmod($certFile, 0600);
        chmod($keyFile, 0600);

        $details = openssl_pkey_get_details($key);
        $publicPem = is_array($details) ? (string) ($details['key'] ?? '') : '';
        $publicDer = base64_decode(
            (string) preg_replace('/-----[^-]+-----|\s+/', '', $publicPem),
            true,
        );
        if ($publicDer === false || $publicDer === '') {
            throw new RuntimeException('could not derive the TLS public-key pin');
        }

        return [
            'cert' => $certFile,
            'key' => $keyFile,
            'config' => $configFile,
            'pin' => hash('sha256', $publicDer),
        ];
    }

    function freeTcpPort(): int
    {
        $socket = stream_socket_server('tcp://127.0.0.1:0', $errno, $error);
        if ($socket === false) {
            throw new RuntimeException('could not reserve a test port: '.$error);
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
     * @return array{process: resource, ready: string, log: string, port: int}
     */
    function startTlsAgentServer(string $certFile, string $keyFile): array
    {
        $port = freeTcpPort();
        $readyFile = tempnam(sys_get_temp_dir(), 'nlp-agent-ready-');
        $logFile = tempnam(sys_get_temp_dir(), 'nlp-agent-server-');
        if ($readyFile === false || $logFile === false) {
            throw new RuntimeException('could not create TLS server files');
        }

        $process = proc_open(
            [
                PHP_BINARY,
                __DIR__.'/fixtures/tls_agent_server.php',
                $certFile,
                $keyFile,
                (string) $port,
                $readyFile,
            ],
            [
                0 => ['pipe', 'r'],
                1 => ['file', $logFile, 'a'],
                2 => ['file', $logFile, 'a'],
            ],
            $pipes,
        );

        if (! is_resource($process)) {
            throw new RuntimeException('could not start the TLS agent server');
        }

        fclose($pipes[0]);

        $deadline = microtime(true) + 5;
        $ready = '';
        while (microtime(true) < $deadline) {
            $ready = trim((string) @file_get_contents($readyFile));
            if ($ready !== '') {
                break;
            }
            usleep(50_000);
        }

        if ($ready !== 'ready') {
            proc_terminate($process);
            throw new RuntimeException(
                'TLS agent server did not start: '.$ready.' '.(string) @file_get_contents($logFile)
            );
        }

        return ['process' => $process, 'ready' => $readyFile, 'log' => $logFile, 'port' => $port];
    }

    $certificate = generateSelfSignedCertificate();
    $certFile = $certificate['cert'];
    $pin = $certificate['pin'];
    $server = startTlsAgentServer($certFile, $certificate['key']);
    $baseUrl = 'https://127.0.0.1:'.$server['port'];

    register_shutdown_function(static function () use ($server, $certificate): void {
        if (is_resource($server['process'])) {
            @proc_terminate($server['process']);
            @proc_close($server['process']);
        }

        @unlink($server['ready']);
        @unlink($server['log']);
        @unlink($certificate['cert']);
        @unlink($certificate['key']);
        @unlink($certificate['config']);
    });

    test('curl accepts the configured self-signed CA and pin for host metrics', function () use ($baseUrl, $certFile, $pin): void {
        $client = metricsClient(configureAgent($baseUrl, $certFile, $pin));
        $metrics = $client->hostMetrics();

        assertSame(34359738368, $metrics['metrics']['memory']['available_bytes'] ?? null);
    });

    test('host metrics endpoint returns the configured memory reserve and usable bytes', function () use ($baseUrl, $certFile, $pin): void {
        $settings = configureAgent($baseUrl, $certFile, $pin);
        // A non-default reserve proves the endpoint reads the setting.
        ExtensionSettingsRegistry::$settings['agent_model_memory_reserve_mb'] = 4096;

        $response = (new AgentMetricsController())(
            new \Illuminate\Http\Request(new class { public bool $root_admin = true; }),
            $settings,
        );
        $data = $response->getData(true);

        assertSame(200, $response->getStatusCode());
        assertSame(34359738368, $data['metrics']['memory']['available_bytes'] ?? null);
        assertSame(4294967296, $data['model_load']['memory_reserve_bytes'] ?? null);
        assertSame(30064771072, $data['model_load']['usable_memory_bytes'] ?? null);
        assertSame('no-store, private', $response->getHeaders()['Cache-Control'] ?? null);
    });

    test('curl accepts the configured self-signed CA and pin for model inventory', function () use ($baseUrl, $certFile, $pin): void {
        $service = new LmStudioModelService(new CurlLiteLlmTransport());
        $inventory = $service->inventory(configureAgent($baseUrl, $certFile, $pin));

        assertSame('tls-model', $inventory['models'][0]['id'] ?? null);
    });

    test('curl rejects the self-signed agent without the configured CA', function () use ($baseUrl, $pin): void {
        $client = metricsClient(configureAgent($baseUrl, '', $pin));

        try {
            $client->hostMetrics();
            throw new RuntimeException('metrics request trusted an unconfigured self-signed certificate');
        } catch (AgentException $exception) {
            assertSame('transport_error', $exception->errorCode);
        }

        $service = new LmStudioModelService(new CurlLiteLlmTransport());
        $inventory = $service->inventory(configureAgent($baseUrl, '', $pin));
        assertSame([], $inventory['models']);
        assertTrue(
            str_contains((string) $inventory['message'], 'could not be reached'),
            'inventory did not report the failed agent connection'
        );
    });

    test('curl rejects the agent when the configured pin does not match', function () use ($baseUrl, $certFile): void {
        $wrongPin = str_repeat('00', 32);
        $client = metricsClient(configureAgent($baseUrl, $certFile, $wrongPin));

        try {
            $client->hostMetrics();
            throw new RuntimeException('metrics request accepted a mismatched public-key pin');
        } catch (AgentException $exception) {
            assertSame('transport_error', $exception->errorCode);
        }

        $service = new LmStudioModelService(new CurlLiteLlmTransport());
        $inventory = $service->inventory(configureAgent($baseUrl, $certFile, $wrongPin));
        assertSame([], $inventory['models']);
        assertTrue(
            str_contains((string) $inventory['message'], 'could not be reached'),
            'inventory did not report the pinned request failure'
        );
    });

    test('model inventory client passes the configured CA and pin to its transport', function () use ($certFile, $pin): void {
        $settings = configureAgent('https://agent.example.test:9443', $certFile, $pin);
        $service = new LmStudioModelService(new CurlLiteLlmTransport());
        $method = new ReflectionMethod($service, 'agentClient');
        $method->setAccessible(true);

        $client = $method->invoke($service, $settings);

        if (! $client instanceof HostAgentClient) {
            throw new RuntimeException('model inventory did not build a host agent client');
        }

        assertTransportConfig($client, $certFile, $pin);
    });

    test('host metrics client passes the configured CA and pin to its transport', function () use ($certFile, $pin): void {
        $settings = configureAgent('https://agent.example.test:9443', $certFile, $pin);

        assertTransportConfig(metricsClient($settings), $certFile, $pin);
    });

    if ($failures !== []) {
        echo "\n".count($failures)." failure(s)\n";
        exit(1);
    }
}
