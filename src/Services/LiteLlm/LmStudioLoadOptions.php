<?php

namespace NuLaunchpad\Services\LiteLlm;

/**
 * Optional LM Studio load settings. A null value means "use LM Studio's
 * default", and is omitted from the request body.
 */
final class LmStudioLoadOptions
{
    public function __construct(
        public readonly ?int $contextLength = null,
        public readonly ?bool $flashAttention = null,
        public readonly ?int $evalBatchSize = null,
        public readonly ?int $numExperts = null,
        public readonly ?bool $offloadKvCacheToGpu = null,
    ) {
    }

    public function withContextLength(?int $contextLength): self
    {
        return new self(
            $contextLength,
            $this->flashAttention,
            $this->evalBatchSize,
            $this->numExperts,
            $this->offloadKvCacheToGpu,
        );
    }

    /**
     * @return array<string, int|bool>
     */
    public function payload(): array
    {
        $payload = [];
        if ($this->contextLength !== null) {
            $payload['context_length'] = $this->contextLength;
        }
        if ($this->flashAttention !== null) {
            $payload['flash_attention'] = $this->flashAttention;
        }
        if ($this->evalBatchSize !== null) {
            $payload['eval_batch_size'] = $this->evalBatchSize;
        }
        if ($this->numExperts !== null) {
            $payload['num_experts'] = $this->numExperts;
        }
        if ($this->offloadKvCacheToGpu !== null) {
            $payload['offload_kv_cache_to_gpu'] = $this->offloadKvCacheToGpu;
        }

        return $payload;
    }
}
