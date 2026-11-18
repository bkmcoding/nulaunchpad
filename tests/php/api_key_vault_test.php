<?php

namespace Illuminate\Support\Facades {
    if (! class_exists(Crypt::class, false)) {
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

                return strrev(base64_decode(substr($value, strlen('test-cipher:')), true));
            }
        }
    }
}

namespace {
    require __DIR__ . '/../../src/Services/ApiKeyVault.php';
    require __DIR__ . '/../../src/Services/LiteLlm/LiteLlmManagedKeyGuard.php';
    require __DIR__ . '/../../src/Services/Access/AccessKeyGuard.php';
    require __DIR__ . '/../../src/Http/Controllers/Admin/LaunchpadServiceController.php';

    $vault = new \NuLaunchpad\Services\ApiKeyVault();
    $ciphertext = $vault->encrypt('sk-live-secret');

    if ($ciphertext === 'sk-live-secret' || str_contains($ciphertext, 'sk-live-secret')) {
        fwrite(STDERR, "API key encryption exposed the plaintext.\n");
        exit(1);
    }

    if ($vault->decrypt($ciphertext) !== 'sk-live-secret') {
        fwrite(STDERR, "API key decryption did not round-trip.\n");
        exit(1);
    }

    if ($vault->decrypt(null) !== null || $vault->decrypt('') !== null) {
        fwrite(STDERR, "Missing API key ciphertext must decrypt to null.\n");
        exit(1);
    }

    if ($vault->mask($ciphertext) !== \NuLaunchpad\Services\ApiKeyVault::MASK) {
        fwrite(STDERR, "Stored API keys must be fixed-masked.\n");
        exit(1);
    }

    if ($vault->mask(null) !== null || $vault->mask('') !== null) {
        fwrite(STDERR, "Missing API keys must not be presented as stored.\n");
        exit(1);
    }

    $controller = new \NuLaunchpad\Http\Controllers\Admin\LaunchpadServiceController($vault);
    $normalise = new \ReflectionMethod($controller, 'normalise');
    $normalise->setAccessible(true);
    $normalised = $normalise->invoke($controller, [
        'label' => 'LiteLLM',
        'kind' => 'link',
        'url' => 'https://llm.example.test',
        'api_key' => 'sk-live-secret',
        'clear_api_key' => false,
    ]);

    if (isset($normalised['api_key']) || isset($normalised['clear_api_key'])) {
        fwrite(STDERR, "API key request fields must not reach the database payload.\n");
        exit(1);
    }

    if (($normalised['api_key_ciphertext'] ?? null) === 'sk-live-secret') {
        fwrite(STDERR, "API keys must be stored as ciphertext.\n");
        exit(1);
    }

    echo "All API key vault tests passed.\n";
}
