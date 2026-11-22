<?php

namespace NuLaunchpad;

use NuLaunchpad\Console\Commands\BackupData;
use NuLaunchpad\Console\Commands\RestoreData;
use Pterodactyl\Extensions\ExtensionProvider;
use Pterodactyl\Services\Extensions\ExtensionSettingDefinition;
use Pterodactyl\Services\Extensions\ExtensionSettingsDefinition;

class NuLaunchpadProvider extends ExtensionProvider
{
    public function boot(): void
    {
        $this->registerApiRoutes();
        $this->registerCommands([BackupData::class, RestoreData::class]);
        $this->loadExtensionMigrations();

        $this->registerSettings(new ExtensionSettingsDefinition($this->settings(), [
            ExtensionSettingDefinition::make(
                'health_timeout_ms',
                'health_timeout_ms',
                3000,
                ['required', 'integer', 'min:500', 'max:10000']
            )
                ->label('Health probe timeout (ms)')
                ->help('Maximum time a server-side health request may take. Defaults to 3000 ms.')
                ->field('number'),

            ExtensionSettingDefinition::make(
                'health_cache_seconds',
                'health_cache_seconds',
                30,
                ['required', 'integer', 'min:5', 'max:300']
            )
                ->label('Health cache (seconds)')
                ->help('How long a probe result is reused before the next refresh checks the service.')
                ->field('number'),

            ExtensionSettingDefinition::make(
                'refresh_seconds',
                'refresh_seconds',
                30,
                ['required', 'integer', 'min:10', 'max:300']
            )
                ->label('Frontend refresh (seconds)')
                ->help('How often the Launchpad screen asks for fresh Pterodactyl resources and health state.')
                ->field('number')
                ->frontend()
                ->frontendType('number'),

            ExtensionSettingDefinition::make(
                'allow_private_targets',
                'allow_private_targets',
                false,
                ['required', 'boolean']
            )
                ->label('Allow private health targets')
                ->help('Required before a health probe may reach a private or LAN address. Individual services must also opt in.')
                ->field('toggle'),

            ExtensionSettingDefinition::make(
                'litellm_base_url',
                'litellm_base_url',
                'http://host.docker.internal:4000',
                ['nullable', 'string', 'url', 'regex:/^https?:\/\/[^\/?#]+$/i']
            )
                ->label('LiteLLM server URL')
                ->help('Server-side LiteLLM origin used by the read-only Details section. Do not include a path, credentials, query, or fragment. Defaults to the local nuframe Docker host gateway.')
                ->field('text'),

            ExtensionSettingDefinition::make(
                'litellm_admin_url',
                'litellm_admin_url',
                'http://127.0.0.1:4000/ui',
                ['nullable', 'string', 'url', 'regex:/^https?:\/\/[^?#]+$/i']
            )
                ->label('LiteLLM Admin UI URL')
                ->help('Root-admin-only link shown in Launchpad Details. Defaults to the local LiteLLM UI. The browser must be able to reach this URL.')
                ->field('text'),

            ExtensionSettingDefinition::make(
                'litellm_management_key',
                'litellm_management_key',
                '',
                ['nullable', 'string', 'max:4096', 'regex:/^[^\r\n]*$/']
            )
                ->label('LiteLLM management key')
                ->help('A LiteLLM Management key owned by a proxy_admin user. It can call the key-management and model-info routes NuLaunchpad needs. Encrypted at rest, never sent to the frontend, and never use the LiteLLM master key.')
                ->field('password'),

            ExtensionSettingDefinition::make(
                'lmstudio_base_url',
                'lmstudio_base_url',
                'http://host.docker.internal:1234',
                ['nullable', 'string', 'url', 'regex:/^https?:\/\/[^\/?#]+$/i']
            )
                ->label('LM Studio server URL')
                ->help('Server-side LM Studio origin for the direct read-only inventory. Only used when no agent service ID is set. Do not include a path, credentials, query, or fragment. Defaults to the local Docker host gateway.')
                ->field('text'),

            ExtensionSettingDefinition::make(
                'agent_lmstudio_service_id',
                'agent_lmstudio_service_id',
                '',
                ['nullable', 'string', 'regex:/^[a-z0-9][a-z0-9-]{0,63}$/']
            )
                ->label('LM Studio agent service ID')
                ->help('Host agent service ID with the models action. When set, Details reads the inventory and loads or unloads models through the signed agent, so LM Studio can stay bound to 127.0.0.1. Leave empty to read lmstudio_base_url directly.')
                ->field('text'),

            ExtensionSettingDefinition::make(
                'cloudflare_api_token',
                'cloudflare_api_token',
                '',
                ['nullable', 'string', 'max:4096', 'regex:/^[^\r\n]*$/']
            )
                ->label('Cloudflare API token')
                ->help('A scoped Cloudflare API token with Access: Apps and Policies Edit and Access: Service Tokens Edit for the ComfyUI Access application. Encrypted at rest and never sent to the frontend.')
                ->field('password'),

            ExtensionSettingDefinition::make(
                'cloudflare_account_id',
                'cloudflare_account_id',
                '',
                ['nullable', 'string', 'regex:/^[0-9a-fA-F]{32}$/']
            )
                ->label('Cloudflare account ID')
                ->help('The Cloudflare account that owns the ComfyUI Access application.')
                ->field('text'),

            ExtensionSettingDefinition::make(
                'cloudflare_access_app_id',
                'cloudflare_access_app_id',
                '',
                ['nullable', 'string', 'regex:/^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/']
            )
                ->label('Cloudflare Access application ID')
                ->help('The Access application ID for the ComfyUI hostname. NuLaunchpad adds a non-identity policy for each service token it creates.')
                ->field('text'),

            ExtensionSettingDefinition::make(
                'agent_enabled',
                'agent_enabled',
                false,
                ['required', 'boolean']
            )
                ->label('Enable host agent health')
                ->help('Enable signed discovery, health, and operation polling through the private macOS host agent.')
                ->field('toggle'),

            ExtensionSettingDefinition::make(
                'agent_control_enabled',
                'agent_control_enabled',
                false,
                ['required', 'boolean']
            )
                ->label('Enable host agent start/stop')
                ->help('Allow root administrators to start and stop allowlisted launchd services. Health and operation polling remain available when disabled.')
                ->field('toggle'),

            ExtensionSettingDefinition::make(
                'agent_base_url',
                'agent_base_url',
                '',
                ['nullable', 'url', 'regex:/^https:\/\//i']
            )
                ->label('Host agent HTTPS origin')
                ->help('Private HTTPS origin only, such as https://mac-mini.tailnet:9443. No path, query, or credentials.')
                ->field('text'),

            ExtensionSettingDefinition::make(
                'agent_key_id',
                'agent_key_id',
                '',
                ['nullable', 'string', 'regex:/^[a-z0-9][a-z0-9._-]{0,63}$/']
            )
                ->label('Host agent key ID')
                ->help('The active HMAC key ID configured on the host agent.')
                ->field('text'),

            ExtensionSettingDefinition::make(
                'agent_key_secret',
                'agent_key_secret',
                '',
                ['nullable', 'string']
            )
                ->label('Host agent key secret')
                ->help('Base64url secret without padding. It is a server-side setting and is never exposed to the frontend.')
                ->field('password'),

            ExtensionSettingDefinition::make(
                'agent_ca_certificate',
                'agent_ca_certificate',
                '',
                ['nullable', 'string']
            )
                ->label('Host agent CA bundle path')
                ->help('Optional absolute path to a readable CA bundle for the agent certificate. Empty uses the system trust store.')
                ->field('text'),

            ExtensionSettingDefinition::make(
                'agent_public_key_pin',
                'agent_public_key_pin',
                '',
                ['nullable', 'string', 'regex:/^[0-9a-f]{64}$/']
            )
                ->label('Host agent SPKI pin')
                ->help('Optional SHA-256 of the certificate SubjectPublicKeyInfo as exactly 64 lowercase hex characters. Empty disables pinning.')
                ->field('text'),

            ExtensionSettingDefinition::make(
                'agent_timeout_ms',
                'agent_timeout_ms',
                5000,
                ['required', 'integer', 'min:1000', 'max:10000']
            )
                ->label('Host agent timeout (ms)')
                ->help('Connect and total deadline for a signed agent request.')
                ->field('number'),

            ExtensionSettingDefinition::make(
                'agent_control_lease_ms',
                'agent_control_lease_ms',
                15000,
                ['required', 'integer', 'min:10000', 'max:30000']
            )
                ->label('Host agent control lease (ms)')
                ->help('How long one Panel worker may own a control dispatch before lazy recovery may reclaim it. Must be at least the request timeout plus 2000 ms.')
                ->field('number'),

            ExtensionSettingDefinition::make(
                'agent_max_response_bytes',
                'agent_max_response_bytes',
                65536,
                ['required', 'integer', 'min:1024', 'max:1048576']
            )
                ->label('Host agent response limit (bytes)')
                ->help('Maximum accepted JSON response from the host agent.')
                ->field('number'),

            ExtensionSettingDefinition::make(
                'agent_model_load_timeout_ms',
                'agent_model_load_timeout_ms',
                180000,
                ['required', 'integer', 'min:10000', 'max:600000']
            )
                ->label('Direct LM Studio load timeout (ms)')
                ->help('Maximum time a direct LM Studio load request waits when no host agent is configured. Agent-routed loads use the host agent\'s models.load_timeout_ms setting instead; the Models tab shows that effective value. Keep a direct value below the Panel web server\'s limits (nginx fastcgi_read_timeout, PHP-FPM request_terminate_timeout, and any proxy read timeout), or the request is cut and the UI reports a failure while LM Studio keeps loading; refresh the Models tab to see the real state.')
                ->field('number'),

            ExtensionSettingDefinition::make(
                'agent_model_memory_reserve_mb',
                'agent_model_memory_reserve_mb',
                2048,
                ['required', 'integer', 'min:0', 'max:1048576']
            )
                ->label('Model memory reserve (MiB)')
                ->help('Memory kept free for macOS and other applications when estimating whether an LM Studio model fits. The Models tab uses this reserve for the file-size badge and the LM Studio estimate load gate. An estimate above usable memory requires an explicit Load anyway override. Set 0 to check against all available memory.')
                ->field('number'),
        ]));
    }
}
