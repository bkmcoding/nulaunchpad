<?php

namespace NuLaunchpad\Services;

use Illuminate\Support\Facades\Crypt;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\File;
use JsonException;
use NuLaunchpad\Services\Access\AccessKeyException;
use NuLaunchpad\Services\Access\AccessKeyGuard;
use NuLaunchpad\Services\LiteLlm\LiteLlmKeyException;
use NuLaunchpad\Services\LiteLlm\LiteLlmManagedKeyGuard;
use RuntimeException;
use Throwable;

final class DataBackup
{
    private const FORMAT = 1;
    private const DIRECTORY = 'app/nulaunchpad/backups';

    public function __construct(
        private readonly LiteLlmManagedKeyGuard $managedKeys = new LiteLlmManagedKeyGuard(),
        private readonly AccessKeyGuard $accessKeys = new AccessKeyGuard(),
    ) {
    }

    /**
     * Write an encrypted snapshot of the extension's services, access-key metadata, and settings.
     *
     * @return array{path: string, services: int, access_keys: int, settings: int}
     */
    public function create(?string $path = null): array
    {
        $services = DB::table('ext_nulaunchpad_services')
            ->orderBy('id')
            ->get()
            ->map(static fn (object $row): array => (array) $row)
            ->all();

        $accessKeys = DB::table('ext_nulaunchpad_access_keys')
            ->orderBy('id')
            ->get()
            ->map(static fn (object $row): array => (array) $row)
            ->all();

        $settings = DB::table('extension_settings')
            ->where('extension', 'nulaunchpad')
            ->orderBy('id')
            ->get()
            ->map(static fn (object $row): array => (array) $row)
            ->all();

        $payload = [
            'format' => self::FORMAT,
            'created_at' => now()->toIso8601String(),
            'services' => $services,
            'access_keys' => $accessKeys,
            'settings' => $settings,
        ];

        $path ??= storage_path(self::DIRECTORY.'/nulaunchpad-'.now()->format('Ymd-His').'.enc');
        $this->assertPath($path);

        try {
            $encrypted = Crypt::encryptString(json_encode($payload, JSON_THROW_ON_ERROR));
        } catch (JsonException $exception) {
            throw new RuntimeException('The NuLaunchpad backup could not be encoded.', 0, $exception);
        }

        File::ensureDirectoryExists(dirname($path), 0700, true);
        File::put($path, $encrypted);
        @chmod($path, 0600);

        return [
            'path' => $path,
            'services' => count($services),
            'access_keys' => count($accessKeys),
            'settings' => count($settings),
        ];
    }

    /**
     * Restore a snapshot. Existing data is left untouched unless $force is true.
     *
     * @return array{path: string, services: int, access_keys: int, settings: int, restored: bool}
     */
    public function restore(string $path, bool $force = false): array
    {
        $this->assertPath($path);

        if (! is_file($path)) {
            throw new RuntimeException("The backup file does not exist: {$path}");
        }

        try {
            $payload = json_decode(
                Crypt::decryptString(File::get($path)),
                true,
                flags: JSON_THROW_ON_ERROR
            );
        } catch (Throwable $exception) {
            throw new RuntimeException('The backup file could not be decrypted or decoded.', 0, $exception);
        }

        if (! is_array($payload)
            || ($payload['format'] ?? null) !== self::FORMAT
            || ! is_array($payload['services'] ?? null)
            || ! is_array($payload['settings'] ?? null)) {
            throw new RuntimeException('The backup file is not a supported NuLaunchpad backup.');
        }

        $services = $payload['services'];
        $accessKeys = $payload['access_keys'] ?? [];
        $settings = $payload['settings'];

        if (! is_array($accessKeys)) {
            throw new RuntimeException('The backup file is not a supported NuLaunchpad backup.');
        }

        $restored = false;

        DB::transaction(function () use ($services, $accessKeys, $settings, $force, &$restored): void {
            $serviceCount = DB::table('ext_nulaunchpad_services')->count();
            $settingCount = DB::table('extension_settings')
                ->where('extension', 'nulaunchpad')
                ->count();

            if (($force || $serviceCount === 0) && $this->managedKeys->hasAnyActive()) {
                throw new LiteLlmKeyException(
                    'active_litellm_keys',
                    'Revoke all managed LiteLLM access keys before restoring services.',
                    409,
                );
            }

            if (($force || $serviceCount === 0) && $this->accessKeys->hasAnyActive()) {
                throw new AccessKeyException(
                    'active_access_keys',
                    'Revoke all access keys before restoring services.',
                    409,
                );
            }

            if ($force || $serviceCount === 0) {
                if ($force) {
                    DB::table('ext_nulaunchpad_services')->delete();
                }

                DB::table('ext_nulaunchpad_access_keys')->delete();

                foreach ($services as $service) {
                    if (is_array($service)) {
                        DB::table('ext_nulaunchpad_services')->insert($service);
                    }
                }

                foreach ($accessKeys as $accessKey) {
                    if (is_array($accessKey)) {
                        DB::table('ext_nulaunchpad_access_keys')->insert($accessKey);
                    }
                }

                $restored = true;
            }

            if ($force || $settingCount === 0) {
                if ($force) {
                    DB::table('extension_settings')
                        ->where('extension', 'nulaunchpad')
                        ->delete();
                }

                foreach ($settings as $setting) {
                    if (is_array($setting)) {
                        DB::table('extension_settings')->insert($setting);
                    }
                }

                $restored = true;
            }
        });

        return [
            'path' => $path,
            'services' => count($services),
            'access_keys' => count($accessKeys),
            'settings' => count($settings),
            'restored' => $restored,
        ];
    }

    public function latest(): ?string
    {
        $directory = storage_path(self::DIRECTORY);
        if (! is_dir($directory)) {
            return null;
        }

        $files = File::files($directory);
        if ($files === []) {
            return null;
        }

        usort($files, static fn ($left, $right): int => $right->getMTime() <=> $left->getMTime());

        return $files[0]->getPathname();
    }

    private function assertPath(string $path): void
    {
        if (trim($path) === '') {
            throw new RuntimeException('A backup path is required.');
        }
    }
}
