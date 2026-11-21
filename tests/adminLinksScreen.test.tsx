import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import AdminLinksScreen from '../src/client/screens/AdminLinksScreen';
import type { AdminService } from '../src/client/types';
import {
    deleteAdminService,
    getAdminServices,
    getAgentRuntime,
    getServers,
    refreshHealth,
} from '../src/client/api';
import { makeServer } from './helpers';

vi.mock('../src/client/api', () => ({
    getAdminServices: vi.fn(),
    getAgentRuntime: vi.fn(),
    getServers: vi.fn(),
    refreshHealth: vi.fn(),
    deleteAdminService: vi.fn(),
}));

const link: AdminService = {
    id: 7,
    label: 'Jellyfin',
    kind: 'link',
    url: 'http://jellyfin.test',
    server_uuid: null,
    icon: 'film',
    group_label: 'Media',
    sort_order: 1,
    is_visible: true,
    health_enabled: true,
    allow_private: false,
    health_url: 'http://jellyfin.test/health',
    health_expected_status: 200,
    api_auth_mode: 'none',
    api_key_set: true,
    api_key_masked: '••••••••',
    blocking_keys: { litellm: 0, access: 0 },
};

const hiddenLink: AdminService = {
    ...link,
    id: 9,
    label: 'Secret Jellyfin',
    is_visible: false,
};

const agent: AdminService = {
    id: 8,
    label: 'LiteLLM',
    kind: 'agent',
    url: null,
    server_uuid: null,
    icon: 'bot',
    group_label: 'AI',
    sort_order: 2,
    is_visible: true,
    health_enabled: false,
    allow_private: false,
    health_url: null,
    health_expected_status: null,
    agent_service_id: 'litellm',
    api_auth_mode: 'none',
};

const server = makeServer();
const serverService: AdminService = {
    ...link,
    id: 3,
    label: 'Valheim',
    kind: 'pterodactyl',
    url: null,
    server_uuid: server.attributes.uuid,
    health_enabled: false,
    health_url: null,
    api_key_set: false,
};

function renderScreen() {
    return render(
        <QueryClientProvider
            client={new QueryClient({
                defaultOptions: {
                    queries: { retry: false },
                    mutations: { retry: false },
                },
            })}
        >
            <AdminLinksScreen />
        </QueryClientProvider>
    );
}

beforeEach(() => {
    vi.mocked(getAdminServices).mockResolvedValue({ services: [] });
    vi.mocked(getServers).mockResolvedValue([server]);
    vi.mocked(getAgentRuntime).mockResolvedValue({
        host: {
            available: true,
            enabled: true,
            api_version: '1.1',
            agent_version: '0.3.0',
            hostname: 'mac-mini',
            message: null,
            checked_at: '2026-11-15T00:00:00Z',
        },
        services: [],
    });
    vi.mocked(refreshHealth).mockResolvedValue({
        health: {
            '7': {
                state: 'up',
                http_status: 200,
                latency_ms: 12,
                checked_at: '2026-11-15T00:00:00Z',
                message: null,
            },
        },
        checked_at: '2026-11-15T00:00:00Z',
    });
    vi.mocked(deleteAdminService).mockResolvedValue(undefined);
});

