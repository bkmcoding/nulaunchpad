import { describe, expect, it } from 'vitest';
import {
    agentStateLabel,
    agentStateTone,
    agentActionDisabledReason,
    agentOperationActive,
    agentOperationBadgeLabel,
    agentOperationLabel,
    canPower,
    comfyUiEndpoints,
    completeHealthResults,
    emptyServiceInput,
    fallbackPermissions,
    formatBytes,
    formatRelativeAge,
    formatUptime,
    groupServices,
    healthLabel,
    healthSummary,
    healthTone,
    isApplicationBaseUrl,
    litellmEndpoints,
    lmStudioRoutingCoverage,
    mergeVisibleServices,
    normalizeApiBaseUrl,
    permissionsFor,
    safeDisplayUrl,
    serverState,
    toAdminPayload,
    usesCloudflareAccessBasicAuth,
    validateServiceInput,
} from '../src/client/logic';
import type { HealthResult, LaunchpadService, LmStudioModel } from '../src/client/types';
import { makeServer } from './helpers';

const link = (id: number, overrides: Partial<LaunchpadService> = {}): LaunchpadService => ({
    id,
    label: `Link ${id}`,
    kind: 'link',
    url: `http://service-${id}.test`,
    server_uuid: null,
    icon: null,
    group_label: 'Media',
    sort_order: id,
    health_enabled: true,
    allow_private: false,
    ...overrides,
});

const curatedServer = (id: number, uuid: string, overrides: Partial<LaunchpadService> = {}): LaunchpadService => ({
    ...link(id),
    label: `Server ${id}`,
    kind: 'pterodactyl',
    url: null,
    server_uuid: uuid,
    group_label: 'Game servers',
    ...overrides,
});

const inventoryModel = (id: string, state = 'not-loaded', type = 'llm'): LmStudioModel => ({
    id,
    type,
    state,
    quantization: null,
});

describe('LM Studio routing coverage', () => {
    it('matches provider-prefixed upstreams and reports all three states', () => {
        const coverage = lmStudioRoutingCoverage(
            [
                inventoryModel('qwen/qwen3.8-27b', 'loaded'),
                inventoryModel('google/gemma-4-e4b'),
                inventoryModel('text-embedding-nomic-embed-text-v1.5', 'loaded', 'embeddings'),
            ],
            [
                { alias: 'local-llm', upstream: 'openai/qwen/qwen3.8-27b' },
                { alias: 'local-llm-backup', upstream: 'openai/qwen/qwen3.8-27b' },
                { alias: 'local-tts', upstream: 'openai/tts-1' },
                { alias: 'wildcard', upstream: null },
            ],
        );

        expect(coverage.routed).toEqual([{
            model: inventoryModel('qwen/qwen3.8-27b', 'loaded'),
            aliases: ['local-llm', 'local-llm-backup'],
        }]);
        expect(coverage.unrouted.map((model) => model.id)).toEqual(['google/gemma-4-e4b']);
        expect(coverage.unroutedEmbeddings.map((model) => model.id)).toEqual([
            'text-embedding-nomic-embed-text-v1.5',
        ]);
        expect(coverage.missing).toEqual([
            { upstream: 'openai/tts-1', aliases: ['local-tts'] },
        ]);
        expect(coverage.unmappedRoutes).toBe(1);
    });

    it('matches direct upstreams and keeps duplicate aliases unique', () => {
        const coverage = lmStudioRoutingCoverage(
            [inventoryModel('google/gemma-4-e4b')],
            [
                { alias: 'gemma', upstream: 'google/gemma-4-e4b' },
                { alias: 'gemma', upstream: 'lm_studio/google/gemma-4-e4b' },
            ],
        );

        expect(coverage.routed[0]?.aliases).toEqual(['gemma']);
        expect(coverage.missing).toEqual([]);
        expect(coverage.unmappedRoutes).toBe(0);
    });

    it('does not match routes for other local runtimes', () => {
        const coverage = lmStudioRoutingCoverage(
            [inventoryModel('nomic-embed')],
            [{ alias: 'ollama-copy', upstream: 'ollama/nomic-embed' }],
        );

        expect(coverage.routed).toEqual([]);
        expect(coverage.missing).toEqual([
            { upstream: 'ollama/nomic-embed', aliases: ['ollama-copy'] },
        ]);
    });

    it('keeps routed embeddings visible without flagging unrouted embeddings as gaps', () => {
        const coverage = lmStudioRoutingCoverage(
            [
                inventoryModel('nomic-embed', 'loaded', 'embeddings'),
                inventoryModel('text-embedding-other', 'loaded', 'embeddings'),
            ],
            [{ alias: 'nomic-embed', upstream: 'openai/nomic-embed' }],
        );

        expect(coverage.routed.map((entry) => entry.model.id)).toEqual(['nomic-embed']);
        expect(coverage.unrouted).toEqual([]);
        expect(coverage.unroutedEmbeddings.map((model) => model.id)).toEqual(['text-embedding-other']);
    });
});

