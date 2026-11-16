<?php

declare(strict_types=1);

require __DIR__.'/../../src/Services/Agent/HostAgentSigner.php';

use NuLaunchpad\Services\Agent\HostAgentSigner;

$fixture = __DIR__.'/../fixtures/agent-hmac-vectors.json';
$raw = file_get_contents($fixture);

if ($raw === false) {
    fwrite(STDERR, "Unable to read {$fixture}\n");
    exit(1);
}

$data = json_decode($raw, true, 512, JSON_THROW_ON_ERROR);
$secret = base64_decode(strtr($data['test_key']['secret_base64url'], '-_', '+/').'=', true);

if ($secret === false) {
    fwrite(STDERR, "Invalid fixture secret\n");
    exit(1);
}

$failures = [];

foreach ($data['vectors'] as $vector) {
    $actual = HostAgentSigner::sign(
        $vector['method'],
        $vector['path'],
        $vector['key_id'],
        $vector['timestamp'],
        $vector['nonce'],
        $vector['request_id'],
        $vector['idempotency_key'],
        '',
        $secret,
    );

    if (! hash_equals($vector['signature'], $actual)) {
        $failures[] = "{$vector['id']}: expected {$vector['signature']}, got {$actual}";
    }

    $canonical = HostAgentSigner::canonical(
        $vector['method'],
        $vector['path'],
        $vector['key_id'],
        $vector['timestamp'],
        $vector['nonce'],
        $vector['request_id'],
        $vector['idempotency_key'],
        '',
    );

    if ($canonical !== $vector['canonical']) {
        $failures[] = "{$vector['id']}: canonical string differs";
    }
}

$first = $data['vectors'][0];
$n3 = $data['negative_vectors'][2];
$withTrailingLf = HostAgentSigner::canonical(
    $first['method'],
    $first['path'],
    $first['key_id'],
    $first['timestamp'],
    $first['nonce'],
    $first['request_id'],
    '',
    '',
)."\n";
$n3Actual = HostAgentSigner::base64Url(hash_hmac('sha256', $withTrailingLf, $secret, true));

if (! hash_equals($n3['signature'], $n3Actual)) {
    $failures[] = "N3: trailing-LF signature does not reproduce";
}

if (HostAgentSigner::base64Url('a') !== 'YQ') {
    $failures[] = 'base64url is not unpadded';
}

if ($failures !== []) {
    fwrite(STDERR, "Signer failures:\n- ".implode("\n- ", $failures)."\n");
    exit(1);
}

printf("agent signer: OK (%d wire-revision-2 vectors)\n", count($data['vectors']));
