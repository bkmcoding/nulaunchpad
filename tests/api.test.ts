import { beforeEach, describe, expect, it, vi } from 'vitest';
import { http } from '@pterodactyl/sdk';
import {
    estimateAdminLmStudioModel,
    getServers,
    loadAdminLmStudioModel,
    smokeAdminLmStudioModel,
    swapAdminLmStudioModel,
    upsertAdminLiteLlmModelAlias,
} from '../src/client/api';
import type { ServerListResponse } from '../src/client/types';
import { makeServer } from './helpers';

type Pagination = NonNullable<ServerListResponse['meta']>['pagination'];

function listResponse(
    data: ServerListResponse['data'],
    pagination?: Pagination
): { data: ServerListResponse } {
    return {
        data: {
            data,
            ...(pagination ? { meta: { pagination } } : {}),
        },
    };
}

const get = vi.mocked(http.get);
const post = vi.mocked(http.post);

beforeEach(() => {
    get.mockReset();
    post.mockReset();
});

describe('getServers', () => {
    it('reads every page so a server beyond the first 100 is included', async () => {
        const firstPageServers = Array.from({ length: 100 }, (_, index) => {
            const suffix = String(index + 1).padStart(12, '0');
            return makeServer({
                uuid: `00000000-0000-4000-8000-${suffix}`,
                identifier: `srv${suffix}`,
                name: `Server ${index + 1}`,
            });
        });
        const beyondFirstPage = makeServer({
            uuid: '22222222-2222-4222-8222-222222222222',
            identifier: 'late0001',
            name: 'Server beyond page one',
        });

        get.mockResolvedValueOnce(listResponse(firstPageServers, {
            total: 101,
            count: 100,
            per_page: 100,
            current_page: 1,
            total_pages: 2,
        })).mockResolvedValueOnce(listResponse([beyondFirstPage], {
            total: 101,
            count: 1,
            per_page: 100,
            current_page: 2,
            total_pages: 2,
        }));

        const result = await getServers(true);

        expect(result).toHaveLength(101);
        expect(result[100]?.attributes.name).toBe('Server beyond page one');
        expect(get).toHaveBeenNthCalledWith(1, '/api/client', {
            params: { page: 1, per_page: 100, type: 'admin-all' },
        });
        expect(get).toHaveBeenNthCalledWith(2, '/api/client', {
            params: { page: 2, per_page: 100, type: 'admin-all' },
        });
    });

    it('keeps a single request when the response has only one page', async () => {
        const server = makeServer();

        get.mockResolvedValueOnce(listResponse([server], {
            total: 1,
            count: 1,
            per_page: 100,
            current_page: 1,
            total_pages: 1,
        }));

        const result = await getServers(false);

        expect(result).toEqual([server]);
        expect(get).toHaveBeenCalledTimes(1);
        expect(get).toHaveBeenCalledWith('/api/client', {
            params: { page: 1, per_page: 100 },
        });
    });

    it('deduplicates a server that shifts onto two pages between requests', async () => {
        const server = makeServer();

        get.mockResolvedValueOnce(listResponse([server], {
            total: 2,
            count: 1,
            per_page: 100,
            current_page: 1,
            total_pages: 2,
        })).mockResolvedValueOnce(listResponse([server], {
            total: 2,
            count: 1,
            per_page: 100,
            current_page: 2,
            total_pages: 2,
        }));

        const result = await getServers(true);

        expect(result).toHaveLength(1);
        expect(result[0]).toBe(server);
    });
});

describe('smokeAdminLmStudioModel', () => {
    it('sends the model and selected alias', async () => {
        post.mockResolvedValueOnce({
            data: {
                ok: true,
                route: 'litellm',
                model: 'local-llm',
                alias: 'local-chat',
                prompt: 'Reply with exactly: pong',
                response: 'pong',
                latency_ms: 120,
                http_status: 200,
                error_code: null,
                error: null,
            },
        });

        const result = await smokeAdminLmStudioModel(7, 'local-llm', 'local-chat');

        expect(post).toHaveBeenCalledWith(
            '/api/admin/extensions/nulaunchpad/services/7/lmstudio-models/smoke',
            { model: 'local-llm', alias: 'local-chat' }
        );
        expect(result.response).toBe('pong');
    });

    it('omits the alias for a direct LM Studio smoke test', async () => {
        post.mockResolvedValueOnce({
            data: {
                ok: false,
                route: 'lmstudio',
                model: 'local-llm',
                alias: null,
                prompt: 'Reply with exactly: pong',
                response: null,
                latency_ms: null,
                http_status: null,
                error_code: 'unreachable',
                error: 'The LM Studio server could not be reached.',
            },
        });

        await smokeAdminLmStudioModel(7, 'local-llm');

        expect(post).toHaveBeenCalledWith(
            '/api/admin/extensions/nulaunchpad/services/7/lmstudio-models/smoke',
            { model: 'local-llm' }
        );
    });
});