describe('health and server state', () => {
    it('classifies resource states and server lifecycle flags', () => {
        expect(serverState(makeServer(), {
            attributes: { current_state: 'running' },
        } as never)).toBe('running');

        expect(serverState(makeServer({ is_suspended: true }), {
            attributes: { current_state: 'running' },
        } as never)).toBe('suspended');

        expect(serverState(makeServer({ is_installing: true }))).toBe('installing');
        expect(serverState(makeServer({ is_transferring: true }))).toBe('transferring');
        expect(serverState(makeServer({ status: 'restoring_backup' }))).toBe('restoring');
        expect(serverState(makeServer())).toBe('unknown');
    });

    it('drops health results for services that are not monitored', () => {
        const health: Record<string, HealthResult> = {
            '6': { state: 'unknown', http_status: null, latency_ms: null, checked_at: 'now', message: 'Not monitored' },
            '8': { state: 'up', http_status: 200, latency_ms: 4, checked_at: 'now', message: null },
        };

        const completed = completeHealthResults(health, [8], {
            loading: false,
            error: false,
            checkedAt: 'now',
        });

        expect(Object.keys(completed)).toEqual(['8']);
    });

    it('summarizes health results without losing unknown states', () => {
        const results: HealthResult[] = [
            { state: 'up', http_status: 200, latency_ms: 12, checked_at: 'now', message: null },
            { state: 'up', http_status: 200, latency_ms: 15, checked_at: 'now', message: null },
            { state: 'degraded', http_status: 302, latency_ms: 20, checked_at: 'now', message: null },
            { state: 'down', http_status: null, latency_ms: 3000, checked_at: 'now', message: null },
            { state: 'unknown', http_status: null, latency_ms: null, checked_at: 'now', message: 'blocked' },
        ];

        expect(healthSummary(results)).toEqual({ up: 2, degraded: 1, down: 1, unknown: 1 });
    });

    it('marks missing health results unknown only after loading finishes', () => {
        const up: HealthResult = {
            state: 'up',
            http_status: 200,
            latency_ms: 12,
            checked_at: 'now',
            message: null,
        };

        const loading = completeHealthResults({ '1': up }, [1, 2], {
            loading: true,
            error: false,
            checkedAt: 'now',
        });
        expect(loading).toEqual({ '1': up });

        const partial = completeHealthResults({ '1': up }, [1, 2], {
            loading: false,
            error: false,
            checkedAt: 'now',
        });
        expect(partial['2']).toMatchObject({
            state: 'unknown',
            message: 'This service was not checked.',
        });
        expect(healthSummary(Object.values(partial))).toEqual({
            up: 1,
            degraded: 0,
            down: 0,
            unknown: 1,
        });

        const failed = completeHealthResults({}, [1], {
            loading: false,
            error: true,
            checkedAt: 'now',
        });
        expect(failed['1']).toMatchObject({
            state: 'unknown',
            message: 'Health checks could not be refreshed.',
        });
    });
});

