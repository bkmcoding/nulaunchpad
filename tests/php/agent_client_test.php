<?php

declare(strict_types=1);

require __DIR__.'/../../src/Services/Agent/AgentException.php';
require __DIR__.'/../../src/Services/Agent/AgentResponse.php';
require __DIR__.'/../../src/Services/Agent/AgentTransport.php';
require __DIR__.'/../../src/Services/Agent/HostAgentSigner.php';
require __DIR__.'/../../src/Services/Agent/HostAgentConfig.php';
require __DIR__.'/../../src/Services/Agent/AgentOperation.php';
require __DIR__.'/../../src/Services/LiteLlm/LmStudioLoadOptions.php';
require __DIR__.'/../../src/Services/Agent/AgentInventoryClient.php';
require __DIR__.'/../../src/Services/Agent/HostAgentClient.php';
require __DIR__.'/../../src/Services/Agent/AgentDiscoveryService.php';

use NuLaunchpad\Services\Agent\AgentDiscoveryService;
use NuLaunchpad\Services\Agent\AgentException;
use NuLaunchpad\Services\Agent\AgentResponse;
use NuLaunchpad\Services\Agent\AgentTransport;
use NuLaunchpad\Services\Agent\HostAgentClient;
use NuLaunchpad\Services\Agent\HostAgentConfig;
use NuLaunchpad\Services\Agent\HostAgentSigner;
use NuLaunchpad\Services\LiteLlm\LmStudioLoadOptions;

final class FakeTransport implements AgentTransport
{
    /** @var list<array{method: string, url: string, headers: array<string, string>, body: string}> */
    public array $requests = [];

    /** @var list<AgentResponse> */
    public array $responses = [];

    public function send(
        string $method,
        string $url,
        array $headers,
        string $body,
        int $timeoutMs,
        int $maxBytes,
    ): AgentResponse {
        $this->requests[] = compact('method', 'url', 'headers', 'body');

        return array_shift($this->responses) ?? new AgentResponse(500, [], '');
    }
}

$fixture = json_decode(
    file_get_contents(__DIR__.'/../fixtures/agent-hmac-vectors.json'),
    true,
    512,
    JSON_THROW_ON_ERROR
);
$secret = base64_decode(strtr($fixture['test_key']['secret_base64url'], '-_', '+/').'=', true);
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

$failures = [];
$assert = static function (bool $condition, string $message) use (&$failures): void {
    if (! $condition) {
        $failures[] = $message;
    }
};

$transport = new FakeTransport();
$transport->responses[] = new AgentResponse(200, [
    'content-type' => ['application/json'],
    'x-nlp-request-id' => ['wrong-id'],
], json_encode([
    'api_version' => '1.1',
    'signing_revision' => 2,
], JSON_THROW_ON_ERROR));

$client = new HostAgentClient($config, $transport);
try {
    $client->host();
    $failures[] = 'missing request-id echo was accepted';
} catch (AgentException $exception) {
    $assert($exception->errorCode === 'invalid_response', 'missing echo did not map to invalid_response');
}

$request = $transport->requests[0];
$path = parse_url($request['url'], PHP_URL_PATH);
$timestamp = $request['headers']['X-NLP-Timestamp'];
$expected = HostAgentSigner::sign(
    $request['method'],
    $path,
    'nlp-test-1',
    $timestamp,
    $request['headers']['X-NLP-Nonce'],
    $request['headers']['X-NLP-Request-Id'],
    '',
    '',
    $secret,
);
$assert($request['headers']['X-NLP-Signature'] === $expected, 'client signature does not match the request');
$assert(preg_match('/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/', $request['headers']['X-NLP-Request-Id']) === 1, 'request ID is not UUIDv4');
$assert(! isset($request['headers']['Idempotency-Key']), 'GET included an idempotency header');

$pinConfig = new HostAgentConfig(
    false,
    '',
    '',
    '',
    '',
    '9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08',
    5000,
    65536,
);
$assert(
    $pinConfig->curlPin() === 'sha256//n4bQgYhMfWWaL+qgxVrQFaO/TxsrC4Is0V1sFbDwCgg=',
    'SPKI pin conversion does not match the documented cURL vector'
);

