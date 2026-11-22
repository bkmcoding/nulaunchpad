<?php

declare(strict_types=1);

namespace Illuminate\Support\Facades {
    final class Cache
    {
        /** @var array<string, mixed> */
        public static array $values = [];

        public static function get(string $key): mixed
        {
            return self::$values[$key] ?? null;
        }

        public static function put(string $key, mixed $value, mixed $ttl = null): bool
        {
            self::$values[$key] = $value;

            return true;
        }
    }
}

namespace {
    require __DIR__.'/../../src/Services/Agent/AgentException.php';
    require __DIR__.'/../../src/Services/Agent/AgentResponse.php';
    require __DIR__.'/../../src/Services/Agent/AgentTransport.php';
    require __DIR__.'/../../src/Services/Agent/HostAgentSigner.php';
    require __DIR__.'/../../src/Services/Agent/HostAgentConfig.php';
    require __DIR__.'/../../src/Services/LiteLlm/LmStudioLoadOptions.php';
    require __DIR__.'/../../src/Services/Agent/AgentInventoryClient.php';
    require __DIR__.'/../../src/Services/Agent/HostAgentClient.php';
    require __DIR__.'/../../src/Services/Agent/AgentHealthService.php';

    use NuLaunchpad\Services\Agent\AgentHealthService;
    use NuLaunchpad\Services\Agent\AgentResponse;
    use NuLaunchpad\Services\Agent\AgentTransport;
    use NuLaunchpad\Services\Agent\HostAgentClient;
    use NuLaunchpad\Services\Agent\HostAgentConfig;

    function now(): object
    {
        return new class {
            public function toAtomString(): string
            {
                return '2026-11-15T00:00:00Z';
            }
        };
    }

    final class HealthTransport implements AgentTransport
    {
        /** @var list<AgentResponse> */
        public array $responses = [];

        public function send(string $method, string $url, array $headers, string $body, int $timeoutMs, int $maxBytes): AgentResponse
        {
            $response = array_shift($this->responses) ?? new AgentResponse(500, [], '');

            if ($response->header('X-NLP-Request-Id') === []) {
                return new AgentResponse($response->status, [
                    ...$response->headers,
                    'x-nlp-request-id' => [$headers['X-NLP-Request-Id']],
                ], $response->body);
            }

            return $response;
        }
    }

    $fixture = json_decode(
        file_get_contents(__DIR__.'/../fixtures/agent-hmac-vectors.json'),
        true,
        512,
        JSON_THROW_ON_ERROR
    );
    $config = new HostAgentConfig(
        true,
        'https://agent.test',
        'nlp-test-1',
        $fixture['test_key']['secret_base64url'],
        '',
        null,
        1000,
        65536,
    );
    $transport = new HealthTransport();
    $transport->responses[] = new AgentResponse(200, [
        'content-type' => ['application/json'],
    ], json_encode([
        'service_id' => 'llm',
        'health' => [
            'state' => 'up',
            'http_status' => 200,
            'latency_ms' => 12,
            'checked_at' => '2026-11-15T00:00:00Z',
            'message' => null,
        ],
    ], JSON_THROW_ON_ERROR));
    $transport->responses[] = new AgentResponse(429, [
        'content-type' => ['application/json'],
    ], '{}');

    $service = new stdClass();
    $service->id = 7;
    $service->agent_service_id = 'llm';
    $other = new stdClass();
    $other->id = 8;
    $other->agent_service_id = 'voice';

    $result = (new AgentHealthService())->checkMany(
        new HostAgentClient($config, $transport),
        [$service, $other],
        30
    );

    $failures = [];
    if (($result['health']['7']['state'] ?? null) !== 'up') {
        $failures[] = 'valid agent health was not retained';
    }
    if (($result['health']['8']['state'] ?? null) !== 'unknown') {
        $failures[] = 'agent rate limiting was not mapped to unknown';
    }
    if (($result['health']['8']['http_status'] ?? null) !== null) {
        $failures[] = 'unknown result carried an HTTP status';
    }

    if ($failures !== []) {
        fwrite(STDERR, "Agent health failures:\n- ".implode("\n- ", $failures)."\n");
        exit(1);
    }

    echo "agent health: OK\n";
}
