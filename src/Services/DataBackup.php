<?php

namespace NuLaunchpad\Services;

use Illuminate\Support\Facades\Crypt;
use Illuminate\Support\Facades\DB;
use Illuminate\Support\Facades\File;
use JsonException;
use RuntimeException;
use Throwable;

final class DataBackup
{
    private const FORMAT = 1;
    private const DIRECTORY = 'app/nulaunchpad/backups';

    /**
     * Write an encrypted snapshot of the extension's services and settings.
     *
     * @return array{path: string, services: int, settings: int}
     */
    public function create(?string $path = null): array
    {
        $services = DB::table('ext_nulaunchpad_services')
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
            'settings' => count($settings),
        ];
    }

    /**
     * Restore a snapshot. Existing data is left untouched unless $force is true.
     *
     * @return array{path: string, services: int, settings: int, restored: bool}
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
        $settings = $payload['settings'];
        $restored = false;

        DB::transaction(function () use ($services, $settings, $force, &$restored): void {
            $serviceCount = DB::table('ext_nulaunchpad_services')->count();
            $settingCount = DB::table('extension_settings')
                ->where('extension', 'nulaunchpad')
                ->count();

            if ($force || $serviceCount === 0) {
                if ($force) {
                    DB::table('ext_nulaunchpad_services')->delete();
                }

                foreach ($services as $service) {
                    if (is_array($service)) {
                        DB::table('ext_nulaunchpad_services')->insert($service);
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
