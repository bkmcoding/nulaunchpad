<?php

namespace NuLaunchpad\Services;

use Illuminate\Support\Facades\Crypt;

final class ApiKeyVault
{
    public const MASK = '••••••••';

    public function encrypt(string $apiKey): string
    {
        return Crypt::encryptString($apiKey);
    }

    public function decrypt(?string $ciphertext): ?string
    {
        if ($ciphertext === null || $ciphertext === '') {
            return null;
        }

        return Crypt::decryptString($ciphertext);
    }

    public function mask(?string $ciphertext): ?string
    {
        return $ciphertext === null || $ciphertext === '' ? null : self::MASK;
    }
}
