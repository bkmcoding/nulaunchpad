import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import LaunchpadServiceScreen from '../src/client/screens/LaunchpadServiceScreen';
import type { LaunchpadService } from '../src/client/types';
import { getCatalog, getServers, refreshHealth, sendPower } from '../src/client/api';
import { makeServer } from './helpers';

vi.mock('../src/client/api', () => ({
    getCatalog: vi.fn(),
    getServers: vi.fn(),
    refreshHealth: vi.fn(),
    sendPower: vi.fn(),
}));

const link: LaunchpadService = {
    id: 1,
    label: 'Jellyfin',
    kind: 'link',
    url: 'http://jellyfin.test',
    server_uuid: null,
    icon: 'film',
    group_label: 'Media',
    sort_order: 1,
    health_enabled: true,
    allow_private: false,
};

const agent: LaunchpadService = {
    id: 2,
    label: 'LiteLLM',
    kind: 'agent',
    url: null,
    api_base_url: 'https://llm.example.test/v1',
    api_auth_mode: 'none',
    agent_service_id: 'litellm',
    server_uuid: null,
    icon: 'bot',
    group_label: 'AI',
    sort_order: 2,
    health_enabled: true,
    allow_private: false,
    agent_state: 'running',
    agent_actions: ['health', 'start', 'stop'],
    can_control: false,
};

const server = makeServer();
const serverService: LaunchpadService = {
    id: 3,
    label: 'Valheim',
    kind: 'pterodactyl',
    url: null,
    server_uuid: server.attributes.uuid,
    icon: 'gamepad-2',
    group_label: 'Games',
    sort_order: 3,
    health_enabled: false,
    allow_private: false,
};

function renderPage(serviceId: string) {
    return render(
        <QueryClientProvider
            client={new QueryClient({
                defaultOptions: { queries: { retry: false } },
            })}
        >
            <LaunchpadServiceScreen data={{ params: { service: serviceId } }} />
        </QueryClientProvider>
    );
}

beforeEach(() => {
    vi.mocked(getCatalog).mockResolvedValue({
        services: [link],
        permissions: {},
        config: { refresh_seconds: 30 },
    });
    vi.mocked(getServers).mockResolvedValue([]);
    vi.mocked(refreshHealth).mockResolvedValue({
        health: {
            '1': {
                state: 'up',
                http_status: 200,
                latency_ms: 24,
                checked_at: '2026-11-15T00:00:00Z',
                message: null,
            },
        },
        checked_at: '2026-11-15T00:00:00Z',
    });
    vi.mocked(sendPower).mockResolvedValue(undefined);
});

describe('LaunchpadServiceScreen', () => {
    it('renders a full service page with health and no dialog or admin access keys', async () => {
        renderPage('1');

        expect(await screen.findByRole('heading', { name: 'Jellyfin' })).toBeInTheDocument();
        expect(screen.getByText('http://jellyfin.test/')).toBeInTheDocument();
        expect(await screen.findByText('Up')).toBeInTheDocument();
        expect(screen.getByText('HTTP status')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Open site' })).toHaveAttribute(
            'href',
            'http://jellyfin.test'
        );
        expect(screen.getByRole('link', { name: 'Launchpad' }))
            .toHaveAttribute('data-screen', 'launchpad');
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(screen.queryByText('Access keys')).not.toBeInTheDocument();
        expect(getServers).not.toHaveBeenCalled();
    });

    it('renders an agent service and its copyable API handoff without access keys', async () => {
        vi.mocked(getCatalog).mockResolvedValue({
            services: [agent],
            permissions: {},
            config: { refresh_seconds: 30 },
        });
        vi.mocked(refreshHealth).mockResolvedValue({
            health: {
                '2': {
                    state: 'up',
                    http_status: 200,
                    latency_ms: 12,
                    checked_at: '2026-11-15T00:00:00Z',
                    message: null,
                },
            },
            checked_at: '2026-11-15T00:00:00Z',
        });

        renderPage('2');

        expect(await screen.findByRole('heading', { name: 'LiteLLM' })).toBeInTheDocument();
        expect(await screen.findByText('Use with your app')).toBeInTheDocument();
        expect(screen.getByText('Host agent')).toBeInTheDocument();
        expect(screen.getByText('https://llm.example.test/v1/models')).toBeInTheDocument();
        expect(screen.queryByText('Access keys')).not.toBeInTheDocument();
    });

    it('renders server resources and controls on a Pterodactyl service page', async () => {
        vi.mocked(getCatalog).mockResolvedValue({
            services: [serverService],
            permissions: { [server.attributes.uuid]: { start: true, stop: true } },
            config: { refresh_seconds: 30 },
        });
        vi.mocked(getServers).mockResolvedValue([server]);

        renderPage('3');

        expect(await screen.findByRole('heading', { name: 'Valheim' })).toBeInTheDocument();
        expect(screen.getByText('Server')).toBeInTheDocument();
        expect(screen.getAllByText('Valheim').length).toBeGreaterThan(0);
        expect(screen.getByText('node-1')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /stop/i })).toBeInTheDocument();
    });

    it('waits for a deferred server list before deciding a Pterodactyl service is unavailable', async () => {
        let resolveServers!: (value: Awaited<ReturnType<typeof getServers>>) => void;
        vi.mocked(getServers).mockReturnValue(new Promise((resolve) => {
            resolveServers = resolve;
        }));
        vi.mocked(getCatalog).mockResolvedValue({
            services: [serverService],
            permissions: {},
            config: { refresh_seconds: 30 },
        });

        renderPage('3');

        await waitFor(() => expect(getCatalog).toHaveBeenCalledTimes(1));
        await act(async () => {});

        expect(screen.getByRole('status')).toBeInTheDocument();
        expect(screen.queryByRole('heading', { name: 'Service not found' })).not.toBeInTheDocument();
        expect(screen.queryByText(/no longer available to this account/)).not.toBeInTheDocument();

        await act(async () => {
            resolveServers([server]);
        });

        expect(await screen.findByRole('heading', { name: 'Valheim' })).toBeInTheDocument();
        expect(screen.queryByRole('heading', { name: 'Service not found' })).not.toBeInTheDocument();
        expect(screen.queryByText(/no longer available to this account/)).not.toBeInTheDocument();
    });

    it('reports a server-list failure instead of not-found on a Pterodactyl direct visit', async () => {
        vi.mocked(getCatalog).mockResolvedValue({
            services: [serverService],
            permissions: {},
            config: { refresh_seconds: 30 },
        });
        vi.mocked(getServers).mockRejectedValue(new Error('Server API unavailable'));

        renderPage('3');

        expect(await screen.findByRole('heading', { name: 'Server list unavailable' }))
            .toBeInTheDocument();
        expect(screen.getByText(/Server API unavailable/)).toBeInTheDocument();
        expect(screen.queryByRole('heading', { name: 'Service not found' })).not.toBeInTheDocument();
    });

    it('shows a not-found page for a service outside the visible catalog', async () => {
        renderPage('99');

        expect(await screen.findByRole('heading', { name: 'Service not found' })).toBeInTheDocument();
        expect(screen.queryByRole('heading', { name: 'Jellyfin' })).not.toBeInTheDocument();
    });

    it('rejects invalid service route params without querying admin endpoints', async () => {
        renderPage('not-a-number');

        expect(await screen.findByRole('heading', { name: 'Service not found' })).toBeInTheDocument();
    });
});
