<?php

namespace NuLaunchpad\Services\Agent;

final class HostAgentSigner
{
    public static function canonical(
        string $method,
        string $requestTarget,
        string $keyId,
        string $timestamp,
        string $nonce,
        string $requestId,
        string $idempotencyKey,
        string $body,
    ): string {
        return implode("\n", [
            $method,
            $requestTarget,
            $keyId,
            $timestamp,
            $nonce,
            $requestId,
            $idempotencyKey,
            hash('sha256', $body),
        ]);
    }

    public static function sign(
        string $method,
        string $requestTarget,
        string $keyId,
        string $timestamp,
        string $nonce,
        string $requestId,
        string $idempotencyKey,
        string $body,
        string $secret,
    ): string {
        $canonical = self::canonical(
            $method,
            $requestTarget,
            $keyId,
            $timestamp,
            $nonce,
            $requestId,
            $idempotencyKey,
            $body,
        );

        return self::base64Url(hash_hmac('sha256', $canonical, $secret, true));
    }

    public static function base64Url(string $value): string
    {
        return rtrim(strtr(base64_encode($value), '+/', '-_'), '=');
    }

    public static function nonce(): string
    {
        return self::base64Url(random_bytes(24));
    }

    public static function requestId(): string
    {
        $bytes = random_bytes(16);
        $bytes[6] = chr((ord($bytes[6]) & 0x0f) | 0x40);
        $bytes[8] = chr((ord($bytes[8]) & 0x3f) | 0x80);
        $hex = bin2hex($bytes);

        return sprintf(
            '%s-%s-%s-%s-%s',
            substr($hex, 0, 8),
            substr($hex, 8, 4),
            substr($hex, 12, 4),
            substr($hex, 16, 4),
            substr($hex, 20, 12),
        );
    }
}
