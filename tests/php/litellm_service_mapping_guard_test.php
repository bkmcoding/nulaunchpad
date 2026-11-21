<?php

declare(strict_types=1);

namespace Illuminate\Http {
    final class Request
    {
        /** @param array<string, mixed> $data */
        public function __construct(private readonly array $data)
        {
        }

        /** @return array<string, mixed> */
        public function validate(array $rules): array
        {
            return $this->data;
        }
    }

    final class JsonResponse
    {
        /** @param array<string, mixed>|null $data */
        public function __construct(
            private readonly ?array $data,
            private readonly int $status = 200,
            private readonly array $headers = [],
        ) {
        }

        /** @return array<string, mixed>|null */
        public function getData(bool $assoc = false): ?array
        {
            return $this->data;
        }

        public function getStatusCode(): int
        {
            return $this->status;
        }

        /** @return array<string, string> */
        public function getHeaders(): array
        {
            return $this->headers;
        }
    }
}

namespace Illuminate\Validation {
    final class Rule
    {
        public static function unique(string $table, string $column): self
        {
            return new self();
        }

        public function ignore(mixed $id): self
        {
            return $this;
        }
    }
}

namespace NuLaunchpad\Services {
    final class ApiKeyVault
    {
        public function encrypt(string $value): string
        {
            return 'test-cipher';
        }

        public function mask(?string $value): ?string
        {
            return $value === null ? null : '***';
        }
    }
}

namespace NuLaunchpad\Models {
    final class LaunchpadService
    {
        public int $id = 6;
        public string $label = 'LiteLLM';
        public string $kind = 'agent';
        public ?string $url = null;
        public ?string $api_base_url = 'https://llm.example.test';
        public ?string $api_auth_mode = 'none';
        public ?string $server_uuid = null;
        public ?string $agent_service_id = 'litellm';
        public ?string $icon = null;
        public ?string $group_label = null;
        public int $sort_order = 2;
        public bool $is_visible = true;
        public ?string $health_url = null;
        public ?int $health_expected_status = null;
        public bool $allow_private = false;
        public ?string $api_key_ciphertext = 'ciphertext';
        public bool $updated = false;

        /** @param array<string, mixed> $data */
        public function update(array $data): bool
        {
            $this->updated = true;

            foreach ($data as $key => $value) {
                if (property_exists($this, $key)) {
                    $this->{$key} = $value;
                }
            }

            return true;
        }

        public function refresh(): self
        {
            return $this;
        }

        public function delete(): void
        {
        }
    }

    final class LiteLlmAccessKey
    {
        public static bool $hasActive = true;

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
                    return LiteLlmAccessKey::$hasActive;
                }

                public function count(): int
                {
                    return LiteLlmAccessKey::$hasActive ? 1 : 0;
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
                    return AccessKey::$hasActive;
                }

                public function count(): int
                {
                    return AccessKey::$hasActive ? 1 : 0;
                }
            };
        }
    }
}

namespace {
    require __DIR__.'/../../src/Services/LiteLlm/LiteLlmManagedKeyGuard.php';
    require __DIR__.'/../../src/Services/Access/AccessKeyGuard.php';
    require __DIR__.'/../../src/Http/Controllers/Admin/LaunchpadServiceController.php';

    use Illuminate\Http\Request;
    use NuLaunchpad\Http\Controllers\Admin\LaunchpadServiceController;
    use NuLaunchpad\Models\AccessKey;
    use NuLaunchpad\Models\LaunchpadService;
    use NuLaunchpad\Models\LiteLlmAccessKey;
    use NuLaunchpad\Services\ApiKeyVault;

    function test(string $name, callable $callback): void
    {
        try {
            $callback();
            echo "ok - {$name}\n";
        } catch (Throwable $exception) {
            fwrite(STDERR, "not ok - {$name}\n{$exception->getMessage()}\n");
            exit(1);
        }
    }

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

    test('changing kind is refused while active managed keys exist', function (): void {
        LiteLlmAccessKey::$hasActive = true;
        $service = new LaunchpadService();
        $controller = new LaunchpadServiceController(new ApiKeyVault());

        $response = $controller->update(new Request([
            'label' => 'LiteLLM',
            'kind' => 'link',
            'url' => 'https://llm.example.test',
        ]), $service);

        assertSame(409, $response->getStatusCode());
        assertSame('active_litellm_keys', $response->getData(true)['error']['code'] ?? null);
        assertSame('no-store, private', $response->getHeaders()['Cache-Control'] ?? null);
        assertSame(false, $service->updated);
        assertSame('agent', $service->kind);
    });

    test('changing the agent mapping is refused while active managed keys exist', function (): void {
        LiteLlmAccessKey::$hasActive = true;
        $service = new LaunchpadService();
        $controller = new LaunchpadServiceController(new ApiKeyVault());

        $response = $controller->update(new Request([
            'label' => 'LiteLLM',
            'kind' => 'agent',
            'agent_service_id' => 'other-agent',
        ]), $service);

        assertSame(409, $response->getStatusCode());
        assertSame('active_litellm_keys', $response->getData(true)['error']['code'] ?? null);
        assertSame(false, $service->updated);
    });

    test('non-mapping edits remain allowed with active managed keys', function (): void {
        LiteLlmAccessKey::$hasActive = true;
        $service = new LaunchpadService();
        $controller = new LaunchpadServiceController(new ApiKeyVault());

        $response = $controller->update(new Request([
            'label' => 'Renamed LiteLLM',
            'kind' => 'agent',
            'agent_service_id' => 'litellm',
        ]), $service);

        assertSame(200, $response->getStatusCode());
        assertSame(true, $service->updated);
        assertSame('Renamed LiteLLM', $service->label);
        $data = $response->getData(true);
        assertSame(1, $data['service']['blocking_keys']['litellm'] ?? null);
        assertSame(0, $data['service']['blocking_keys']['access'] ?? null);
    });

    test('changing the mapping is refused while active non-LiteLLM access keys exist', function (): void {
        LiteLlmAccessKey::$hasActive = false;
        AccessKey::$hasActive = true;
        $service = new LaunchpadService();
        $controller = new LaunchpadServiceController(new ApiKeyVault());

        $response = $controller->update(new Request([
            'label' => 'ComfyUI',
            'kind' => 'link',
            'url' => 'https://comfy.example.test',
        ]), $service);

        assertSame(409, $response->getStatusCode());
        assertSame('active_access_keys', $response->getData(true)['error']['code'] ?? null);
        assertSame(false, $service->updated);
    });

    test('mapping changes are allowed after the last active key is revoked', function (): void {
        LiteLlmAccessKey::$hasActive = false;
        AccessKey::$hasActive = false;
        $service = new LaunchpadService();
        $controller = new LaunchpadServiceController(new ApiKeyVault());

        $response = $controller->update(new Request([
            'label' => 'LiteLLM',
            'kind' => 'link',
            'url' => 'https://llm.example.test',
        ]), $service);

        assertSame(200, $response->getStatusCode());
        assertSame(true, $service->updated);
        assertSame('link', $service->kind);
    });

    echo "All LiteLLM service mapping guard tests passed.\n";
}
