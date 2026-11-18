<?php

declare(strict_types=1);

namespace Illuminate\Support\Facades {
    final class Crypt
    {
        public static function decryptString(string $value): string
        {
            return $value;
        }
    }

    final class File
    {
        public static string $contents = '';

        public static function get(string $path): string
        {
            return self::$contents;
        }
    }

    final class DB
    {
        /** @var list<string> */
        public static array $deleted = [];

        /** @var list<array<string, mixed>> */
        public static array $inserted = [];

        public static function transaction(callable $callback): void
        {
            $callback();
        }

        public static function table(string $table): FakeQuery
        {
            return new FakeQuery($table);
        }
    }

    final class FakeQuery
    {
        public function __construct(private readonly string $table)
        {
        }

        public function where(string $column, mixed $value): self
        {
            return $this;
        }

        public function count(): int
        {
            return 1;
        }

        public function delete(): int
        {
            DB::$deleted[] = $this->table;

            return 1;
        }

        /** @param array<string, mixed> $row */
        public function insert(array $row): bool
        {
            DB::$inserted[] = $row;

            return true;
        }
    }
}

namespace NuLaunchpad\Models {
    final class LiteLlmAccessKey
    {
        public static bool $hasActive = true;

        public static function query(): object
        {
            return new class {
                public function whereNull(string $column): self
                {
                    return $this;
                }

                public function exists(): bool
                {
                    return LiteLlmAccessKey::$hasActive;
                }
            };
        }
    }

    final class AccessKey
    {
        public static bool $hasActive = false;

        public static function query(): object
        {
            return new class {
                public function whereNull(string $column): self
                {
                    return $this;
                }

                public function exists(): bool
                {
                    return AccessKey::$hasActive;
                }
            };
        }
    }
}

namespace {
    require __DIR__.'/../../src/Services/LiteLlm/LiteLlmKeyException.php';
    require __DIR__.'/../../src/Services/LiteLlm/LiteLlmManagedKeyGuard.php';
    require __DIR__.'/../../src/Services/Access/AccessKeyException.php';
    require __DIR__.'/../../src/Services/Access/AccessKeyGuard.php';
    require __DIR__.'/../../src/Services/DataBackup.php';

    use Illuminate\Support\Facades\DB;
    use Illuminate\Support\Facades\File;
    use NuLaunchpad\Models\AccessKey;
    use NuLaunchpad\Models\LiteLlmAccessKey;
    use NuLaunchpad\Services\Access\AccessKeyException;
    use NuLaunchpad\Services\DataBackup;
    use NuLaunchpad\Services\LiteLlm\LiteLlmKeyException;

    function assertSame(mixed $expected, mixed $actual): void
    {
        if ($expected !== $actual) {
            throw new RuntimeException(sprintf(
                'expected %s, got %s',
                var_export($expected, true),
                var_export($actual, true),
            ));
        }
    }

    $path = tempnam(sys_get_temp_dir(), 'nulaunchpad-backup-');
    if ($path === false) {
        throw new RuntimeException('Could not create a temporary backup path.');
    }

    File::$contents = json_encode([
        'format' => 1,
        'services' => [[
            'id' => 6,
            'kind' => 'agent',
            'agent_service_id' => 'litellm',
        ]],
        'settings' => [],
    ], JSON_THROW_ON_ERROR);

    try {
        LiteLlmAccessKey::$hasActive = true;
        DB::$deleted = [];
        DB::$inserted = [];

        $rejected = false;
        try {
            (new DataBackup())->restore($path, true);
        } catch (LiteLlmKeyException $exception) {
            $rejected = true;
            assertSame('active_litellm_keys', $exception->errorCode);
            assertSame(409, $exception->status);
            assertSame(
                'Revoke all managed LiteLLM access keys before restoring services.',
                $exception->getMessage(),
            );
        }

        assertSame(true, $rejected);
        assertSame([], DB::$deleted);
        assertSame([], DB::$inserted);

        LiteLlmAccessKey::$hasActive = false;
        AccessKey::$hasActive = true;
        DB::$deleted = [];
        DB::$inserted = [];

        $rejected = false;
        try {
            (new DataBackup())->restore($path, true);
        } catch (AccessKeyException $exception) {
            $rejected = true;
            assertSame('active_access_keys', $exception->errorCode);
            assertSame(409, $exception->status);
            assertSame(
                'Revoke all access keys before restoring services.',
                $exception->getMessage(),
            );
        }

        assertSame(true, $rejected);
        assertSame([], DB::$deleted);
        assertSame([], DB::$inserted);

        AccessKey::$hasActive = false;
        DB::$deleted = [];
        DB::$inserted = [];

        $result = (new DataBackup())->restore($path, true);

        assertSame(true, $result['restored']);
        assertSame(['ext_nulaunchpad_services', 'ext_nulaunchpad_access_keys', 'extension_settings'], DB::$deleted);
        assertSame(1, count(DB::$inserted));
        assertSame('litellm', DB::$inserted[0]['agent_service_id'] ?? null);

        echo "All data backup mapping guard tests passed.\n";
    } finally {
        @unlink($path);
    }
}