describe('upsertAdminLiteLlmModelAlias', () => {
    it('posts the prefilled alias and inventory model', async () => {
        post.mockResolvedValueOnce({
            data: {
                alias: 'qwen-local',
                upstream: 'openai/qwen/qwen3.8-27b',
                action: 'created',
            },
        });

        const result = await upsertAdminLiteLlmModelAlias(
            7,
            'qwen-local',
            'qwen/qwen3.8-27b'
        );

        expect(post).toHaveBeenCalledWith(
            '/api/admin/extensions/nulaunchpad/services/7/model-map',
            { alias: 'qwen-local', model: 'qwen/qwen3.8-27b' }
        );
        expect(result.action).toBe('created');
    });
});

describe('estimateAdminLmStudioModel', () => {
    it('sends the drafted context to the estimate endpoint', async () => {
        post.mockResolvedValueOnce({ data: { estimate: null, message: 'No estimate.' } });

        const result = await estimateAdminLmStudioModel(7, 'local-llm', 32768);

        expect(post).toHaveBeenCalledWith(
            '/api/admin/extensions/nulaunchpad/services/7/lmstudio-models/estimate',
            { model: 'local-llm', context_length: 32768 }
        );
        expect(result.message).toBe('No estimate.');
    });

    it('omits the context when none is drafted', async () => {
        post.mockResolvedValueOnce({ data: { estimate: null, message: 'No estimate.' } });

        await estimateAdminLmStudioModel(7, 'local-llm');

        expect(post).toHaveBeenCalledWith(
            '/api/admin/extensions/nulaunchpad/services/7/lmstudio-models/estimate',
            { model: 'local-llm' }
        );
    });
});

describe('loadAdminLmStudioModel', () => {
    it('sends override: true in the load request body', async () => {
        post.mockResolvedValueOnce({ data: { operation: null, result: null } });

        await loadAdminLmStudioModel(7, 'local-llm', true);

        expect(post).toHaveBeenCalledWith(
            '/api/admin/extensions/nulaunchpad/services/7/lmstudio-models/load',
            { model: 'local-llm', override: true }
        );
    });

    it('sends the optional load settings when provided', async () => {
        post.mockResolvedValueOnce({ data: { operation: null, result: null } });

        await loadAdminLmStudioModel(7, 'local-llm', false, {
            contextLength: 4096,
            flashAttention: true,
            evalBatchSize: 512,
            numExperts: 8,
            offloadKvCacheToGpu: false,
        });

        expect(post).toHaveBeenCalledWith(
            '/api/admin/extensions/nulaunchpad/services/7/lmstudio-models/load',
            {
                model: 'local-llm',
                override: false,
                context_length: 4096,
                flash_attention: true,
                eval_batch_size: 512,
                num_experts: 8,
                offload_kv_cache_to_gpu: false,
            }
        );
    });

    it('sends an explicit flash-attention off instead of treating it as unset', async () => {
        post.mockResolvedValueOnce({ data: { operation: null, result: null } });

        await loadAdminLmStudioModel(7, 'local-llm', false, {
            flashAttention: false,
        });

        expect(post).toHaveBeenCalledWith(
            '/api/admin/extensions/nulaunchpad/services/7/lmstudio-models/load',
            {
                model: 'local-llm',
                override: false,
                flash_attention: false,
            }
        );
    });
});

describe('swapAdminLmStudioModel', () => {
    it('sends the target, current instance, and load settings to the swap endpoint', async () => {
        post.mockResolvedValueOnce({ data: { operation: null, result: null } });

        await swapAdminLmStudioModel(7, 'local-tts', 'local-llm', {
            contextLength: 8192,
            flashAttention: true,
            evalBatchSize: 512,
            numExperts: 8,
            offloadKvCacheToGpu: false,
        });

        expect(post).toHaveBeenCalledWith(
            '/api/admin/extensions/nulaunchpad/services/7/lmstudio-models/swap',
            {
                model: 'local-tts',
                instance_id: 'local-llm',
                context_length: 8192,
                flash_attention: true,
                eval_batch_size: 512,
                num_experts: 8,
                offload_kv_cache_to_gpu: false,
            }
        );
    });
});