describe('catalog filtering', () => {
    it('keeps links and only accessible Pterodactyl servers', () => {
        const server = makeServer();
        const services = [
            link(1),
            curatedServer(2, server.attributes.uuid),
            curatedServer(3, '22222222-2222-4222-8222-222222222222'),
        ];

        expect(mergeVisibleServices(services, [server]).map((service) => service.id)).toEqual([1, 2]);
    });

    it('includes read-only agent services in the visible catalog', () => {
        const agent: LaunchpadService = {
            ...link(4),
            label: 'Local LLM',
            kind: 'agent',
            url: null,
            health_enabled: true,
            agent_state: 'running',
            agent_actions: ['health'],
        };

        expect(mergeVisibleServices([agent], []).map((service) => service.id)).toEqual([4]);
        expect(agentStateLabel(agent.agent_state)).toBe('Running');
        expect(agentStateTone(agent.agent_state)).toBe('success');
        expect(agentActionDisabledReason(agent, 'start')).toBe('Read-only host agent');
    });

    it('gates agent actions by service state and operation status', () => {
        const agent: LaunchpadService = {
            ...link(5),
            kind: 'agent',
            url: null,
            agent_state: 'stopped',
            agent_actions: ['health', 'start', 'stop'],
            can_control: true,
        };

        expect(agentActionDisabledReason(agent, 'start')).toBeNull();
        expect(agentActionDisabledReason(agent, 'stop')).toBe('Already stopped.');
        expect(agentActionDisabledReason({ ...agent, agent_state: 'running' }, 'stop')).toBeNull();
        expect(agentActionDisabledReason({ ...agent, agent_state: 'starting' }, 'start'))
            .toBe('The service is already starting.');
        expect(agentActionDisabledReason({
            ...agent,
            agent_operation: {
                id: '5b2f6c1e-3a4d-4e5f-8a7b-1c2d3e4f5a6b',
                service_id: 5,
                action: 'start',
                state: 'accepted',
                error_code: null,
                message: null,
                created_at: 'now',
                finished_at: null,
                acknowledged_at: null,
                can_acknowledge: false,
            },
        }, 'start')).toBe('A control request is already in progress.');
        expect(agentOperationActive({ state: 'accepted' } as never)).toBe(true);
        expect(agentOperationLabel({ action: 'start', state: 'succeeded' } as never)).toBe('Started');
    });

    it('labels terminal operations as historical and hides contradictory ones', () => {
        expect(agentOperationBadgeLabel(
            { action: 'start', state: 'accepted' } as never,
            'running'
        )).toBe('Starting…');
        expect(agentOperationBadgeLabel(
            { action: 'start', state: 'succeeded' } as never,
            'running'
        )).toBe('Last action: Started');
        expect(agentOperationBadgeLabel(
            { action: 'start', state: 'succeeded' } as never,
            'stopped'
        )).toBeNull();
        expect(agentOperationBadgeLabel(
            { action: 'stop', state: 'succeeded' } as never,
            'running'
        )).toBeNull();
        expect(agentOperationBadgeLabel(
            { action: 'stop', state: 'succeeded' } as never,
            'stopped'
        )).toBe('Last action: Stopped');
        expect(agentOperationBadgeLabel(
            { action: 'stop', state: 'failed' } as never,
            'running'
        )).toBe('Last action: Stop failed');
        expect(agentOperationBadgeLabel(
            { action: 'start', state: 'unknown' } as never,
            'running'
        )).toBe('Last action: Outcome unknown');
    });

    it('orders by sort order then label and groups missing labels under Services', () => {
        const ordered = mergeVisibleServices(
            [
                link(1, { sort_order: 2 }),
                link(2, { sort_order: 1, label: 'Zeta' }),
                link(3, { sort_order: 1, label: 'Alpha', group_label: null }),
            ],
            []
        );

        expect(ordered.map((service) => service.label)).toEqual(['Alpha', 'Zeta', 'Link 1']);
        expect(groupServices(ordered)).toEqual([
            ['Media', [ordered[1], ordered[2]]],
            ['Services', [ordered[0]]],
        ]);
    });
});

describe('permissions', () => {
    it('falls back to owner or explicit control permissions', () => {
        const owner = makeServer({ server_owner: true });
        expect(fallbackPermissions(owner)).toEqual({ start: true, stop: true });

        const member = makeServer();
        member.meta = { is_server_owner: false, user_permissions: ['control.stop'] };
        expect(fallbackPermissions(member)).toEqual({ start: false, stop: true });
    });

    it('prefers backend permissions and blocks suspended servers', () => {
        const server = makeServer();
        const granted = permissionsFor(server, {
            [server.attributes.uuid]: { start: false, stop: true },
        });

        expect(granted).toEqual({ start: false, stop: true });
        expect(canPower(server, granted, 'start')).toBe(false);
        expect(canPower(server, granted, 'stop')).toBe(true);

        const suspended = makeServer({ is_suspended: true });
        expect(canPower(suspended, { start: true, stop: true }, 'stop')).toBe(false);
    });
});

