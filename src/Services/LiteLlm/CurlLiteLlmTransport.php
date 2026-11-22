<?php

namespace NuLaunchpad\Services\LiteLlm;

final class CurlLiteLlmTransport implements LiteLlmTransport, LmStudioTransport
{
    private const TIMEOUT_MS = 4000;
    // An unload is quick; a load is bounded by the Panel setting instead.
    private const UNLOAD_TIMEOUT_MS = 15000;
    // /model/info includes each deployment's full parameter set and can
    // exceed 64 KiB with a normal local model list. Keep a bounded cap with
    // enough room for the 200-entry model-map limit.
    private const MAX_RESPONSE_BYTES = 2 * 1024 * 1024;

    public function getModels(string $baseUrl, string $apiKey): LiteLlmResponse
    {
        return $this->request('GET', $baseUrl, '/v1/models', $apiKey);
    }

    public function getInventory(string $baseUrl): LiteLlmResponse
    {
        return $this->send('GET', $baseUrl, '/api/v0/models', null);
    }

    /**
     * @param array<string, mixed> $payload
     */
    public function chatCompletion(
        string $baseUrl,
        ?string $apiKey,
        array $payload,
        int $timeoutMs = 20000,
    ): LiteLlmResponse {
        if ($apiKey !== null && ($apiKey === '' || preg_match('/[\r\n]/', $apiKey))) {
            return new LiteLlmResponse(0, '', 0, 'invalid_key');
        }

        if ($timeoutMs < 1) {
            return new LiteLlmResponse(0, '', 0, 'invalid_request');
        }

        return $this->send(
            'POST',
            $baseUrl,
            '/v1/chat/completions',
            $apiKey,
            $payload,
            $timeoutMs,
        );
    }

    public function loadModel(
        string $baseUrl,
        string $model,
        int $timeoutMs,
        LmStudioLoadOptions $options = new LmStudioLoadOptions(),
    ): LiteLlmResponse {
        return $this->send(
            'POST',
            $baseUrl,
            '/api/v1/models/load',
            null,
            ['model' => $model] + $options->payload(),
            $timeoutMs,
        );
    }

    /**
     * The optional timeout lets a caller bound an unload; the default keeps the
     * existing 15-second behavior.
     */
    public function unloadModel(
        string $baseUrl,
        string $instanceId,
        int $timeoutMs = self::UNLOAD_TIMEOUT_MS,
    ): LiteLlmResponse {
        return $this->send('POST', $baseUrl, '/api/v1/models/unload', null, ['instance_id' => $instanceId], $timeoutMs);
    }

    public function request(
        string $method,
        string $baseUrl,
        string $path,
        string $apiKey,
        ?array $payload = null,
    ): LiteLlmResponse {
        if ($apiKey === '' || preg_match('/[\r\n]/', $apiKey)) {
            return new LiteLlmResponse(0, '', 0, 'invalid_key');
        }

        return $this->send($method, $baseUrl, $path, $apiKey, $payload);
    }

    /**
     * @param array<string, mixed>|null $payload
     */
    private function send(
        string $method,
        string $baseUrl,
        string $path,
        ?string $apiKey,
        ?array $payload = null,
        int $timeoutMs = self::TIMEOUT_MS,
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

        $headers = ['Accept: application/json'];
        if ($apiKey !== null) {
            $headers[] = 'Authorization: Bearer '.$apiKey;
        }

        $options = [
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_MAXREDIRS => 0,
            CURLOPT_CONNECTTIMEOUT_MS => min(2000, $timeoutMs),
            CURLOPT_TIMEOUT_MS => $timeoutMs,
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
        $errno = curl_errno($handle);
        $connected = (float) curl_getinfo($handle, CURLINFO_CONNECT_TIME) > 0;
        $error = $tooLarge
            ? 'response_too_large'
            : ($errno !== 0 || $executed === false
                ? ($errno === CURLE_OPERATION_TIMEDOUT && $connected ? 'timeout' : 'transport_error')
                : null);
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
