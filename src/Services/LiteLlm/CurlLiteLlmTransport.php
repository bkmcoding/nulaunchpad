<?php

namespace NuLaunchpad\Services\LiteLlm;

final class CurlLiteLlmTransport implements LiteLlmTransport
{
    private const TIMEOUT_MS = 4000;
    private const MAX_RESPONSE_BYTES = 65536;

    public function getModels(string $baseUrl, string $apiKey): LiteLlmResponse
    {
        return $this->request('GET', $baseUrl, '/v1/models', $apiKey);
    }

    public function request(
        string $method,
        string $baseUrl,
        string $path,
        string $apiKey,
        ?array $payload = null,
    ): LiteLlmResponse {
        if (! function_exists('curl_init')) {
            return new LiteLlmResponse(0, '', 0, 'curl_unavailable');
        }

        if (! defined('CURLOPT_RESOLVE')) {
            return new LiteLlmResponse(0, '', 0, 'curl_resolve_unavailable');
        }

        $method = strtoupper($method);
        if (! in_array($method, ['GET', 'POST'], true) || ! str_starts_with($path, '/')) {
            return new LiteLlmResponse(0, '', 0, 'invalid_request');
        }

        if ($apiKey === '' || preg_match('/[\r\n]/', $apiKey)) {
            return new LiteLlmResponse(0, '', 0, 'invalid_key');
        }

        $parts = parse_url($baseUrl);
        $scheme = is_array($parts) ? strtolower((string) ($parts['scheme'] ?? '')) : '';
        $host = is_array($parts) ? (string) ($parts['host'] ?? '') : '';

        if (! in_array($scheme, ['http', 'https'], true) || $host === '') {
            return new LiteLlmResponse(0, '', 0, 'invalid_target');
        }

        $port = (int) ($parts['port'] ?? ($scheme === 'https' ? 443 : 80));
        $ip = filter_var($host, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4)
            ? $host
            : gethostbyname($host);

        if (! filter_var($ip, FILTER_VALIDATE_IP, FILTER_FLAG_IPV4)) {
            return new LiteLlmResponse(0, '', 0, 'dns_failed');
        }

        if ($this->isBlockedAddress($ip)) {
            return new LiteLlmResponse(0, '', 0, 'blocked_target');
        }

        $url = rtrim($baseUrl, '/').$path;
        $body = '';
        $tooLarge = false;
        $startedAt = microtime(true);
        $handle = curl_init($url);

        if ($handle === false) {
            return new LiteLlmResponse(0, '', 0, 'curl_unavailable');
        }

        $headers = [
            'Accept: application/json',
            'Authorization: Bearer '.$apiKey,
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
            CURLOPT_RESOLVE => [sprintf('%s:%d:%s', $host, $port, $ip)],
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

                return new LiteLlmResponse(0, '', 0, 'invalid_payload');
            }

            $headers[] = 'Content-Type: application/json';
            $options[CURLOPT_POST] = true;
            $options[CURLOPT_POSTFIELDS] = $encoded;
        }

        $options[CURLOPT_HTTPHEADER] = $headers;
        curl_setopt_array($handle, $options);

        $executed = curl_exec($handle);
        $status = (int) curl_getinfo($handle, CURLINFO_RESPONSE_CODE);
        $error = $tooLarge
            ? 'response_too_large'
            : (curl_errno($handle) !== 0 || $executed === false ? 'transport_error' : null);
        curl_close($handle);

        return new LiteLlmResponse(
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
