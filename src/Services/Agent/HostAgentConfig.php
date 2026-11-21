<?php

namespace NuLaunchpad\Services\Agent;

use Pterodactyl\Services\Extensions\ExtensionSettingsRegistry;

final class HostAgentConfig
{
    public function __construct(
        public readonly bool $enabled,
        public readonly string $baseUrl,
        public readonly string $keyId,
        public readonly string $keySecret,
        public readonly string $caFile,
        public readonly ?string $pin,
        public readonly int $timeoutMs,
        public readonly int $maxResponseBytes,
        public readonly bool $controlEnabled = false,
        public readonly int $controlLeaseMs = 15000,
        public readonly int $modelLoadTimeoutMs = 180000,
    ) {
    }

    public static function fromSettings(ExtensionSettingsRegistry $settings): self
    {
        $config = $settings->get('nulaunchpad');
        $enabled = (bool) $config->get('agent_enabled', false);

        $value = static fn (string $key, mixed $default = null): mixed => $config->get($key, $default);

        $instance = new self(
            $enabled,
            rtrim(trim((string) $value('agent_base_url', '')), '/'),
            trim((string) $value('agent_key_id', '')),
            trim((string) $value('agent_key_secret', '')),
            trim((string) $value('agent_ca_certificate', '')),
            trim((string) $value('agent_public_key_pin', '')) ?: null,
            (int) $value('agent_timeout_ms', 5000),
            (int) $value('agent_max_response_bytes', 65536),
            (bool) $value('agent_control_enabled', false),
            (int) $value('agent_control_lease_ms', 15000),
            (int) $value('agent_model_load_timeout_ms', 180000),
        );

        if ($enabled) {
            $instance->validate();
        }

        return $instance;
    }

    public function assertUsable(): void
    {
        if (! $this->enabled) {
            throw new AgentException('agent_disabled', 'The host agent is disabled.', 403);
        }

        $this->validate();
    }

    public function url(string $path): string
    {
        $this->assertUsable();

        return $this->baseUrl . '/' . ltrim($path, '/');
    }

    public function curlPin(): ?string
    {
        if ($this->pin === null) {
            return null;
        }

        return 'sha256//' . base64_encode((string) hex2bin($this->pin));
    }

    public function secretBytes(): string
    {
        $secret = $this->decodeBase64Url($this->keySecret);
        if ($secret === null) {
            throw new AgentException('agent_configuration_invalid', 'The host agent secret is malformed.', 422);
        }

        return $secret;
    }

    private function validate(): void
    {
        if ($this->baseUrl === '') {
            throw new AgentException('agent_configuration_invalid', 'Set the host agent HTTPS origin in the extension settings.', 422);
        }

        $parts = parse_url($this->baseUrl);
        if (! is_array($parts)
            || strtolower((string) ($parts['scheme'] ?? '')) !== 'https'
            || empty($parts['host'])
            || isset($parts['user'])
            || isset($parts['pass'])
            || isset($parts['query'])
            || isset($parts['fragment'])
            || (isset($parts['path']) && $parts['path'] !== '' && $parts['path'] !== '/')) {
            throw new AgentException('agent_configuration_invalid', 'The host agent URL must be an HTTPS origin without a path.', 422);
        }

        if ($this->keyId === '') {
            throw new AgentException('agent_configuration_invalid', 'Set the host agent key ID in the extension settings.', 422);
        }

        if (! preg_match('/^[a-z0-9][a-z0-9._-]{0,63}$/', $this->keyId)) {
            throw new AgentException('agent_configuration_invalid', 'The host agent key ID is invalid.', 422);
        }

        if ($this->keySecret === '') {
            throw new AgentException('agent_configuration_invalid', 'Set the host agent key secret in the extension settings.', 422);
        }

        if (! preg_match('/^[A-Za-z0-9_-]+$/', $this->keySecret)) {
            throw new AgentException('agent_configuration_invalid', 'The host agent secret is malformed.', 422);
        }

        $secret = $this->decodeBase64Url($this->keySecret);
        if ($secret === null || strlen($secret) < 32) {
            throw new AgentException('agent_configuration_invalid', 'The host agent secret must contain at least 256 bits.', 422);
        }

        if ($this->pin !== null && ! preg_match('/^[0-9a-f]{64}$/', $this->pin)) {
            throw new AgentException('agent_configuration_invalid', 'The host agent public-key pin must be exactly 64 lowercase hex characters.', 422);
        }

        if ($this->caFile !== '' && (! is_file($this->caFile) || ! is_readable($this->caFile))) {
            throw new AgentException('agent_configuration_invalid', 'The host agent CA bundle is not readable.', 422);
        }

        if ($this->timeoutMs < 1000 || $this->timeoutMs > 10000) {
            throw new AgentException('agent_configuration_invalid', 'The host agent timeout must be between 1000 and 10000 ms.', 422);
        }

        if ($this->maxResponseBytes < 1024 || $this->maxResponseBytes > 1048576) {
            throw new AgentException('agent_configuration_invalid', 'The host agent response limit must be between 1 KiB and 1 MiB.', 422);
        }

        if ($this->controlLeaseMs < 10000 || $this->controlLeaseMs > 30000) {
            throw new AgentException('agent_configuration_invalid', 'The host agent control lease must be between 10000 and 30000 ms.', 422);
        }

        if ($this->controlLeaseMs < $this->timeoutMs + 2000) {
            throw new AgentException('agent_configuration_invalid', 'The host agent control lease must be at least the request timeout plus 2 seconds.', 422);
        }

        if ($this->modelLoadTimeoutMs < 10000 || $this->modelLoadTimeoutMs > 600000) {
            throw new AgentException('agent_configuration_invalid', 'The host agent model load timeout must be between 10000 and 600000 ms.', 422);
        }
    }

    private function decodeBase64Url(string $value): ?string
    {
        $padding = strlen($value) % 4;
        if ($padding !== 0) {
            $value .= str_repeat('=', 4 - $padding);
        }

        $decoded = base64_decode(strtr($value, '-_', '+/'), true);

        return $decoded === false ? null : $decoded;
    }
}
