<?php

namespace NuLaunchpad\Services\LiteLlm;

use NuLaunchpad\Models\LaunchpadService;
use NuLaunchpad\Services\ApiKeyVault;
use Pterodactyl\Services\Extensions\ExtensionSettingsRegistry;
use Throwable;

final class LmStudioSmokeService
{
    public const PROMPT = 'Reply with exactly: pong';

    public const MAX_TOKENS = 32;

    public const TIMEOUT_MS = 20000;

    private const MAX_RESPONSE_TEXT = 2000;

    private const MAX_ERROR_TEXT = 600;

    public function __construct(
        private readonly LiteLlmTransport $transport = new CurlLiteLlmTransport(),
    ) {
    }

    /**
     * Send one fixed, tiny prompt. A routed model is tested through its
     * LiteLLM alias; an unrouted model is tested directly against LM Studio.
     * Upstream failures are returned as probe results so the UI can show the
     * route, latency, and error without treating the probe as an API failure.
     *
     * @return array{
     *     ok: bool,
     *     route: 'litellm'|'lmstudio',
     *     model: string,
     *     alias: string|null,
     *     prompt: string,
     *     response: string|null,
     *     latency_ms: int|null,
     *     http_status: int|null,
     *     error_code: string|null,
     *     error: string|null
     * }
     */
    public function run(
        LaunchpadService $service,
        ExtensionSettingsRegistry $settings,
        ApiKeyVault $vault,
        string $model,
        ?string $alias = null,
    ): array {
        $model = $this->text($model, 200);
        if ($model === null) {
            return $this->result(
                'lmstudio',
                '',
                null,
                null,
                null,
                null,
                'invalid_model',
                'Choose a valid loaded model identifier.',
            );
        }

        $alias = $this->text($alias, 120);
        if ($alias !== null && preg_match('~^[A-Za-z0-9][A-Za-z0-9._:/-]*$~', $alias) !== 1) {
            return $this->result(
                'litellm',
                $model,
                $alias,
                null,
                null,
                null,
                'invalid_alias',
                'The LiteLLM alias is not valid.',
            );
        }

        return $alias === null
            ? $this->direct($settings, $model)
            : $this->litellm($service, $settings, $vault, $model, $alias);
    }

    /**
     * @return array<string, mixed>
     */
    private function litellm(
        LaunchpadService $service,
        ExtensionSettingsRegistry $settings,
        ApiKeyVault $vault,
        string $model,
        string $alias,
    ): array {
        $config = $settings->get('nulaunchpad');
        $base = HttpUrl::origin($config->get('litellm_base_url', ''));

        if ($base === null) {
            return $this->result(
                'litellm',
                $model,
                $alias,
                null,
                null,
                null,
                'litellm_not_configured',
                'Set the LiteLLM server URL in the extension settings.',
            );
        }

        $ciphertext = $service->api_key_ciphertext ?? null;
        if (! is_string($ciphertext) || $ciphertext === '') {
            return $this->result(
                'litellm',
                $model,
                $alias,
                null,
                null,
                null,
                'litellm_key_missing',
                'Store a LiteLLM API key for this service in Manage links, then retry. An unrouted model can still be tested directly when LM Studio is reachable from the Panel.',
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
                'litellm',
                $model,
                $alias,
                null,
                null,
                null,
                'litellm_key_invalid',
                'The stored LiteLLM key could not be read. Store it again in Manage links.',
            );
        }

        return $this->fromResponse(
            $this->transport->chatCompletion(
                $base,
                $apiKey,
                $this->payload($alias),
                self::TIMEOUT_MS,
            ),
            'litellm',
            $model,
            $alias,
        );
    }

    /**
     * @return array<string, mixed>
     */
    private function direct(ExtensionSettingsRegistry $settings, string $model): array
    {
        $config = $settings->get('nulaunchpad');
        $base = HttpUrl::origin($config->get('lmstudio_base_url', ''));
        $agentServiceId = $config->get('agent_lmstudio_service_id', '');

        if ($base === null) {
            $agentOnly = is_string($agentServiceId) && $agentServiceId !== '';

            return $this->result(
                'lmstudio',
                $model,
                null,
                null,
                null,
                null,
                'lmstudio_not_configured',
                $agentOnly
                    ? 'Direct smoke tests need lmstudio_base_url reachable from the Panel. Route this model through LiteLLM to test it while LM Studio is agent-only.'
                    : 'Set lmstudio_base_url or route this model through LiteLLM before running a smoke test.',
            );
        }

        return $this->fromResponse(
            $this->transport->chatCompletion(
                $base,
                null,
                $this->payload($model),
                self::TIMEOUT_MS,
            ),
            'lmstudio',
            $model,
            null,
        );
    }

