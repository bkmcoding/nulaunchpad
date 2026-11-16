import { describe, expect, it } from 'vitest';
import {
    agentStateLabel,
    agentStateTone,
    agentOperationActive,
    agentOperationLabel,
    canControlAgent,
    canPower,
    completeHealthResults,
    emptyServiceInput,
    fallbackPermissions,
    formatBytes,
    formatUptime,
    groupServices,
    healthSummary,
    mergeVisibleServices,
    permissionsFor,
    serverState,
    toAdminPayload,
    validateServiceInput,
} from '../src/client/logic';
import type { HealthResult, LaunchpadService } from '../src/client/types';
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
        expect(canControlAgent(agent, 'start')).toBe(false);
    });

    it('allows agent control only in a permitted state and without an active operation', () => {
        const agent: LaunchpadService = {
            ...link(5),
            kind: 'agent',
            url: null,
            agent_state: 'stopped',
            agent_actions: ['health', 'start', 'stop'],
            can_control: true,
        };

        expect(canControlAgent(agent, 'start')).toBe(true);
        expect(canControlAgent(agent, 'stop')).toBe(false);
        expect(canControlAgent({ ...agent, agent_state: 'running' }, 'stop')).toBe(true);
        expect(canControlAgent({ ...agent, agent_state: 'starting' }, 'start')).toBe(false);
        expect(canControlAgent({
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
        }, 'start')).toBe(false);
        expect(agentOperationActive({ state: 'accepted' } as never)).toBe(true);
        expect(agentOperationLabel({ action: 'start', state: 'succeeded' } as never)).toBe('Started');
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
        expect(validateServiceInput({ ...emptyServiceInput(), label: 'x', url: 'http://x.test' })).toEqual([]);
    });
});