describe('AdminLinksScreen', () => {
    it('shows an action-oriented empty state with add and Launchpad links', async () => {
        renderScreen();

        expect(await screen.findByText('No services yet. Add a link, Pterodactyl server, or host agent service.'))
            .toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Add service' })).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Add the first service' })).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Open Launchpad' })).toBeInTheDocument();
    });

    it('lists services with type, visibility, health, and row actions', async () => {
        vi.mocked(getAdminServices).mockResolvedValue({
            services: [link, hiddenLink, agent, serverService],
        });

        renderScreen();

        expect(await screen.findByRole('link', { name: 'Jellyfin' })).toBeInTheDocument();
        expect(screen.getByText('Hidden')).toBeInTheDocument();
        expect(await screen.findByText('Up')).toBeInTheDocument();
        expect(screen.getByText(/Last checked .+ · NuLaunchpad/)).toBeInTheDocument();
        const hiddenRow = screen.getByText('Secret Jellyfin').closest('article');
        expect(hiddenRow).not.toBeNull();
        expect(within(hiddenRow!).getByText('Not monitored')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Edit Jellyfin' })).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Edit Jellyfin' }))
            .toHaveAttribute('data-screen', 'admin-service-editor');
        expect(screen.getByRole('link', { name: 'Edit Jellyfin' }))
            .toHaveAttribute('data-params', JSON.stringify({ service: '7' }));
        expect(screen.getByRole('button', { name: 'Delete Jellyfin' })).toBeInTheDocument();
        expect(screen.getByText('LiteLLM')).toBeInTheDocument();
        expect(screen.getAllByText('Valheim').length).toBeGreaterThan(0);
        expect(screen.getByText('node-1')).toBeInTheDocument();
    });

    it('removes a service only after confirmation', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminServices).mockResolvedValue({ services: [link] });

        renderScreen();

        await user.click(await screen.findByRole('button', { name: 'Delete Jellyfin' }));
        const dialog = screen.getByRole('dialog', { name: 'Remove this service?' });
        expect(dialog).toBeInTheDocument();
        expect(within(dialog).queryByText(/Revoke keys before/)).not.toBeInTheDocument();
        expect(deleteAdminService).not.toHaveBeenCalled();

        await user.click(screen.getByRole('button', { name: 'Remove' }));

        await waitFor(() => expect(deleteAdminService).toHaveBeenCalledWith(7));
    });

    it('warns before removing a service with blocking keys and links to Access', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminServices).mockResolvedValue({
            services: [{
                ...agent,
                blocking_keys: { litellm: 1, access: 2 },
            }],
        });

        renderScreen();

        await user.click(await screen.findByRole('button', { name: 'Delete LiteLLM' }));
        const dialog = screen.getByRole('dialog', { name: 'Remove this service?' });

        expect(within(dialog).getByText('Revoke keys before removing this service'))
            .toBeInTheDocument();
        expect(within(dialog).getByText(
            /1 active LiteLLM key and 2 unrevoked access keys/
        )).toBeInTheDocument();
        expect(within(dialog).getByText(/Expired access keys still block/)).toBeInTheDocument();

        const revokeLink = within(dialog).getByRole('link', {
            name: 'Revoke keys on the Access tab',
        });
        expect(revokeLink).toHaveAttribute('data-screen', 'admin-service');
        expect(revokeLink).toHaveAttribute('data-params', JSON.stringify({ service: '8' }));
        expect(revokeLink).toHaveAttribute('data-search', JSON.stringify({ tab: 'access' }));
    });

    it('does not show the old inline editor on the list page', async () => {
        vi.mocked(getAdminServices).mockResolvedValue({ services: [link] });

        renderScreen();

        await screen.findByRole('link', { name: 'Jellyfin' });
        expect(screen.queryByLabelText('Label')).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: 'Add service' })).not.toBeInTheDocument();
    });

    it('shows the host-agent availability banner', async () => {
        vi.mocked(getAdminServices).mockResolvedValue({ services: [agent] });
        vi.mocked(getAgentRuntime).mockResolvedValue({
            host: {
                available: false,
                enabled: true,
                api_version: null,
                agent_version: null,
                hostname: null,
                message: 'The host agent could not be reached.',
                checked_at: '2026-11-15T00:00:00Z',
            },
            services: [],
        });

        renderScreen();

        expect(await screen.findByText('Host agent unavailable')).toBeInTheDocument();
        expect(within(screen.getByRole('alert')).getByText(/The host agent could not be reached/))
            .toBeInTheDocument();
        const agentRow = screen.getByText('LiteLLM').closest('article');
        expect(agentRow).not.toBeNull();
        expect(within(agentRow!).getByText('The host agent could not be reached.')).toBeInTheDocument();
        expect(within(agentRow!).queryByText('Not monitored')).not.toBeInTheDocument();
        expect(within(agentRow!).queryByText('Checking…')).not.toBeInTheDocument();
        expect(within(agentRow!).queryByText(/Last checked/)).not.toBeInTheDocument();
        for (const link of screen.getAllByRole('link', { name: /Admin.*Extensions.*NuLaunchpad.*Settings/ })) {
            expect(link).toHaveAttribute('href', '/panel/extensions');
        }
    });

    it('does not claim the catalog is empty when it fails to load', async () => {
        vi.mocked(getAdminServices).mockRejectedValue(new Error('Catalog unreachable'));

        renderScreen();

        expect(await screen.findByText('The catalog could not be loaded.')).toBeInTheDocument();
        expect(screen.queryByText(/No services yet/)).not.toBeInTheDocument();
        expect(screen.queryByText('Add the first service')).not.toBeInTheDocument();
    });

    it('does not call a Pterodactyl row unavailable while the server list is loading', async () => {
        let resolveServers!: (value: Awaited<ReturnType<typeof getServers>>) => void;
        vi.mocked(getServers).mockReturnValue(new Promise((resolve) => {
            resolveServers = resolve;
        }));
        vi.mocked(getAdminServices).mockResolvedValue({ services: [serverService] });

        renderScreen();

        expect(await screen.findByText('Reading servers…')).toBeInTheDocument();
        expect(screen.queryByText('Server unavailable')).not.toBeInTheDocument();

        await act(async () => {
            resolveServers([server]);
        });

        expect(await screen.findByText('node-1')).toBeInTheDocument();
        expect(screen.queryByText('Server unavailable')).not.toBeInTheDocument();
    });

    it('shows Not monitored when the host agent does not advertise health', async () => {
        vi.mocked(getAdminServices).mockResolvedValue({ services: [agent] });
        vi.mocked(getAgentRuntime).mockResolvedValue({
            host: {
                available: true,
                enabled: true,
                api_version: '1.1',
                agent_version: '0.3.0',
                hostname: 'mac-mini',
                message: null,
                checked_at: '2026-11-15T00:00:00Z',
            },
            services: [{
                id: 8,
                health_enabled: false,
                last_health: null,
                agent_state: 'running',
                agent_actions: ['start', 'stop'],
                can_control: true,
                control_unavailable_reason: null,
                agent_operation: null,
            }],
        });

        renderScreen();

        expect(await screen.findByText('Not monitored')).toBeInTheDocument();
        const agentRow = screen.getByText('LiteLLM').closest('article');
        expect(agentRow).not.toBeNull();
        expect(within(agentRow!).getByText('Not monitored')).toBeInTheDocument();
        expect(within(agentRow!).queryByText('Checking…')).not.toBeInTheDocument();
    });

    it('shows last-checked age and provenance for link and agent health results', async () => {
        const now = Date.now();
        const linkCheckedAt = new Date(now - 2 * 60 * 60 * 1000).toISOString();
        const agentCheckedAt = new Date(now - 3 * 60 * 1000).toISOString();
        vi.mocked(getAdminServices).mockResolvedValue({ services: [link, agent] });
        vi.mocked(refreshHealth).mockResolvedValue({
            health: {
                '7': {
                    state: 'up',
                    http_status: 200,
                    latency_ms: 12,
                    checked_at: linkCheckedAt,
                    message: null,
                },
            },
            checked_at: linkCheckedAt,
        });
        vi.mocked(getAgentRuntime).mockResolvedValue({
            host: {
                available: true,
                enabled: true,
                api_version: '1.1',
                agent_version: '0.3.0',
                hostname: 'mac-mini',
                message: null,
                checked_at: '2026-11-15T00:00:00Z',
            },
            services: [{
                id: 8,
                health_enabled: true,
                last_health: {
                    state: 'down',
                    http_status: 502,
                    latency_ms: 41,
                    checked_at: agentCheckedAt,
                    message: null,
                },
                agent_state: 'running',
                agent_actions: ['health'],
                can_control: false,
                control_unavailable_reason: null,
                agent_operation: null,
            }],
        });

        renderScreen();

        const linkRow = (await screen.findByRole('link', { name: 'Jellyfin' })).closest('article');
        expect(linkRow).not.toBeNull();
        expect(await within(linkRow!).findByText('Last checked 2h ago · NuLaunchpad'))
            .toBeInTheDocument();

        const agentRow = screen.getByText('LiteLLM').closest('article');
        expect(agentRow).not.toBeNull();
        expect(await within(agentRow!).findByText(
            'Last checked 3m ago · Host agent last report'
        )).toBeInTheDocument();
    });

    it('renders agent runtime state and the latest operation on the list row', async () => {
        vi.mocked(getAdminServices).mockResolvedValue({ services: [agent] });
        vi.mocked(getAgentRuntime).mockResolvedValue({
            host: {
                available: true,
                enabled: true,
                api_version: '1.1',
                agent_version: '0.3.0',
                hostname: 'mac-mini',
                message: null,
                checked_at: '2026-11-15T00:00:00Z',
            },
            services: [{
                id: 8,
                health_enabled: true,
                last_health: {
                    state: 'up',
                    http_status: 200,
                    latency_ms: 12,
                    checked_at: '2026-11-15T00:00:00Z',
                    message: null,
                },
                agent_state: 'running',
                agent_actions: ['health', 'start', 'stop'],
                can_control: true,
                control_unavailable_reason: null,
                agent_operation: {
                    id: 'operation-1',
                    service_id: 8,
                    action: 'start',
                    state: 'succeeded',
                    error_code: null,
                    message: null,
                    created_at: '2026-11-15T00:00:00Z',
                    finished_at: '2026-11-15T00:01:00Z',
                    acknowledged_at: null,
                    can_acknowledge: false,
                },
            }],
        });

        renderScreen();

        expect(await screen.findByText('Running')).toBeInTheDocument();
        expect(screen.getByText('Up')).toBeInTheDocument();
        expect(screen.getByText('Last action: Started')).toBeInTheDocument();
    });
});
