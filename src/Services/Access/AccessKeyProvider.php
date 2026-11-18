<?php

namespace NuLaunchpad\Services\Access;

use NuLaunchpad\Models\LaunchpadService;
use Pterodactyl\Services\Extensions\ExtensionSettingsRegistry;

interface AccessKeyProvider
{
    public function id(): string;

    /**
     * @return array{id: string, configured: bool, ready: bool, message: string|null}
     */
    public function status(ExtensionSettingsRegistry $settings): array;

    /**
     * @return array{
     *     external_id: string,
     *     policy_id: string|null,
     *     account_id: string,
     *     app_id: string,
     *     client_id: string,
     *     client_secret: string,
     *     expires_at: string|null
     * }
     */
    public function create(
        LaunchpadService $service,
        ExtensionSettingsRegistry $settings,
        string $label,
        ?string $duration,
    ): array;

    /**
     * @return array{revoked: bool, already_revoked: bool}
     */
    public function revoke(
        ExtensionSettingsRegistry $settings,
        string $externalId,
        ?string $policyId,
        string $accountId,
        string $appId,
    ): array;
}
