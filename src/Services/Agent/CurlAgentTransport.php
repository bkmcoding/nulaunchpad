<?php

namespace NuLaunchpad\Services\Agent;

final class CurlAgentTransport implements AgentTransport
{
    public function __construct(
        private readonly ?string $caFile = null,
        private readonly ?string $pin = null,
    ) {
    }

    public function send(
        string $method,
        string $url,
        array $headers,
        string $body,
        int $timeoutMs,
        int $maxBytes,
    ): AgentResponse {
        if (! extension_loaded('curl') || ! function_exists('curl_init')) {
            throw new AgentException('transport_unavailable', 'The host agent requires the cURL extension.', 503);
        }

        $responseHeaders = [];
        $responseBody = '';
        $tooLarge = false;

        $handle = curl_init($url);
        if ($handle === false) {
            throw new AgentException('transport_error', 'The host agent request could not be created.', 502);
        }

        $options = [
            CURLOPT_CUSTOMREQUEST => $method,
            CURLOPT_RETURNTRANSFER => false,
            CURLOPT_HEADER => false,
            CURLOPT_FOLLOWLOCATION => false,
            CURLOPT_PROXY => '',
            CURLOPT_NOPROXY => '*',
            CURLOPT_SSL_VERIFYPEER => true,
            CURLOPT_SSL_VERIFYHOST => 2,
            CURLOPT_SSLVERSION => CURL_SSLVERSION_TLSv1_2,
            CURLOPT_CONNECTTIMEOUT_MS => min($timeoutMs, 3000),
            CURLOPT_TIMEOUT_MS => $timeoutMs,
            CURLOPT_PROTOCOLS => CURLPROTO_HTTPS,
            CURLOPT_REDIR_PROTOCOLS => CURLPROTO_HTTPS,
            CURLOPT_HTTPHEADER => $this->headerLines($headers),
            CURLOPT_HEADERFUNCTION => function ($curl, string $line) use (&$responseHeaders): int {
                $length = strlen($line);
                $trimmed = trim($line);

                if ($trimmed === '' || str_starts_with($trimmed, 'HTTP/')) {
                    return $length;
                }

                $separator = strpos($trimmed, ':');
                if ($separator === false) {
                    return $length;
                }

                $name = strtolower(trim(substr($trimmed, 0, $separator)));
                $value = trim(substr($trimmed, $separator + 1));
                $responseHeaders[$name][] = $value;

                return $length;
            },
            CURLOPT_WRITEFUNCTION => function ($curl, string $chunk) use (&$responseBody, &$tooLarge, $maxBytes): int {
                if (strlen($responseBody) + strlen($chunk) > $maxBytes) {
                    $tooLarge = true;

                    return 0;
                }

                $responseBody .= $chunk;

                return strlen($chunk);
            },
        ];

        if ($method === 'GET') {
            $options[CURLOPT_HTTPGET] = true;
        } else {
            $options[CURLOPT_POSTFIELDS] = $body;
        }

        if ($this->caFile !== null && $this->caFile !== '') {
            $options[CURLOPT_CAINFO] = $this->caFile;
        }

        if ($this->pin !== null && $this->pin !== '') {
            $options[CURLOPT_PINNEDPUBLICKEY] = $this->pin;
        }

        curl_setopt_array($handle, $options);
        $executed = curl_exec($handle);
        $status = (int) curl_getinfo($handle, CURLINFO_RESPONSE_CODE);
        $error = curl_error($handle);
        curl_close($handle);

        if ($executed === false || $tooLarge) {
            throw new AgentException(
                $tooLarge ? 'response_too_large' : 'transport_error',
                $tooLarge ? 'The host agent response exceeded the configured limit.' : 'The host agent connection failed.',
                502,
            );
        }

        if ($error !== '') {
            throw new AgentException('transport_error', 'The host agent connection failed.', 502);
        }

        return new AgentResponse($status, $responseHeaders, $responseBody);
    }

    /**
     * @param array<string, string> $headers
     * @return list<string>
     */
    private function headerLines(array $headers): array
    {
        $lines = [];
        foreach ($headers as $name => $value) {
            $lines[] = $name . ': ' . $value;
        }

        return $lines;
    }
}