$discoveryTransport = new class([
    json_encode([
        'api_version' => '1.1',
        'signing_revision' => 2,
        'agent_version' => '0.1.0',
        'hostname' => 'mac-mini',
        'started_at' => '2026-11-15T00:00:00Z',
        'capabilities' => ['health.http'],
    ], JSON_THROW_ON_ERROR),
    json_encode([
        'services' => [
            [
                'id' => 'llm',
                'name' => 'Local LLM',
                'kind' => 'launchd',
                'actions' => ['health', 'start'],
                'state' => 'unknown',
                'last_health' => null,
            ],
            [
                'id' => 'lmstudio',
                'name' => 'LM Studio',
                'kind' => 'http',
                'actions' => ['models'],
                'state' => 'unknown',
                'last_health' => null,
            ],
        ],
    ], JSON_THROW_ON_ERROR),
]) implements AgentTransport {
    /** @var list<string> */
    private array $bodies;
    private int $index = 0;

    public function __construct(array $bodies)
    {
        $this->bodies = $bodies;
    }

    public function send(string $method, string $url, array $headers, string $body, int $timeoutMs, int $maxBytes): AgentResponse
    {
        $payload = $this->bodies[$this->index++] ?? '{}';

        return new AgentResponse(200, [
            'content-type' => ['application/json'],
            'x-nlp-request-id' => [$headers['X-NLP-Request-Id']],
        ], $payload);
    }
};

$discovery = (new AgentDiscoveryService())->discover(new HostAgentClient($config, $discoveryTransport));
$assert($discovery['services'][0]['actions'] === ['health', 'start'], 'discovery did not retain control actions');
$assert($discovery['services'][0]['id'] === 'llm', 'discovery did not return the LLM service');
$assert($discovery['services'][1]['id'] === 'lmstudio', 'discovery dropped a models-only service');
$assert($discovery['services'][1]['actions'] === ['models'], 'discovery did not retain the models action');

$modelsBody = json_encode([
    'service_id' => 'lmstudio',
    'message' => null,
    'models' => [[
        'id' => 'google/gemma-4-e4b',
        'type' => 'vlm',
        'state' => 'not-loaded',
        'quantization' => '8bit',
    ]],
], JSON_THROW_ON_ERROR);

$modelsTransport = new class($modelsBody) implements AgentTransport {
    /** @var list<array{method: string, url: string, headers: array<string, string>, body: string}> */
    public array $requests = [];

    public function __construct(private readonly string $body)
    {
    }

    public function send(string $method, string $url, array $headers, string $body, int $timeoutMs, int $maxBytes): AgentResponse
    {
        $this->requests[] = compact('method', 'url', 'headers', 'body');

        return new AgentResponse(200, [
            'content-type' => ['application/json'],
            'x-nlp-request-id' => [$headers['X-NLP-Request-Id']],
        ], $this->body);
    }
};

$inventory = (new HostAgentClient($config, $modelsTransport))->models('lmstudio');
$modelsRequest = $modelsTransport->requests[0];
$modelsPath = parse_url($modelsRequest['url'], PHP_URL_PATH);

$assert($modelsRequest['method'] === 'GET', 'models request was not a GET');
$assert($modelsPath === '/v1/services/lmstudio/models', 'models request target was '.$modelsPath);
$assert(
    $modelsRequest['url'] === 'https://agent.test/v1/services/lmstudio/models',
    'models request URL was '.$modelsRequest['url'],
);
$assert($modelsRequest['body'] === '', 'models request sent a body');
$assert(! isset($modelsRequest['headers']['Idempotency-Key']), 'models request included an idempotency header');
$assert(
    $modelsRequest['headers']['X-NLP-Signature'] === HostAgentSigner::sign(
        $modelsRequest['method'],
        $modelsPath,
        'nlp-test-1',
        $modelsRequest['headers']['X-NLP-Timestamp'],
        $modelsRequest['headers']['X-NLP-Nonce'],
        $modelsRequest['headers']['X-NLP-Request-Id'],
        '',
        '',
        $secret,
    ),
    'models signature does not match the request',
);
$assert($inventory['service_id'] === 'lmstudio', 'models response lost the service ID');
$assert($inventory['message'] === null, 'models response lost the null message');
$assert($inventory['models'][0]['id'] === 'google/gemma-4-e4b', 'models response lost the model ID');
$assert($inventory['models'][0]['state'] === 'not-loaded', 'models response lost the load state');

