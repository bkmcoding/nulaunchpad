<?php

declare(strict_types=1);

/**
 * Verify the shared contract 1.1 / wire revision 2 HMAC vectors.
 *
 * Run from the extension root:
 *   php tests/php/agent_hmac_vectors.php
 */
$fixture = __DIR__ . '/../fixtures/agent-hmac-vectors.json';
$raw = file_get_contents($fixture);

if ($raw === false) {
    fwrite(STDERR, "Unable to read {$fixture}\n");
    exit(1);
}

try {
    $data = json_decode($raw, true, 512, JSON_THROW_ON_ERROR);
} catch (JsonException $exception) {
    fwrite(STDERR, "Invalid fixture JSON: {$exception->getMessage()}\n");
    exit(1);
}

function decodeBase64Url(string $value): string
{
    $padding = strlen($value) % 4;
    if ($padding !== 0) {
        $value .= str_repeat('=', 4 - $padding);
    }

    $decoded = base64_decode(strtr($value, '-_', '+/'), true);
    if ($decoded === false) {
        throw new RuntimeException('Invalid base64url value');
    }

    return $decoded;
}

function encodeBase64Url(string $value): string
{
    return rtrim(strtr(base64_encode($value), '+/', '-_'), '=');
}

function signature(string $canonical, string $secret): string
{
    return encodeBase64Url(hash_hmac('sha256', $canonical, $secret, true));
}

$secret = decodeBase64Url($data['test_key']['secret_base64url']);
$wrongSecret = decodeBase64Url($data['wrong_secret_base64url']);
$signingSecrets = [
    'test_key' => $secret,
    'wrong_secret' => $wrongSecret,
];
$failures = [];
$positiveCount = 0;
$negativeCount = 0;

foreach ($data['vectors'] as $vector) {
    $positiveCount++;
    $actual = signature($vector['canonical'], $secret);

    if (!hash_equals($vector['signature'], $actual)) {
        $failures[] = "{$vector['id']}: expected {$vector['signature']}, got {$actual}";
    }
}

foreach ($data['negative_vectors'] as $vector) {
    $negativeCount++;
    $requestActual = signature($vector['request_canonical'], $secret);

    if (hash_equals($vector['signature'], $requestActual)) {
        $failures[] = "{$vector['id']}: signature unexpectedly verifies against the request canonical string";
    }

    $signedWith = $vector['signed_with'] ?? null;
    if (!is_string($signedWith) || !isset($signingSecrets[$signedWith])) {
        $failures[] = "{$vector['id']}: signed_with does not name a fixture secret";
        continue;
    }

    $signedActual = signature($vector['signed_canonical'], $signingSecrets[$signedWith]);
    if (!hash_equals($vector['signature'], $signedActual)) {
        $failures[] = "{$vector['id']}: signed canonical fixture does not reproduce";
    }
}

if ($failures !== []) {
    fwrite(STDERR, "HMAC vector failures:\n- " . implode("\n- ", $failures) . "\n");
    exit(1);
}

printf(
    "agent HMAC vectors: OK (%d positive, %d negative, wire revision 2)\n",
    $positiveCount,
    $negativeCount
);
