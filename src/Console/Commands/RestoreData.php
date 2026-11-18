<?php

namespace NuLaunchpad\Console\Commands;

use Illuminate\Console\Command;
use NuLaunchpad\Services\Access\AccessKeyException;
use NuLaunchpad\Services\DataBackup;
use NuLaunchpad\Services\LiteLlm\LiteLlmKeyException;
use Throwable;

class RestoreData extends Command
{
    protected $signature = 'nulaunchpad:restore
                            {--path= : Encrypted backup file. Defaults to the newest stored backup.}
                            {--force : Replace existing NuLaunchpad services and settings.}';

    protected $description = 'Restore NuLaunchpad services, access-key metadata, and settings from an encrypted backup.';

    public function handle(DataBackup $backup): int
    {
        try {
            $path = $this->option('path');
            $path = $path === null || $path === ''
                ? $backup->latest()
                : $this->resolvePath($path);

            if ($path === null) {
                $this->error('No backup file was specified and no stored backup exists.');

                return self::FAILURE;
            }

            $result = $backup->restore($path, (bool) $this->option('force'));
        } catch (Throwable $exception) {
            $prefix = $exception instanceof LiteLlmKeyException || $exception instanceof AccessKeyException
                ? $exception->errorCode.': '
                : '';
            $this->error($prefix.$exception->getMessage());

            return self::FAILURE;
        }

        $this->info(sprintf(
            '%s %d service row(s), %d access-key row(s), and %d setting row(s) from %s.',
            $result['restored'] ? 'Restored' : 'Kept existing data; the backup contains',
            $result['services'],
            $result['access_keys'],
            $result['settings'],
            $result['path']
        ));

        return self::SUCCESS;
    }

    private function resolvePath(string $path): string
    {
        return str_starts_with($path, DIRECTORY_SEPARATOR) ? $path : base_path($path);
    }
}