$modelControlTransport = new class implements AgentTransport {
    /** @var list<array{method: string, url: string, headers: array<string, string>, body: string}> */
    public array $requests = [];

    public function send(string $method, string $url, array $headers, string $body, int $timeoutMs, int $maxBytes): AgentResponse
    {
        $this->requests[] = compact('method', 'url', 'headers', 'body');
        $path = parse_url($url, PHP_URL_PATH) ?: '';
        $operationId = 'op_'.str_repeat('a', 32);

        if ($method === 'POST' && str_ends_with($path, '/models/estimate')) {
            return new AgentResponse(200, [
                'content-type' => ['application/json'],
                'x-nlp-request-id' => [$headers['X-NLP-Request-Id']],
            ], json_encode([
                'estimate' => [
                    'model' => 'local-llm',
                    'context_length' => 32768,
                    'gpu_memory_bytes' => 1073741824,
                    'total_memory_bytes' => 2147483648,
                    'confidence' => 'LOW',
                    'message' => 'This model may be loaded based on your resource guardrails settings.',
                ],
                'message' => null,
            ], JSON_THROW_ON_ERROR));
        }

        if ($method === 'GET') {
            $operation = [
                'id' => $operationId,
                'service_id' => 'lmstudio',
                'action' => 'load',
                'state' => 'succeeded',
                'accepted_at' => '2026-11-21T01:00:00Z',
                'started_at' => '2026-11-21T01:00:00Z',
                'finished_at' => '2026-11-21T01:00:04Z',
                'error_code' => null,
                'message' => null,
            ];
            $status = 200;
        } else {
            $operation = [
                'id' => $operationId,
                'service_id' => 'lmstudio',
                'action' => basename($path),
                'state' => 'queued',
                'accepted_at' => '2026-11-21T01:00:00Z',
                'started_at' => null,
                'finished_at' => null,
                'error_code' => null,
                'message' => null,
            ];
            $status = 202;
        }

        return new AgentResponse($status, [
            'content-type' => ['application/json'],
            'x-nlp-request-id' => [$headers['X-NLP-Request-Id']],
        ], json_encode(['operation' => $operation], JSON_THROW_ON_ERROR));
    }
};

$controlClient = new HostAgentClient($config, $modelControlTransport);
$loadOperation = $controlClient->startModelControl('lmstudio', 'load', 'local-llm', new LmStudioLoadOptions(
    contextLength: 32768,
    flashAttention: true,
    evalBatchSize: 512,
    numExperts: 8,
    offloadKvCacheToGpu: false,
));
$controlRequest = $modelControlTransport->requests[0];
$controlPath = parse_url($controlRequest['url'], PHP_URL_PATH);

$assert($controlRequest['method'] === 'POST', 'model load was not a POST');
$assert($controlPath === '/v1/services/lmstudio/models/load', 'model load target was '.$controlPath);
$assert(
    $controlRequest['body'] === '{"model":"local-llm","context_length":32768,"flash_attention":true,"eval_batch_size":512,"num_experts":8,"offload_kv_cache_to_gpu":false}',
    'model load body was '.$controlRequest['body'],
);
$assert($controlRequest['headers']['Content-Type'] === 'application/json', 'model load omitted the JSON content type');
$assert(
    preg_match('/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/', $controlRequest['headers']['Idempotency-Key'] ?? '') === 1,
    'model load did not send a UUIDv4 idempotency key',
);
$assert(
    $controlRequest['headers']['X-NLP-Signature'] === HostAgentSigner::sign(
        'POST',
        '/v1/services/lmstudio/models/load',
        'nlp-test-1',
        $controlRequest['headers']['X-NLP-Timestamp'],
        $controlRequest['headers']['X-NLP-Nonce'],
        $controlRequest['headers']['X-NLP-Request-Id'],
        $controlRequest['headers']['Idempotency-Key'],
        $controlRequest['body'],
        $secret,
    ),
    'model load signature does not cover the JSON body',
);
$assert($loadOperation->state === 'queued', 'model load did not return a queued operation');
$assert($loadOperation->action === 'load', 'model load operation lost its action');

