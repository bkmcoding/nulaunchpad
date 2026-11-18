<?php

declare(strict_types=1);

namespace Illuminate\Support\Facades {
    final class Crypt
    {
        public static function encryptString(string $value): string
        {
            return base64_encode($value);
        }

        public static function decryptString(string $value): string
        {
            $decoded = base64_decode($value, true);

            if ($decoded === false) {
                throw new RuntimeException('Could not decode the test backup.');
            }

            return $decoded;
        }
    }

    final class File
    {
        public static function ensureDirectoryExists(string $path, int $mode = 0755, bool $recursive = false): void
        {
        }

        public static function put(string $path, string $contents): bool
        {
            return file_put_contents($path, $contents) !== false;
        }

        public static function get(string $path): string
        {
            $contents = file_get_contents($path);

            if ($contents === false) {
                throw new RuntimeException('Could not read the test backup.');
            }

            return $contents;
        }
    }

    final class DB
    {
        /** @var array<string, list<array<string, mixed>>> */
        public static array $tables = [];

        /** @var list<string> */
        public static array $deleted = [];

        public static function transaction(callable $callback): mixed
        {
            return $callback();
        }

        public static function table(string $table): FakeQuery
        {
            return new FakeQuery($table);
        }
    }

    final class FakeRows
    {
        /** @param list<object> $rows */
        public function __construct(private readonly array $rows)
        {
        }

        public function map(callable $callback): self
        {
            return new self(array_map($callback, $this->rows));
        }

        /** @return list<object> */
        public function all(): array
        {
            return $this->rows;
        }
    }

    final class FakeQuery
    {
        /** @var list<array{column: string, value: mixed}> */
        private array $wheres = [];

        private ?string $orderBy = null;

        public function __construct(private readonly string $table)
        {
        }

        public function where(string $column, mixed $operatorOrValue, mixed $value = null): self
        {
            if (func_num_args() === 3) {
                if (strtolower((string) $operatorOrValue) !== '=') {
                    throw new RuntimeException('Unsupported test query operator.');
                }

                $operatorOrValue = $value;
            }

            $this->wheres[] = ['column' => $column, 'value' => $operatorOrValue];

            return $this;
        }

        public function orderBy(string $column): self
        {
            $this->orderBy = $column;

            return $this;
        }

        public function count(): int
        {
            return count($this->rows());
        }

        public function delete(): int
        {
            $remaining = [];
            $deleted = 0;

            foreach (DB::$tables[$this->table] ?? [] as $row) {
                if ($this->matches($row)) {
                    $deleted++;
                    continue;
                }

                $remaining[] = $row;
            }

            DB::$tables[$this->table] = $remaining;
            DB::$deleted[] = $this->table;

            return $deleted;
        }

        /** @param array<string, mixed> $row */
        public function insert(array $row): bool
        {
            DB::$tables[$this->table] ??= [];
            DB::$tables[$this->table][] = $row;

            return true;
        }

        public function get(): FakeRows
        {
            $rows = $this->rows();
            $orderBy = $this->orderBy;

            if ($orderBy !== null) {
                usort(
                    $rows,
                    static fn (array $left, array $right): int => ($left[$orderBy] ?? 0) <=> ($right[$orderBy] ?? 0),
                );
            }

            return new FakeRows(array_map(
                static fn (array $row): object => (object) $row,
                $rows,
            ));
        }

        /** @return list<array<string, mixed>> */
        private function rows(): array
        {
            return array_values(array_filter(
                DB::$tables[$this->table] ?? [],
                fn (array $row): bool => $this->matches($row),
            ));
        }

        /** @param array<string, mixed> $row */
        private function matches(array $row): bool
        {
            foreach ($this->wheres as $where) {
                if (($row[$where['column']] ?? null) !== $where['value']) {
                    return false;
                }
            }

            return true;
        }
    }
}

namespace NuLaunchpad\Models {
    final class LiteLlmAccessKey
    {
        public static function query(): object
        {
            return new class {
                public function where(string $column, mixed $value): self
                {
                    return $this;
                }

                public function whereNull(string $column): self
                {
                    return $this;
                }

                public function exists(): bool
                {
                    return false;
                }
            };
        }
    }

