<?php

namespace NuLaunchpad\Console\Commands;

use Illuminate\Console\Command;
use NuLaunchpad\Services\DataBackup;
use Throwable;

class BackupData extends Command
{
    protected $signature = 'nulaunchpad:backup
                            {--path= : Absolute or panel-relative path for the encrypted backup file.}';

    protected $description = 'Write an encrypted backup of NuLaunchpad services, access-key metadata, and settings.';

    public function handle(DataBackup $backup): int
    {
        try {
            $path = $this->option('path');
            $result = $backup->create($path === null ? null : $this->resolvePath($path));
        } catch (Throwable $exception) {
            $this->error($exception->getMessage());

            return self::FAILURE;
        }

        $this->info(sprintf(
            'Backed up %d service row(s), %d access-key row(s), and %d setting row(s) to %s.',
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