$controlClient->startModelControl('lmstudio', 'unload', 'local-llm');
$unloadRequest = $modelControlTransport->requests[1];
$assert(
    parse_url($unloadRequest['url'], PHP_URL_PATH) === '/v1/services/lmstudio/models/unload',
    'model unload target was '.parse_url($unloadRequest['url'], PHP_URL_PATH),
);
$assert($unloadRequest['body'] === '{"instance_id":"local-llm"}', 'model unload body was '.$unloadRequest['body']);
$assert(
    ($unloadRequest['headers']['Idempotency-Key'] ?? '') !== $controlRequest['headers']['Idempotency-Key'],
    'model unload reused the load idempotency key',
);

$polled = $controlClient->modelOperation('op_'.str_repeat('a', 32));
$pollRequest = $modelControlTransport->requests[2];
$assert($pollRequest['method'] === 'GET', 'model operation poll was not a GET');
$assert(
    parse_url($pollRequest['url'], PHP_URL_PATH) === '/v1/operations/op_'.str_repeat('a', 32),
    'model operation poll target was '.parse_url($pollRequest['url'], PHP_URL_PATH),
);
$assert($polled->state === 'succeeded', 'model operation poll lost the state');

$estimate = $controlClient->estimateModel('lmstudio', 'local-llm', 32768);
$estimateRequest = $modelControlTransport->requests[3];
$assert(
    parse_url($estimateRequest['url'], PHP_URL_PATH) === '/v1/services/lmstudio/models/estimate',
    'model estimate target was '.parse_url($estimateRequest['url'], PHP_URL_PATH),
);
$assert($estimateRequest['body'] === '{"model":"local-llm","context_length":32768}', 'model estimate body was '.$estimateRequest['body']);
$assert(! isset($estimateRequest['headers']['Idempotency-Key']), 'read-only model estimate included an idempotency header');
$assert($estimate['estimate']['confidence'] === 'LOW', 'model estimate lost its confidence');
$assert($estimate['estimate']['total_memory_bytes'] === 2147483648, 'model estimate lost its total memory');

$swapOperation = $controlClient->startModelSwap(
    'lmstudio',
    'local-tts',
    'local-llm',
    new LmStudioLoadOptions(contextLength: 8192, flashAttention: true),
);
$swapRequest = $modelControlTransport->requests[4];
$assert(
    parse_url($swapRequest['url'], PHP_URL_PATH) === '/v1/services/lmstudio/models/swap',
    'model swap target was '.parse_url($swapRequest['url'], PHP_URL_PATH),
);
$assert(
    $swapRequest['body'] === '{"model":"local-tts","instance_id":"local-llm","context_length":8192,"flash_attention":true}',
    'model swap body was '.$swapRequest['body'],
);
$assert(
    $swapRequest['headers']['X-NLP-Signature'] === HostAgentSigner::sign(
        'POST',
        '/v1/services/lmstudio/models/swap',
        'nlp-test-1',
        $swapRequest['headers']['X-NLP-Timestamp'],
        $swapRequest['headers']['X-NLP-Nonce'],
        $swapRequest['headers']['X-NLP-Request-Id'],
        $swapRequest['headers']['Idempotency-Key'],
        $swapRequest['body'],
        $secret,
    ),
    'model swap signature does not cover the JSON body',
);
$assert($swapOperation->state === 'queued', 'model swap did not return a queued operation');
$assert($swapOperation->action === 'swap', 'model swap operation lost its action');
$assert(
    ($swapRequest['headers']['Idempotency-Key'] ?? '') !== $controlRequest['headers']['Idempotency-Key'],
    'model swap reused the load idempotency key',
);

