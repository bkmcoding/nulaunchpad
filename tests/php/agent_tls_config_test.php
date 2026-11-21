<?php

declare(strict_types=1);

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
    require __DIR__.'/../../src/Services/Agent/HostAgentClient.php';
    require __DIR__.'/../../src/Services/LiteLlm/LiteLlmResponse.php';
    require __DIR__.'/../../src/Services/LiteLlm/LiteLlmTransport.php';
    require __DIR__.'/../../src/Services/LiteLlm/LmStudioTransport.php';
    require __DIR__.'/../../src/Services/LiteLlm/CurlLiteLlmTransport.php';
    require __DIR__.'/../../src/Services/LiteLlm/LmStudioModelService.php';
    require __DIR__.'/../../src/Http/Controllers/Admin/AgentMetricsController.php';

    use NuLaunchpad\Http\Controllers\Admin\AgentMetricsController;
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

    function configureAgent(string $caFile, string $pin): ExtensionSettingsRegistry
    {
        ExtensionSettingsRegistry::$settings = [
            'agent_enabled' => true,
            'agent_base_url' => 'https://agent.example.test:9443',
            'agent_key_id' => 'nlp-test-1',
            'agent_key_secret' => rtrim(strtr(base64_encode(str_repeat('s', 32)), '+/', '-_'), '='),
            'agent_ca_certificate' => $caFile,
            'agent_public_key_pin' => $pin,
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

    $caFile = tempnam(sys_get_temp_dir(), 'nlp-agent-ca-');
    if ($caFile === false) {
        throw new RuntimeException('could not create a temporary CA file');
    }
    file_put_contents($caFile, "-----BEGIN CERTIFICATE-----\ntest\n-----END CERTIFICATE-----\n");
    register_shutdown_function(static function () use ($caFile): void {
        @unlink($caFile);
    });

    $pin = str_repeat('ab', 32);
    $settings = configureAgent($caFile, $pin);

    test('model inventory client uses the configured agent CA and pin', function () use ($settings, $caFile, $pin): void {
        $service = new LmStudioModelService(new CurlLiteLlmTransport());
        $method = new ReflectionMethod($service, 'agentClient');
        $method->setAccessible(true);

        $client = $method->invoke($service, $settings);

        if (! $client instanceof HostAgentClient) {
            throw new RuntimeException('model inventory did not build a host agent client');
        }

        assertTransportConfig($client, $caFile, $pin);
    });

    test('host metrics client uses the configured agent CA and pin', function () use ($settings, $caFile, $pin): void {
        $controller = new AgentMetricsController();
        $config = HostAgentConfig::fromSettings($settings);
        $method = new ReflectionMethod($controller, 'client');
        $method->setAccessible(true);

        $client = $method->invoke($controller, $config);

        if (! $client instanceof HostAgentClient) {
            throw new RuntimeException('host metrics did not build a host agent client');
        }

        assertTransportConfig($client, $caFile, $pin);
    });

    if ($failures !== []) {
        echo "\n".count($failures)." failure(s)\n";
        exit(1);
    }
}