    /**
     * @return array<string, mixed>
     */
    private function fromResponse(
        LiteLlmResponse $response,
        string $route,
        string $model,
        ?string $alias,
    ): array {
        $label = $route === 'litellm' ? 'LiteLLM' : 'LM Studio';
        $latency = $response->latencyMs > 0 ? $response->latencyMs : null;
        $httpStatus = $response->status > 0 ? $response->status : null;

        if ($response->error !== null || $response->status === 0) {
            $timeout = $response->error === 'timeout';

            return $this->result(
                $route,
                $model,
                $alias,
                null,
                $latency,
                $httpStatus,
                $timeout ? 'upstream_timeout' : 'unreachable',
                $timeout
                    ? $label.' did not answer before the '.(self::TIMEOUT_MS / 1000).'-second smoke-test timeout.'
                    : 'The '.$label.' server could not be reached.',
            );
        }

        if ($response->status < 200 || $response->status >= 300) {
            [$code, $message] = $this->statusFailure(
                $response->status,
                $label,
                $model,
                $alias,
            );
            $detail = $this->upstreamMessage($response);

            return $this->result(
                $route,
                $model,
                $alias,
                null,
                $latency,
                $httpStatus,
                $code,
                $detail === null ? $message : $message.' '.$detail,
            );
        }

        $decoded = json_decode($response->body, true);
        $choice = is_array($decoded) && is_array($decoded['choices'][0] ?? null)
            ? $decoded['choices'][0]
            : null;
        $message = is_array($choice['message'] ?? null) ? $choice['message'] : null;
        $content = $this->text($message['content'] ?? null, self::MAX_RESPONSE_TEXT);

        if ($content === null) {
            $detail = $this->upstreamMessage($response);

            return $this->result(
                $route,
                $model,
                $alias,
                null,
                $latency,
                $httpStatus,
                'empty_response',
                $detail === null
                    ? $label.' returned no assistant text. Increase the model\'s visible-token budget or check its chat template.'
                    : $label.' returned no assistant text: '.$detail,
            );
        }

        return $this->result(
            $route,
            $model,
            $alias,
            $content,
            $latency,
            $httpStatus,
            null,
            null,
        );
    }

    /**
     * @return array{0: string, 1: string}
     */
    private function statusFailure(int $status, string $label, string $model, ?string $alias): array
    {
        if ($status === 401 || $status === 403) {
            return [
                'authentication_failed',
                $label === 'LiteLLM'
                    ? 'LiteLLM rejected the stored API key.'
                    : 'LM Studio rejected the smoke-test request. Check its API token settings.',
            ];
        }

        if ($status === 404) {
            return $alias === null
                ? ['model_not_found', 'LM Studio could not find the loaded model '.$model.'. Load it again, then retry.']
                : ['model_not_found', 'LiteLLM could not route alias '.$alias.'. Check the model map and the stored key\'s access to it.'];
        }

        if ($status === 429) {
            return ['rate_limited', $label.' is rate limiting the smoke test. Try again shortly.'];
        }

        if ($status >= 500) {
            return ['upstream_error', $label.' or its upstream returned HTTP '.$status.'.'];
        }

        return ['request_rejected', $label.' rejected the smoke test with HTTP '.$status.'.'];
    }

    private function upstreamMessage(LiteLlmResponse $response): ?string
    {
        $decoded = json_decode($response->body, true);
        if (! is_array($decoded)) {
            return null;
        }

        $error = $decoded['error'] ?? $decoded['detail'] ?? null;
        $message = is_array($error)
            ? ($error['message'] ?? $error['error'] ?? null)
            : $error;

        return $this->text($message, self::MAX_ERROR_TEXT);
    }

    /**
     * @return array<string, mixed>
     */
    private function payload(string $target): array
    {
        return [
            'model' => $target,
            'messages' => [
                ['role' => 'user', 'content' => self::PROMPT],
            ],
            'max_tokens' => self::MAX_TOKENS,
            'temperature' => 0,
            'stream' => false,
        ];
    }

    /**
     * @return array{
     *     ok: bool,
     *     route: string,
     *     model: string,
     *     alias: string|null,
     *     prompt: string,
     *     response: string|null,
     *     latency_ms: int|null,
     *     http_status: int|null,
     *     error_code: string|null,
     *     error: string|null
     * }
     */
    private function result(
        string $route,
        string $model,
        ?string $alias,
        ?string $response,
        ?int $latency,
        ?int $httpStatus,
        ?string $errorCode,
        ?string $error,
    ): array {
        return [
            'ok' => $errorCode === null && $response !== null,
            'route' => $route,
            'model' => $model,
            'alias' => $alias,
            'prompt' => self::PROMPT,
            'response' => $response,
            'latency_ms' => $latency,
            'http_status' => $httpStatus,
            'error_code' => $errorCode,
            'error' => $error,
        ];
    }

    private function text(mixed $value, int $limit): ?string
    {
        if (! is_string($value)) {
            return null;
        }

        $value = trim((string) preg_replace('/[\x00-\x1F\x7F]/', ' ', $value));
        $value = (string) preg_replace('/\s+/', ' ', $value);

        return $value === '' ? null : mb_substr($value, 0, $limit);
    }
}