$invalidEstimateTransport = new class implements AgentTransport {
    public function send(string $method, string $url, array $headers, string $body, int $timeoutMs, int $maxBytes): AgentResponse
    {
        return new AgentResponse(200, [
            'content-type' => ['application/json'],
            'x-nlp-request-id' => [$headers['X-NLP-Request-Id']],
        ], json_encode(['estimate' => 'invalid', 'message' => null], JSON_THROW_ON_ERROR));
    }
};

try {
    (new HostAgentClient($config, $invalidEstimateTransport))->estimateModel('lmstudio', 'local-llm', 32768);
    $failures[] = 'invalid estimate payload was accepted';
} catch (AgentException $exception) {
    $assert($exception->errorCode === 'invalid_response', 'invalid estimate payload was not typed');
    $assert($exception->httpStatus === 502, 'invalid estimate payload did not map to 502');
}

try {
    $controlClient->startModelControl('lmstudio', 'load', "bad\nmodel");
    $failures[] = 'a model identifier with a control character was accepted';
} catch (AgentException $exception) {
    $assert($exception->errorCode === 'invalid_model', 'invalid model identifier was not typed');
    $assert($exception->httpStatus === 422, 'invalid model identifier did not map to 422');
}

$modelsErrorTransport = new class implements AgentTransport {
    public function send(string $method, string $url, array $headers, string $body, int $timeoutMs, int $maxBytes): AgentResponse
    {
        return new AgentResponse(404, [
            'content-type' => ['application/json'],
            'x-nlp-request-id' => [$headers['X-NLP-Request-Id']],
        ], json_encode([
            'error' => [
                'code' => 'service_not_found',
                'message' => 'missing',
                'request_id' => $headers['X-NLP-Request-Id'],
            ],
        ], JSON_THROW_ON_ERROR));
    }
};

try {
    (new HostAgentClient($config, $modelsErrorTransport))->models('lmstudio');
    $failures[] = 'a missing models service was accepted';
} catch (AgentException $exception) {
    $assert($exception->errorCode === 'agent_not_found', 'models 404 did not map to agent_not_found');
    $assert($exception->httpStatus === 502, 'models 404 did not map to 502');
    $assert($exception->possiblyDispatched === false, 'models 404 was marked ambiguous');
}

$upstreamErrorTransport = new class implements AgentTransport {
    public function send(string $method, string $url, array $headers, string $body, int $timeoutMs, int $maxBytes): AgentResponse
    {
        return new AgentResponse(502, [
            'content-type' => ['application/json'],
            'x-nlp-request-id' => [$headers['X-NLP-Request-Id']],
        ], json_encode([
            'error' => [
                'code' => 'upstream_error',
                'message' => 'LM Studio could not find that downloaded model or loaded instance.',
                'request_id' => $headers['X-NLP-Request-Id'],
            ],
        ], JSON_THROW_ON_ERROR));
    }
};

try {
    (new HostAgentClient($config, $upstreamErrorTransport))->startModelControl('lmstudio', 'load', 'local-llm');
    $failures[] = 'an upstream model error was accepted';
} catch (AgentException $exception) {
    $assert($exception->errorCode === 'upstream_error', 'upstream 502 did not map to upstream_error');
    $assert($exception->httpStatus === 502, 'upstream 502 did not stay 502');
    $assert($exception->possiblyDispatched === false, 'a definitive upstream 502 was marked ambiguous');
    $assert($exception->agentCode === 'upstream_error', 'upstream error code was not retained');
    $assert(
        $exception->getMessage() === 'LM Studio could not find that downloaded model or loaded instance.',
        'upstream 502 lost the agent message: '.$exception->getMessage(),
    );
}

$timeoutTransport = new class implements AgentTransport {
    public function send(string $method, string $url, array $headers, string $body, int $timeoutMs, int $maxBytes): AgentResponse
    {
        return new AgentResponse(504, [
            'content-type' => ['application/json'],
            'x-nlp-request-id' => [$headers['X-NLP-Request-Id']],
        ], json_encode([
            'error' => [
                'code' => 'upstream_timeout',
                'message' => 'LM Studio did not answer before the load timeout. The model may still be loading.',
                'request_id' => $headers['X-NLP-Request-Id'],
            ],
        ], JSON_THROW_ON_ERROR));
    }
};

