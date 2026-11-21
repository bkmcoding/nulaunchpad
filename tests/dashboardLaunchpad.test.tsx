import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import DashboardLaunchpad from '../src/client/components/DashboardLaunchpad';
import { getCatalog, getServers } from '../src/client/api';
import type { LaunchpadService } from '../src/client/types';
import { makeServer } from './helpers';

vi.mock('../src/client/api', () => ({
    getCatalog: vi.fn(),
    getServers: vi.fn(),
}));

const server = makeServer();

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

const curatedServer: LaunchpadService = {
    id: 2,
    label: 'Valheim',
    kind: 'pterodactyl',
    url: null,
    server_uuid: server.attributes.uuid,
    icon: 'gamepad-2',
    group_label: 'Game servers',
    sort_order: 2,
    health_enabled: false,
    allow_private: false,
};

const agent: LaunchpadService = {
    id: 3,
    label: 'LiteLLM',
    kind: 'agent',
    url: null,
    server_uuid: null,
    icon: 'bot',
    group_label: 'AI',
    sort_order: 3,
    health_enabled: true,
    allow_private: false,
    agent_service_id: 'litellm',
};

function renderDashboard() {
    const client = new QueryClient({
        defaultOptions: {
            queries: { retry: false },
        },
    });

    return render(
        <QueryClientProvider client={client}>
            <DashboardLaunchpad />
        </QueryClientProvider>
    );
}

beforeEach(() => {
    vi.mocked(getCatalog).mockResolvedValue({
        services: [link, curatedServer, agent],
        permissions: {},
        config: { refresh_seconds: 30 },
    });
    vi.mocked(getServers).mockResolvedValue([server]);
});

describe('DashboardLaunchpad', () => {
    it('renders compact shortcuts and the full Launchpad link', async () => {
        renderDashboard();

        expect(await screen.findByText('Jellyfin')).toBeInTheDocument();
        expect(screen.getByText('Valheim')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: /Jellyfin/ })).toHaveAttribute(
            'href',
            'http://jellyfin.test'
        );
        expect(screen.getByRole('link', { name: /Open Launchpad/ })).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Manage' })).toBeInTheDocument();
        expect(screen.getByRole('link', { name: /LiteLLM/ }))
            .toHaveAttribute('data-screen', 'launchpad-service');
        expect(screen.getByRole('link', { name: /LiteLLM/ }))
            .toHaveAttribute('data-params', JSON.stringify({ service: '3' }));
    });

    it('keeps the shortcut visible when the catalog is empty', async () => {
        vi.mocked(getCatalog).mockResolvedValue({
            services: [],
            permissions: {},
            config: { refresh_seconds: 30 },
        });
        vi.mocked(getServers).mockResolvedValue([]);

        renderDashboard();

        expect(await screen.findByText('No Launchpad services yet.')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'View Launchpad' })).toBeInTheDocument();
    });
});
