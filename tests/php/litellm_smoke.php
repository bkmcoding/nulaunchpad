<?php

declare(strict_types=1);

$key = getenv('LITELLM_API_KEY');

if (! is_string($key) || trim($key) === '') {
    echo "SKIP: LITELLM_API_KEY is not set.\n";
    exit(0);
}

$key = trim($key);

try {
    require '/app/vendor/autoload.php';
    $app = require '/app/bootstrap/app.php';
    $app->make(\Illuminate\Contracts\Console\Kernel::class)->bootstrap();

    $vault = $app->make(\NuLaunchpad\Services\ApiKeyVault::class);
    $service = new \NuLaunchpad\Models\LaunchpadService();
    $service->forceFill([
        'kind' => 'agent',
        'agent_service_id' => 'litellm',
        'api_key_ciphertext' => $vault->encrypt($key),
        'is_visible' => false,
        'allow_private' => true,
    ]);

    $result = $app->make(\NuLaunchpad\Services\LiteLlm\LiteLlmGatewayService::class)->inspect(
        $service,
        $app->make(\Pterodactyl\Services\Extensions\ExtensionSettingsRegistry::class),
        $vault,
        true,
    );
    unset($service, $vault);

    if (str_contains((string) json_encode($result), $key)) {
        fwrite(STDERR, "FAIL: LiteLLM details included the API key.\n");
        exit(1);
    }

    $state = $result['gateway']['state'] ?? 'unknown';
    $status = $result['gateway']['http_status'] ?? null;
    $message = (string) ($result['gateway']['message'] ?? 'no diagnostic');

    if ($state !== 'up' || $status !== 200) {
        fwrite(STDERR, sprintf(
            "FAIL: LiteLLM readiness=%s http=%s: %s\n",
            is_string($state) ? $state : 'unknown',
            $status === null ? 'none' : (string) $status,
            str_replace($key, '[redacted]', $message),
        ));
        exit(1);
    }

    $models = $result['models'] ?? [];
    if (! is_array($models) || $models === []) {
        fwrite(STDERR, "FAIL: LiteLLM returned no model aliases.\n");
        exit(1);
    }

    foreach ($models as $model) {
        if (! is_string($model) || trim($model) === '') {
            fwrite(STDERR, "FAIL: LiteLLM returned an invalid model alias.\n");
            exit(1);
        }
    }

    echo sprintf(
        "OK: LiteLLM readiness=up; %d model alias%s: %s\n",
        count($models),
        count($models) === 1 ? '' : 'es',
        implode(', ', $models),
    );
} catch (\Throwable $exception) {
    $message = str_replace($key, '[redacted]', $exception->getMessage());

    fwrite(STDERR, sprintf("FAIL: %s: %s\n", $exception::class, $message));
    exit(1);
}