    final class AccessKey
    {
        public static function query(): object
        {
            return new class {
                public function where(string $column, mixed $value): self
                {
                    return $this;
                }

                public function whereNull(string $column): self
                {
                    return $this;
                }

                public function exists(): bool
                {
                    return false;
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

    use Illuminate\Support\Facades\Crypt;
    use Illuminate\Support\Facades\DB;
    use NuLaunchpad\Services\DataBackup;

    function now(): object
    {
        return new class {
            public function toIso8601String(): string
            {
                return '2026-11-18T00:00:00+00:00';
            }

            public function format(string $format): string
            {
                return '20261118-000000';
            }
        };
    }

    function assertSame(mixed $expected, mixed $actual, string $context = ''): void
    {
        if ($expected !== $actual) {
            throw new RuntimeException(sprintf(
                'expected %s, got %s%s',
                var_export($expected, true),
                var_export($actual, true),
                $context === '' ? '' : ' ('.$context.')',
            ));
        }
    }

    $service = [
        'id' => 8,
        'kind' => 'agent',
        'agent_service_id' => 'comfyui',
        'name' => 'ComfyUI',
        'created_at' => '2026-11-18 00:00:00',
        'updated_at' => '2026-11-18 00:00:00',
    ];

    $accessKey = [
        'id' => 3,
        'service_id' => 8,
        'provider' => 'cloudflare_access',
        'account_id' => str_repeat('a', 32),
        'app_id' => '11111111-1111-1111-1111-111111111111',
        'external_id' => '22222222-2222-2222-2222-222222222222',
        'policy_id' => '33333333-3333-3333-3333-333333333333',
        'client_id' => 'client.access',
        'label' => 'Living room',
        'expires_at' => '2027-02-16 00:00:00',
        'created_by' => 1,
        'revoked_at' => null,
        'last_synced_at' => '2026-11-18 00:00:00',
        'created_at' => '2026-11-18 00:00:00',
        'updated_at' => '2026-11-18 00:00:00',
    ];

    $setting = [
        'id' => 5,
        'extension' => 'nulaunchpad',
        'key' => 'cloudflare_account_id',
        'value' => str_repeat('a', 32),
    ];

    $path = tempnam(sys_get_temp_dir(), 'nulaunchpad-access-key-backup-');
    $legacyPath = tempnam(sys_get_temp_dir(), 'nulaunchpad-legacy-backup-');

    if ($path === false || $legacyPath === false) {
        throw new RuntimeException('Could not create temporary backup paths.');
    }

    try {
        DB::$tables = [
            'ext_nulaunchpad_services' => [$service],
            'ext_nulaunchpad_access_keys' => [$accessKey],
            'extension_settings' => [$setting],
        ];
        DB::$deleted = [];

        $backup = new DataBackup();
        $created = $backup->create($path);

        assertSame(1, $created['services'], 'backup service count');
        assertSame(1, $created['access_keys'], 'backup access-key count');
        assertSame(1, $created['settings'], 'backup setting count');

        DB::$tables = [
            'ext_nulaunchpad_services' => [],
            'ext_nulaunchpad_access_keys' => [],
            'extension_settings' => [],
        ];
        DB::$deleted = [];

        $restored = $backup->restore($path);

        assertSame(true, $restored['restored'], 'restore flag');
        assertSame(1, $restored['services'], 'restore service count');
        assertSame(1, $restored['access_keys'], 'restore access-key count');
        assertSame(1, $restored['settings'], 'restore setting count');
        assertSame([$service], DB::$tables['ext_nulaunchpad_services'], 'service row round trip');
        assertSame([$accessKey], DB::$tables['ext_nulaunchpad_access_keys'], 'access-key row round trip');
        assertSame([$setting], DB::$tables['extension_settings'], 'setting row round trip');
        assertSame(str_repeat('a', 32), DB::$tables['ext_nulaunchpad_access_keys'][0]['account_id'] ?? null);
        assertSame('11111111-1111-1111-1111-111111111111', DB::$tables['ext_nulaunchpad_access_keys'][0]['app_id'] ?? null);
        assertSame('22222222-2222-2222-2222-222222222222', DB::$tables['ext_nulaunchpad_access_keys'][0]['external_id'] ?? null);
        assertSame('33333333-3333-3333-3333-333333333333', DB::$tables['ext_nulaunchpad_access_keys'][0]['policy_id'] ?? null);
        assertSame('client.access', DB::$tables['ext_nulaunchpad_access_keys'][0]['client_id'] ?? null);

        $again = $backup->restore($path);
        assertSame(false, $again['restored'], 'second restore keeps existing data');
        assertSame(1, count(DB::$tables['ext_nulaunchpad_access_keys']), 'second restore does not duplicate keys');

        file_put_contents($legacyPath, Crypt::encryptString(json_encode([
            'format' => 1,
            'created_at' => '2026-11-18T00:00:00+00:00',
            'services' => [$service],
            'settings' => [$setting],
        ], JSON_THROW_ON_ERROR)));

        DB::$tables = [
            'ext_nulaunchpad_services' => [],
            'ext_nulaunchpad_access_keys' => [],
            'extension_settings' => [],
        ];

        $legacy = $backup->restore($legacyPath);

        assertSame(true, $legacy['restored'], 'legacy restore flag');
        assertSame(0, $legacy['access_keys'], 'legacy backup access-key count');
        assertSame([], DB::$tables['ext_nulaunchpad_access_keys'], 'legacy backup has no access keys');
        assertSame(1, count(DB::$tables['ext_nulaunchpad_services']), 'legacy backup restores services');

        echo "All data backup access-key tests passed.\n";
    } finally {
        @unlink($path);
        @unlink($legacyPath);
    }
}
