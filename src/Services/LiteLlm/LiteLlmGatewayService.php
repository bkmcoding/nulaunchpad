<?php

namespace NuLaunchpad\Services\LiteLlm;

use NuLaunchpad\Models\LaunchpadService;
use NuLaunchpad\Services\ApiKeyVault;
use Pterodactyl\Services\Extensions\ExtensionSettingsRegistry;
use Throwable;

final class LiteLlmGatewayService
{
    private const MAX_MODELS = 100;

    public function __construct(
        private readonly LiteLlmTransport $transport = new CurlLiteLlmTransport(),
    ) {
    }

    /**
     * @return array{
     *     checked_at: string,
     *     gateway: array{state: string, http_status: int|null, latency_ms: int|null, message: string|null},
     *     models: list<string>,
     *     admin_url: string|null
     * }
     */
    public function inspect(
        LaunchpadService $service,
        ExtensionSettingsRegistry $settings,
        ApiKeyVault $vault,
        bool $rootAdmin,
    ): array {
        $config = $settings->get('nulaunchpad');
        $baseUrl = $this->normaliseBaseUrl($config->get('litellm_base_url', ''));
        $adminUrl = $rootAdmin
            ? $this->normaliseAdminUrl($config->get('litellm_admin_url', ''))
            : null;

        if ($baseUrl === null) {
            return $this->result(
                'unknown',
                null,
                null,
                'Set the LiteLLM server URL in the extension settings.',
                [],
                $adminUrl,
            );
        }

        $ciphertext = $service->api_key_ciphertext ?? null;
        if (! is_string($ciphertext) || $ciphertext === '') {
            return $this->result(
                'unknown',
                null,
                null,
                'Store a LiteLLM API key for this service in Manage links.',
                [],
                $adminUrl,
            );
        }

        try {
            $apiKey = $vault->decrypt($ciphertext);
        } catch (Throwable) {
            $apiKey = null;
        }

        if (! is_string($apiKey)
            || trim($apiKey) === ''
            || strlen($apiKey) > 4096
            || preg_match('/[\r\n]/', $apiKey)) {
            return $this->result(
                'unknown',
                null,
                null,
                'The stored LiteLLM key could not be read.',
                [],
                $adminUrl,
            );
        }

        return $this->classify(
            $this->transport->getModels($baseUrl, $apiKey),
            $adminUrl,
        );
    }

    /**
     * @return array{
     *     checked_at: string,
     *     gateway: array{state: string, http_status: int|null, latency_ms: int|null, message: string|null},
     *     models: list<string>,
     *     admin_url: string|null
     * }
     */
    private function classify(LiteLlmResponse $response, ?string $adminUrl): array
    {
        $status = $response->status;
        $latency = $status > 0 ? $response->latencyMs : null;

        if ($response->error !== null || $status === 0) {
            return $this->result(
                'unknown',
                null,
                null,
                'The LiteLLM gateway could not be reached.',
                [],
                $adminUrl,
            );
        }

        if ($status === 200) {
            $decoded = json_decode($response->body, true);
            $rawModels = is_array($decoded) ? ($decoded['data'] ?? null) : null;

            if (! is_array($rawModels)) {
                return $this->result(
                    'unknown',
                    $status,
                    $latency,
                    'LiteLLM returned an invalid model list.',
                    [],
                    $adminUrl,
                );
            }

            $models = $this->models($rawModels);

            if ($rawModels !== [] && $models === []) {
                return $this->result(
                    'unknown',
                    $status,
                    $latency,
                    'LiteLLM returned no usable model aliases.',
                    [],
                    $adminUrl,
                );
            }

            return $this->result('up', $status, $latency, null, $models, $adminUrl);
        }

        [$state, $message] = match (true) {
            $status === 401 || $status === 403 => ['degraded', 'LiteLLM rejected the stored API key.'],
            $status === 404 || $status === 405 => ['degraded', 'The LiteLLM models endpoint was not found.'],
            $status === 429 => ['degraded', 'LiteLLM is rate limiting requests.'],
            $status >= 300 && $status < 400 => ['degraded', 'LiteLLM returned an unexpected redirect.'],
            $status >= 400 && $status < 500 => ['degraded', 'LiteLLM rejected the read-only request.'],
            $status >= 500 => ['down', 'LiteLLM returned a server error.'],
            default => ['unknown', 'LiteLLM returned an unexpected response.'],
        };

        return $this->result($state, $status, $latency, $message, [], $adminUrl);
    }

    /**
     * @param list<mixed> $entries
     * @return list<string>
     */
    private function models(array $entries): array
    {
        $models = [];

        foreach ($entries as $entry) {
            if (! is_array($entry) || ! is_string($entry['id'] ?? null)) {
                continue;
            }

            $id = trim((string) preg_replace('/[\x00-\x1F\x7F]/', '', $entry['id']));
            if ($id === '') {
                continue;
            }

            $id = substr($id, 0, 120);
            if (! in_array($id, $models, true)) {
                $models[] = $id;
            }

            if (count($models) >= self::MAX_MODELS) {
                break;
            }
        }

        return $models;
    }

    private function normaliseBaseUrl(mixed $value): ?string
    {
        $url = $this->normaliseHttpUrl($value, false);

        return $url === null ? null : rtrim($url, '/');
    }

    private function normaliseAdminUrl(mixed $value): ?string
    {
        return $this->normaliseHttpUrl($value, true);
    }

    private function normaliseHttpUrl(mixed $value, bool $allowPath): ?string
    {
        if (! is_string($value) || trim($value) === '') {
            return null;
        }

        $value = trim($value);
        $parts = parse_url($value);

        if (! is_array($parts)
            || ! in_array(strtolower((string) ($parts['scheme'] ?? '')), ['http', 'https'], true)
            || ! isset($parts['host'])
            || isset($parts['user'])
            || isset($parts['pass'])
            || isset($parts['query'])
            || isset($parts['fragment'])
            || (! $allowPath && ! in_array((string) ($parts['path'] ?? ''), ['', '/'], true))) {
            return null;
        }

        return $value;
    }

    /**
     * @param list<string> $models
     * @return array{
     *     checked_at: string,
     *     gateway: array{state: string, http_status: int|null, latency_ms: int|null, message: string|null},
     *     models: list<string>,
     *     admin_url: string|null
     * }
     */
    private function result(
        string $state,
        ?int $httpStatus,
        ?int $latency,
        ?string $message,
        array $models,
        ?string $adminUrl,
    ): array {
        return [
            'checked_at' => now()->toAtomString(),
            'gateway' => [
                'state' => $state,
                'http_status' => $httpStatus,
                'latency_ms' => $latency,
                'message' => $message,
            ],
            'models' => $models,
            'admin_url' => $adminUrl,
        ];
    }
}
