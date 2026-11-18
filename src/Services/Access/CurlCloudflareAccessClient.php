<?php

namespace NuLaunchpad\Services\Access;

final class CurlCloudflareAccessClient implements CloudflareAccessClient
{
    private const BASE_URL = 'https://api.cloudflare.com/client/v4';
    private const HOST = 'api.cloudflare.com';
    private const TIMEOUT_MS = 4000;
    private const MAX_RESPONSE_BYTES = 65536;

    /**
     * @param array<string, mixed>|null $payload
     */
    public function request(
        string $method,
        string $path,
        string $apiToken,
        ?array $payload = null,
    ): CloudflareAccessResponse {
        if (! function_exists('curl_init')) {
            return new CloudflareAccessResponse(0, '', 0, 'curl_unavailable');
        }

        if (! defined('CURLOPT_RESOLVE')) {
            return new CloudflareAccessResponse(0, '', 0, 'curl_resolve_unavailable');
        }

        $method = strtoupper($method);
        if (! in_array($method, ['GET', 'POST', 'DELETE'], true)
            || ! str_starts_with($path, '/')
            || str_contains($path, '..')
            || preg_match('/[\r\n]/', $path) === 1) {
            return new CloudflareAccessResponse(0, '', 0, 'invalid_request');
        }

        if ($apiToken === '' || strlen($apiToken) > 4096 || preg_match('/[\r\n]/', $apiToken)) {
            return new CloudflareAccessResponse(0, '', 0, 'invalid_key');
        }

        $ip = gethostbyname(self::HOST);
        if (! filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4)) {
            return new CloudflareAccessResponse(0, '', 0, 'dns_failed');
        }

        if ($this->isBlockedAddress($ip)) {
            return new CloudflareAccessResponse(0, '', 0, 'blocked_target');
        }

        $url = self::BASE_URL.$path;
        $body = '';
        $tooLarge = false;
        $startedAt = microtime(true);
        $handle = curl_init($url);

        if ($handle === false) {
            return new CloudflareAccessResponse(0, '', 0, 'curl_unavailable');
        }

        $headers = [
            'Accept: application/json',
            'Authorization: Bearer '.$apiToken,
        ];
        $options = [
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_MAXREDIRS => 0,
            CURLOPT_CONNECTTIMEOUT_MS => min(2000, self::TIMEOUT_MS),
            CURLOPT_TIMEOUT_MS => self::TIMEOUT_MS,
            CURLOPT_PROXY => '',
            CURLOPT_NOPROXY => '*',
            CURLOPT_SSL_VERIFYPEER => true,
            CURLOPT_SSL_VERIFYHOST => 2,
            CURLOPT_USERAGENT => 'NuLaunchpad/1.0',
            CURLOPT_RESOLVE => [sprintf('%s:443:%s', self::HOST, $ip)],
            CURLOPT_WRITEFUNCTION => static function ($curl, string $chunk) use (&$body, &$tooLarge): int {
                if (strlen($body) + strlen($chunk) > self::MAX_RESPONSE_BYTES) {
                    $tooLarge = true;

                    return 0;
                }

                $body .= $chunk;

                return strlen($chunk);
            },
        ];

        if ($method === 'POST') {
            try {
                $encoded = json_encode($payload ?? [], JSON_THROW_ON_ERROR);
            } catch (\JsonException) {
                curl_close($handle);

                return new CloudflareAccessResponse(0, '', 0, 'invalid_payload');
            }

            $headers[] = 'Content-Type: application/json';
            $options[CURLOPT_POST] = true;
            $options[CURLOPT_POSTFIELDS] = $encoded;
        } elseif ($method === 'DELETE') {
            $options[CURLOPT_CUSTOMREQUEST] = 'DELETE';
        }

        $options[CURLOPT_HTTPHEADER] = $headers;
        curl_setopt_array($handle, $options);

        $executed = curl_exec($handle);
        $status = (int) curl_getinfo($handle, CURLINFO_RESPONSE_CODE);
        $error = $tooLarge
            ? 'response_too_large'
            : (curl_errno($handle) !== 0 || $executed === false ? 'transport_error' : null);
        curl_close($handle);

        return new CloudflareAccessResponse(
            $status,
            $body,
            (int) round((microtime(true) - $startedAt) * 1000),
            $error,
        );
    }

    private function isBlockedAddress(string $ip): bool
    {
        $long = ip2long($ip);

        if ($long === false) {
            return true;
        }

        return ($long >= ip2long('0.0.0.0') && $long <= ip2long('0.255.255.255'))
            || ($long >= ip2long('169.254.0.0') && $long <= ip2long('169.254.255.255'))
            || ($long >= ip2long('224.0.0.0') && $long <= ip2long('255.255.255.255'));
    }
}