try {
    (new HostAgentClient($config, $timeoutTransport))->startModelControl('lmstudio', 'load', 'local-llm');
    $failures[] = 'an upstream model timeout was accepted';
} catch (AgentException $exception) {
    $assert($exception->errorCode === 'upstream_timeout', 'upstream 504 did not map to upstream_timeout');
    $assert($exception->httpStatus === 504, 'upstream 504 did not stay 504');
    $assert($exception->possiblyDispatched === true, 'an upstream 504 was not marked ambiguous');
    $assert($exception->agentCode === 'upstream_timeout', 'upstream timeout code was not retained');
    $assert(
        $exception->getMessage() === 'LM Studio did not answer before the load timeout. The model may still be loading.',
        'upstream 504 lost the agent message: '.$exception->getMessage(),
    );
}

$controlTransport = new class implements AgentTransport {
    /** @var list<array{headers: array<string, string>, body: string, url: string}> */
    public array $requests = [];

    /** @var list<AgentResponse> */
    public array $responses = [];
    private int $index = 0;

    public function send(string $method, string $url, array $headers, string $body, int $timeoutMs, int $maxBytes): AgentResponse
    {
        $this->requests[] = compact('headers', 'body', 'url');
        $response = $this->responses[$this->index++] ?? new AgentResponse(500, [], '');

        if ($response->status >= 200 && $response->status < 300) {
            return new AgentResponse($response->status, [
                'content-type' => ['application/json'],
                'x-nlp-request-id' => [$headers['X-NLP-Request-Id']],
            ], $response->body);
        }

        return new AgentResponse($response->status, [
            'content-type' => ['application/json'],
            'x-nlp-request-id' => [$headers['X-NLP-Request-Id']],
        ], $response->body);
    }
};

$operationBody = json_encode([
    'operation' => [
        'id' => 'op_0123456789abcdefghijklmnopqrstuv',
        'service_id' => 'llm',
        'action' => 'start',
        'state' => 'queued',
        'accepted_at' => '2026-11-15T00:00:00Z',
        'started_at' => null,
        'finished_at' => null,
        'error_code' => null,
        'message' => null,
    ],
], JSON_THROW_ON_ERROR);
$controlTransport->responses = [new AgentResponse(202, [], $operationBody)];
$controlConfig = new HostAgentConfig(
    true,
    'https://agent.test',
    'nlp-test-1',
    $fixture['test_key']['secret_base64url'],
    '',
    null,
    5000,
    65536,
    true,
    15000,
);
$controlClient = new HostAgentClient($controlConfig, $controlTransport);
$idempotency = '8f14e45f-ceea-4b3e-9d2a-1c6a7b8d9e0f';
$requestId = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
$operation = $controlClient->start('llm', $idempotency, $requestId);
$assert($operation->state === 'queued', 'control operation state was not parsed');
$assert($controlTransport->requests[0]['headers']['Idempotency-Key'] === $idempotency, 'control header omitted the idempotency key');
$assert($controlTransport->requests[0]['headers']['X-NLP-Request-Id'] === $requestId, 'control request reused another request ID');

$conflictTransport = new class($operationBody) implements AgentTransport {
    public function __construct(private readonly string $body)
    {
    }

    public function send(string $method, string $url, array $headers, string $body, int $timeoutMs, int $maxBytes): AgentResponse
    {
        return new AgentResponse(409, [
            'content-type' => ['application/json'],
            'x-nlp-request-id' => [$headers['X-NLP-Request-Id']],
        ], json_encode([
            'error' => ['code' => 'control_in_progress', 'message' => 'busy', 'request_id' => $headers['X-NLP-Request-Id']],
        ], JSON_THROW_ON_ERROR));
    }
};