describe('formatting and admin payloads', () => {
    it('formats bytes and uptime', () => {
        expect(formatBytes(0)).toBe('0 B');
        expect(formatBytes(1024)).toBe('1.00 KiB');
        expect(formatBytes(1024 * 1024 * 1024)).toBe('1.00 GiB');
        expect(formatUptime(0)).toBe('—');
        expect(formatUptime(90 * 60 * 1000)).toBe('1h 30m');
        expect(formatUptime(26 * 60 * 60 * 1000)).toBe('1d 2h');
    });

    it('formats relative ages for health freshness', () => {
        const now = Date.parse('2026-11-15T12:00:00Z');

        expect(formatRelativeAge('2026-11-15T11:59:55Z', now)).toBe('just now');
        expect(formatRelativeAge('2026-11-15T11:59:30Z', now)).toBe('30s ago');
        expect(formatRelativeAge('2026-11-15T11:57:00Z', now)).toBe('3m ago');
        expect(formatRelativeAge('2026-11-15T09:00:00Z', now)).toBe('3h ago');
        expect(formatRelativeAge('2026-11-13T12:00:00Z', now)).toBe('2d ago');
        expect(formatRelativeAge('not-a-date', now)).toBe('at an unknown time');
    });

    it('validates required fields and strips link-only fields from a server payload', () => {
        const invalid = { ...emptyServiceInput(), label: '', url: 'ftp://nope' };
        expect(validateServiceInput(invalid)).toEqual(
            expect.arrayContaining([
                'A label is required.',
                'A link needs an HTTP or HTTPS URL.',
            ])
        );

        const payload = toAdminPayload({
            ...emptyServiceInput(),
            label: '  Valheim  ',
            kind: 'pterodactyl',
            server_uuid: 'abc',
            health_url: 'http://ignored.test',
            health_expected_status: '200',
            allow_private: true,
            group_label: '  Games  ',
        });

        expect(payload).toMatchObject({
            label: 'Valheim',
            kind: 'pterodactyl',
            url: null,
            server_uuid: 'abc',
            group_label: 'Games',
            health_url: null,
            health_expected_status: null,
            allow_private: false,
        });
    });

    it('builds a health-only agent payload and rejects a missing mapping', () => {
        const agentInput = {
            ...emptyServiceInput(),
            label: 'Local LLM',
            kind: 'agent' as const,
            agent_service_id: 'llm',
        };

        expect(validateServiceInput(agentInput)).toEqual([]);
        expect(toAdminPayload(agentInput)).toMatchObject({
            kind: 'agent',
            url: null,
            server_uuid: null,
            health_url: null,
            health_expected_status: null,
            allow_private: false,
            agent_service_id: 'llm',
        });

        expect(validateServiceInput({ ...agentInput, agent_service_id: '' })).toContain(
            'Choose a discovered host agent service.'
        );
    });

    it('labels explicit unavailable and error health states', () => {
        expect(healthLabel('unavailable')).toBe('Unavailable');
        expect(healthLabel('error')).toBe('Error');
        expect(healthTone('unavailable')).toBe('neutral');
        expect(healthTone('error')).toBe('danger');
    });

    it('converts empty optional fields to null and keeps a valid expected status', () => {
        const payload = toAdminPayload({
            ...emptyServiceInput(),
            label: 'Jellyfin',
            url: 'http://jellyfin.test',
            health_url: 'http://jellyfin.test/health',
            health_expected_status: '204',
        });

        expect(payload.icon).toBeNull();
        expect(payload.group_label).toBeNull();
        expect(payload.health_expected_status).toBe(204);
        expect(payload.api_base_url).toBeNull();
        expect(payload.api_key).toBeNull();
        expect(validateServiceInput({ ...emptyServiceInput(), label: 'x', url: 'http://x.test' })).toEqual([]);
    });

    it('carries API key changes without putting the key in read models', () => {
        const input = {
            ...emptyServiceInput(),
            label: 'LiteLLM',
            url: 'http://litellm.test',
        };

        expect(toAdminPayload({ ...input, api_key: 'sk-live-secret' })).toMatchObject({
            api_key: 'sk-live-secret',
            clear_api_key: false,
        });
        expect(toAdminPayload({ ...input, clear_api_key: true })).toMatchObject({
            api_key: null,
            clear_api_key: true,
        });
        expect(toAdminPayload({
            ...input,
            kind: 'pterodactyl',
            server_uuid: 'abc',
            api_key: 'sk-live-secret',
            clear_api_key: true,
        })).toMatchObject({
            api_key: null,
            clear_api_key: false,
        });
        expect(validateServiceInput({ ...input, api_key: 'x'.repeat(4097) })).toContain(
            'The API key must be 4096 characters or fewer.'
        );
    });

    it('normalizes LiteLLM endpoints and never exposes credentials or query values', () => {
        expect(isApplicationBaseUrl('https://llm.example.test/v1')).toBe(true);
        expect(isApplicationBaseUrl('https://user:pass@llm.example.test/v1')).toBe(false);
        expect(isApplicationBaseUrl('https://llm.example.test/v1?api_key=secret')).toBe(false);

        expect(normalizeApiBaseUrl('https://llm.example.test')).toBe('https://llm.example.test/v1');
        expect(normalizeApiBaseUrl('https://llm.example.test/v1/')).toBe('https://llm.example.test/v1');
        expect(normalizeApiBaseUrl('https://llm.example.test/api')).toBe('https://llm.example.test/api/v1');
        expect(normalizeApiBaseUrl('https://llm.example.test/api/v1')).toBe('https://llm.example.test/api/v1');
        expect(normalizeApiBaseUrl('https://user:pass@llm.example.test/v1')).toBeNull();
        expect(normalizeApiBaseUrl('https://llm.example.test/v1?api_key=secret')).toBeNull();

        expect(litellmEndpoints('https://llm.bkmcoding.com/v1')).toEqual({
            base: 'https://llm.bkmcoding.com/v1',
            models: 'https://llm.bkmcoding.com/v1/models',
            chatCompletions: 'https://llm.bkmcoding.com/v1/chat/completions',
        });
        expect(usesCloudflareAccessBasicAuth('cloudflare_access_caddy_basic')).toBe(true);
        expect(usesCloudflareAccessBasicAuth('none')).toBe(false);
        expect(usesCloudflareAccessBasicAuth(null)).toBe(false);
        expect(litellmEndpoints('https://llm.example.test/v1')).toEqual({
            base: 'https://llm.example.test/v1',
            models: 'https://llm.example.test/v1/models',
            chatCompletions: 'https://llm.example.test/v1/chat/completions',
        });

        expect(safeDisplayUrl('https://user:pass@example.test:8443/app?token=secret#frag'))
            .toBe('https://example.test:8443/app');
        expect(safeDisplayUrl('not a url')).toBeNull();
    });

    it('builds ComfyUI endpoints without adding an OpenAI /v1 suffix', () => {
        expect(comfyUiEndpoints('https://comfy.example.test')).toEqual({
            base: 'https://comfy.example.test',
            upload: 'https://comfy.example.test/upload/image',
            prompt: 'https://comfy.example.test/prompt',
            websocket: 'wss://comfy.example.test/ws',
        });
        expect(comfyUiEndpoints('http://127.0.0.1:8188/')).toEqual({
            base: 'http://127.0.0.1:8188',
            upload: 'http://127.0.0.1:8188/upload/image',
            prompt: 'http://127.0.0.1:8188/prompt',
            websocket: 'ws://127.0.0.1:8188/ws',
        });
        expect(comfyUiEndpoints('https://comfy.example.test/api/')).toEqual({
            base: 'https://comfy.example.test/api',
            upload: 'https://comfy.example.test/api/upload/image',
            prompt: 'https://comfy.example.test/api/prompt',
            websocket: 'wss://comfy.example.test/api/ws',
        });
        expect(comfyUiEndpoints('https://user:pass@comfy.example.test')).toBeNull();
        expect(comfyUiEndpoints('https://comfy.example.test?token=secret')).toBeNull();
        expect(comfyUiEndpoints(null)).toBeNull();
    });

    it('validates the public application base URL and carries it into the admin payload', () => {
        const invalid = {
            ...emptyServiceInput(),
            label: 'LiteLLM',
            kind: 'agent' as const,
            agent_service_id: 'litellm',
            api_base_url: 'https://llm.example.test/v1?api_key=secret',
        };

        expect(validateServiceInput(invalid)).toContain(
            'The application API base URL must be HTTP(S) without credentials, a query string, or a fragment.'
        );

        const payload = toAdminPayload({
            ...invalid,
            api_base_url: 'https://llm.example.test/v1/',
            api_auth_mode: 'cloudflare_access_caddy_basic',
        });

        expect(payload.api_base_url).toBe('https://llm.example.test/v1/');
        expect(payload.api_auth_mode).toBe('cloudflare_access_caddy_basic');
        expect(validateServiceInput({ ...invalid, api_base_url: 'https://llm.example.test/v1' })).toEqual([]);
    });
});
