import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import AdminLinksScreen from '../src/client/screens/AdminLinksScreen';
import type { AdminService } from '../src/client/types';
import {
    createAdminService,
    deleteAdminService,
    getAdminServices,
    getAgentDiscovery,
    getServers,
    updateAdminService,
} from '../src/client/api';

vi.mock('../src/client/api', () => ({
    getAdminServices: vi.fn(),
    getAgentDiscovery: vi.fn(),
    getServers: vi.fn(),
    createAdminService: vi.fn(),
    updateAdminService: vi.fn(),
    deleteAdminService: vi.fn(),
}));

const service: AdminService = {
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
};

function renderScreen() {
    const client = new QueryClient({
        defaultOptions: {
            queries: { retry: false },
            mutations: { retry: false },
        },
    });

    return render(
        <QueryClientProvider client={client}>
            <AdminLinksScreen />
        </QueryClientProvider>
    );
}

beforeEach(() => {
    vi.mocked(getAdminServices).mockResolvedValue({ services: [] });
    vi.mocked(getAgentDiscovery).mockResolvedValue({
        host: {
            api_version: '1.1',
            signing_revision: 2,
            agent_version: '0.1.0',
            hostname: 'mac-mini',
            started_at: '2026-11-15T00:00:00Z',
            capabilities: ['health.http'],
        },
        services: [],
    });
    vi.mocked(getServers).mockResolvedValue({ data: [] });
    vi.mocked(createAdminService).mockResolvedValue(undefined);
    vi.mocked(updateAdminService).mockResolvedValue(undefined);
    vi.mocked(deleteAdminService).mockResolvedValue(undefined);
    window.scrollTo = vi.fn();
});

describe('AdminLinksScreen', () => {
    it('creates a link with normalised optional fields', async () => {
        const user = userEvent.setup();
        renderScreen();

        await user.type(await screen.findByLabelText('Label'), 'Jellyfin');
        await user.type(screen.getByLabelText('URL'), 'http://jellyfin.test');

        await user.click(screen.getByRole('button', { name: 'Add service' }));

        await waitFor(() => {
            expect(createAdminService).toHaveBeenCalledWith({
                label: 'Jellyfin',
                kind: 'link',
                url: 'http://jellyfin.test',
                server_uuid: null,
                icon: null,
                group_label: null,
                sort_order: 0,
                is_visible: true,
                health_url: null,
                health_expected_status: null,
                allow_private: false,
                agent_service_id: null,
            });
        });
    });

    it('loads an existing entry into the form and updates it', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminServices).mockResolvedValue({ services: [service] });
        renderScreen();

        await user.click(await screen.findByRole('button', { name: 'Edit Jellyfin' }));

        const label = screen.getByLabelText('Label');
        expect(label).toHaveValue('Jellyfin');

        await user.clear(label);
        await user.type(label, 'Jellyfin Cinema');
        await user.click(screen.getByRole('button', { name: 'Save changes' }));

        await waitFor(() => {
            expect(updateAdminService).toHaveBeenCalledWith(
                7,
                expect.objectContaining({
                    label: 'Jellyfin Cinema',
                    health_url: 'http://jellyfin.test/health',
                    health_expected_status: 200,
                })
            );
        });
    });

    it('creates a read-only host agent mapping from discovery', async () => {
        const user = userEvent.setup();
        vi.mocked(getAgentDiscovery).mockResolvedValue({
            host: {
                api_version: '1.1',
                signing_revision: 2,
                agent_version: '0.1.0',
                hostname: 'mac-mini',
                started_at: '2026-11-15T00:00:00Z',
                capabilities: ['health.http'],
            },
            services: [{
                id: 'llm',
                name: 'Local LLM',
                kind: 'http',
                actions: ['health'],
                state: 'unknown',
                last_health: null,
            }],
        });
        renderScreen();

        await user.selectOptions(await screen.findByLabelText('Type'), 'agent');
        await user.selectOptions(await screen.findByLabelText('Host agent service'), 'llm');
        await user.click(screen.getByRole('button', { name: 'Add service' }));

        await waitFor(() => {
            expect(createAdminService).toHaveBeenCalledWith(expect.objectContaining({
                label: 'Local LLM',
                kind: 'agent',
                url: null,
                server_uuid: null,
                health_url: null,
                agent_service_id: 'llm',
            }));
        });
        expect(screen.queryByRole('button', { name: /start|stop/i })).not.toBeInTheDocument();
    });

    it('removes an entry after confirmation', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminServices).mockResolvedValue({ services: [service] });
        renderScreen();

        await user.click(await screen.findByRole('button', { name: 'Delete Jellyfin' }));

        expect(screen.getByRole('dialog', { name: 'Remove this service?' })).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'Remove' }));

        await waitFor(() => expect(deleteAdminService).toHaveBeenCalledWith(7));
    });
});