try {
    (new HostAgentClient($controlConfig, $conflictTransport))->stop('llm', $idempotency, $requestId);
    $failures[] = 'control conflict was accepted';
} catch (AgentException $exception) {
    $assert($exception->errorCode === 'control_in_progress', 'control conflict was not typed');
    $assert($exception->agentCode === 'control_in_progress', 'agent error code was not retained');
    $assert($exception->httpStatus === 409, 'control conflict did not map to 409');
    $assert($exception->possiblyDispatched === false, 'definitive 409 was marked ambiguous');
}

$invalidOperationTransport = new class implements AgentTransport {
    public function send(string $method, string $url, array $headers, string $body, int $timeoutMs, int $maxBytes): AgentResponse
    {
        return new AgentResponse(202, [
            'content-type' => ['application/json'],
            'x-nlp-request-id' => [$headers['X-NLP-Request-Id']],
        ], json_encode(['operation' => ['id' => 'not-an-operation']], JSON_THROW_ON_ERROR));
    }
};

try {
    (new HostAgentClient($controlConfig, $invalidOperationTransport))->start('llm', $idempotency, $requestId);
    $failures[] = 'invalid control operation payload was accepted';
} catch (AgentException $exception) {
    $assert($exception->errorCode === 'invalid_response', 'invalid control payload was not typed');
    $assert($exception->possiblyDispatched === true, 'invalid 2xx control payload was not marked ambiguous');
    $assert($exception->httpStatus === 502, 'invalid control payload did not map to 502');
}

$assertConfigMessage = static function (
    HostAgentConfig $config,
    string $expectedMessage,
    string $label,
) use (&$failures): void {
    try {
        $config->assertUsable();
        $failures[] = $label.' was accepted';
    } catch (AgentException $exception) {
        if ($exception->errorCode !== 'agent_configuration_invalid') {
            $failures[] = $label.' did not report a configuration error';
        }
        if ($exception->httpStatus !== 422) {
            $failures[] = $label.' did not map to HTTP 422';
        }
        if ($exception->getMessage() !== $expectedMessage) {
            $failures[] = $label.' used the wrong message: '.$exception->getMessage();
        }
    }
};

$agentConfig = static fn (string $url, string $keyId, string $secret): HostAgentConfig
    => new HostAgentConfig(true, $url, $keyId, $secret, '', null, 1000, 65536);
$secretBase64Url = $fixture['test_key']['secret_base64url'];
$shortSecret = rtrim(strtr(base64_encode(str_repeat('a', 16)), '+/', '-_'), '=');

$assertConfigMessage(
    $agentConfig('', 'nlp-test-1', $secretBase64Url),
    'Set the host agent HTTPS origin in the extension settings.',
    'a missing agent URL',
);
$assertConfigMessage(
    $agentConfig('http://agent.test', 'nlp-test-1', $secretBase64Url),
    'The host agent URL must be an HTTPS origin without a path.',
    'a non-HTTPS agent URL',
);
$assertConfigMessage(
    $agentConfig('https://agent.test/v1', 'nlp-test-1', $secretBase64Url),
    'The host agent URL must be an HTTPS origin without a path.',
    'an agent URL with a path',
);
$assertConfigMessage(
    $agentConfig('https://agent.test', '', $secretBase64Url),
    'Set the host agent key ID in the extension settings.',
    'a missing agent key ID',
);
$assertConfigMessage(
    $agentConfig('https://agent.test', 'Bad Key', $secretBase64Url),
    'The host agent key ID is invalid.',
    'an invalid agent key ID',
);
$assertConfigMessage(
    $agentConfig('https://agent.test', 'nlp-test-1', ''),
    'Set the host agent key secret in the extension settings.',
    'a missing agent key secret',
);
$assertConfigMessage(
    $agentConfig('https://agent.test', 'nlp-test-1', 'not base64url!'),
    'The host agent secret is malformed.',
    'a malformed agent key secret',
);
$assertConfigMessage(
    $agentConfig('https://agent.test', 'nlp-test-1', $shortSecret),
    'The host agent secret must contain at least 256 bits.',
    'an agent key secret that is too short',
);

if ($failures !== []) {
    fwrite(STDERR, "Agent client failures:\n- ".implode("\n- ", $failures)."\n");
    exit(1);
}

echo "agent client: OK\n";
