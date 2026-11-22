<?php

declare(strict_types=1);

if ($argc < 5) {
    fwrite(STDERR, "usage: tls_agent_server.php CERT KEY PORT READY_FILE\n");
    exit(2);
}

[$script, $certFile, $keyFile, $port, $readyFile] = $argv;

$context = stream_context_create([
    'ssl' => [
        'local_cert' => $certFile,
        'local_pk' => $keyFile,
        'verify_peer' => false,
        'verify_peer_name' => false,
        'allow_self_signed' => true,
    ],
]);

$server = @stream_socket_server(
    'tls://127.0.0.1:'.$port,
    $errno,
    $error,
    STREAM_SERVER_BIND | STREAM_SERVER_LISTEN,
    $context,
);

if ($server === false) {
    file_put_contents($readyFile, 'error:'.$error);

    exit(1);
}

file_put_contents($readyFile, 'ready');

$bodies = [
    '/v1/host' => [
        'api_version' => '1.3',
        'signing_revision' => 2,
        'agent_version' => 'test',
        'hostname' => 'test-host',
        'started_at' => '2026-11-21T00:00:00Z',
        'capabilities' => ['inventory.http', 'models.control', 'metrics.host'],
    ],
    '/v1/host/metrics' => [
        'metrics' => [
            'cpu' => ['usage_percent' => 1.0, 'load_average' => [1.0, 1.0, 1.0]],
            'memory' => [
                'total_bytes' => 68719476736,
                'available_bytes' => 34359738368,
                'swap_used_bytes' => 0,
                'pressure' => 'normal',
            ],
            'gpu' => ['model' => 'test-gpu', 'utilization_percent' => 0, 'memory_used_bytes' => 0],
        ],
    ],
    '/v1/services/lmstudio-inventory/models' => [
        'message' => null,
        'models' => [[
            'id' => 'tls-model',
            'type' => 'llm',
            'state' => 'not-loaded',
            'quantization' => 'Q4',
            'size_bytes' => 1024,
        ]],
    ],
];

$deadline = time() + 30;

while (time() < $deadline) {
    $connection = @stream_socket_accept($server, 1);
    if ($connection === false) {
        continue;
    }

    stream_set_timeout($connection, 2);
    $request = '';
    while (! str_contains($request, "\r\n\r\n") && ! feof($connection)) {
        $chunk = fread($connection, 8192);
        if ($chunk === '' || $chunk === false) {
            break;
        }
        $request .= $chunk;
    }

    $requestLine = strtok($request, "\r\n");
    $parts = $requestLine === false ? [] : explode(' ', $requestLine);
    $path = parse_url($parts[1] ?? '/', PHP_URL_PATH);
    $body = $bodies[$path] ?? ['error' => 'not found'];
    $payload = json_encode($body, JSON_THROW_ON_ERROR);

    $requestId = '';
    foreach (array_slice(explode("\r\n", $request), 1) as $header) {
        if (stripos($header, 'X-NLP-Request-Id:') === 0) {
            $requestId = trim(substr($header, strlen('X-NLP-Request-Id:')));
            break;
        }
    }

    fwrite(
        $connection,
        "HTTP/1.1 200 OK\r\n"
        ."Content-Type: application/json\r\n"
        ."X-NLP-Request-Id: ".$requestId."\r\n"
        ."Content-Length: ".strlen($payload)."\r\n"
        ."Connection: close\r\n"
        ."\r\n"
        .$payload,
    );
    @fclose($connection);
}

@fclose($server);
