import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import AdminServiceEditorScreen from '../src/client/screens/AdminServiceEditorScreen';
import type { AdminService } from '../src/client/types';
import {
    createAdminService,
    getAdminServices,
    getAgentDiscovery,
    getServers,
    updateAdminService,
} from '../src/client/api';
import { navigateMock } from './sdkMock';

vi.mock('../src/client/api', () => ({
    createAdminService: vi.fn(),
    getAdminServices: vi.fn(),
    getAgentDiscovery: vi.fn(),
    getServers: vi.fn(),
    updateAdminService: vi.fn(),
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
    api_auth_mode: 'none',
    api_key_set: true,
    api_key_masked: '••••••••',
    blocking_keys: { litellm: 0, access: 0 },
};

function renderEditor(serviceParam: string) {
    return render(
        <QueryClientProvider
            client={new QueryClient({
                defaultOptions: {
                    queries: { retry: false },
                    mutations: { retry: false },
                },
            })}
        >
            <AdminServiceEditorScreen data={{ params: { service: serviceParam } }} />
        </QueryClientProvider>
    );
}

beforeEach(() => {
    vi.mocked(getAdminServices).mockResolvedValue({ services: [] });
    vi.mocked(getServers).mockResolvedValue([]);
    vi.mocked(getAgentDiscovery).mockResolvedValue({
        host: {
            api_version: '1.1',
            signing_revision: 2,
            agent_version: '0.3.0',
            hostname: 'mac-mini',
            started_at: '2026-11-15T00:00:00Z',
            capabilities: ['health.http'],
        },
        services: [],
    });
    vi.mocked(createAdminService).mockResolvedValue({
        ...service,
        id: 11,
        label: 'New link',
        url: 'http://new.test',
    });
    vi.mocked(updateAdminService).mockResolvedValue({
        ...service,
        label: 'Jellyfin Cinema',
    });
});

describe('AdminServiceEditorScreen', () => {
    it('renders the add form as a page and saves a normalised payload', async () => {
        const user = userEvent.setup();
        renderEditor('new');

        expect(screen.getByRole('heading', { name: 'Add a service' })).toBeInTheDocument();
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
        expect(getAdminServices).not.toHaveBeenCalled();
        expect(getServers).not.toHaveBeenCalled();

        await user.type(await screen.findByLabelText('Label'), 'New link');
        await user.type(screen.getByLabelText('URL'), 'http://new.test');
        await user.click(screen.getByRole('button', { name: 'Add service' }));

        await waitFor(() => {
            expect(createAdminService).toHaveBeenCalledWith(expect.objectContaining({
                label: 'New link',
                kind: 'link',
                url: 'http://new.test',
                api_base_url: null,
                server_uuid: null,
                agent_service_id: null,
            }));
        });
        await waitFor(() => {
            expect(navigateMock).toHaveBeenCalledWith({
                extension: 'nulaunchpad',
                screen: 'admin-service',
                params: { service: '11' },
            });
        });
    });

    it('loads an existing entry and saves edits', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminServices).mockResolvedValue({ services: [service] });
        renderEditor('7');

        const label = await screen.findByLabelText('Label');
        await waitFor(() => expect(label).toHaveValue('Jellyfin'));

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
        expect(navigateMock).toHaveBeenCalledWith({
            extension: 'nulaunchpad',
            screen: 'admin-service',
            params: { service: '7' },
        });
    });

    it('warns only when a mapping change is blocked by active keys', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminServices).mockResolvedValue({
            services: [{
                ...service,
                blocking_keys: { litellm: 0, access: 1 },
            }],
        });
        renderEditor('7');

        const label = await screen.findByLabelText('Label');
        await waitFor(() => expect(label).toHaveValue('Jellyfin'));

        await user.type(label, ' Updated');
        expect(screen.queryByText('Revoke keys before remapping this service'))
            .not.toBeInTheDocument();

        await user.selectOptions(screen.getByLabelText('Type'), 'agent');

        expect(await screen.findByText('Revoke keys before remapping this service'))
            .toBeInTheDocument();
        expect(screen.getByText(/1 unrevoked access key/)).toBeInTheDocument();
        expect(screen.getByText(/Expired access keys still block/)).toBeInTheDocument();

        const revokeLink = screen.getByRole('link', { name: 'Revoke keys on the Access tab' });
        expect(revokeLink).toHaveAttribute('data-screen', 'admin-service');
        expect(revokeLink).toHaveAttribute('data-params', JSON.stringify({ service: '7' }));
        expect(revokeLink).toHaveAttribute('data-search', JSON.stringify({ tab: 'access' }));
    });

    it('keeps a stored key when editing without a replacement', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminServices).mockResolvedValue({ services: [service] });
        renderEditor('7');

        expect(await screen.findByLabelText('API key')).toHaveValue('');
        expect(screen.getByText(/A key is stored as ••••••••/)).toBeInTheDocument();

        await user.click(screen.getByRole('checkbox', { name: /Remove stored API key/ }));
        await user.click(screen.getByRole('button', { name: 'Save changes' }));

        await waitFor(() => {
            expect(updateAdminService).toHaveBeenCalledWith(
                7,
                expect.objectContaining({ api_key: null, clear_api_key: true })
            );
        });
    });

    it('shows the revoke-first error from the server without leaving the page', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminServices).mockResolvedValue({ services: [service] });
        vi.mocked(updateAdminService).mockRejectedValue({
            response: {
                data: {
                    error: {
                        code: 'active_litellm_keys',
                        message: 'Revoke this service\'s managed LiteLLM access keys before changing its kind or agent mapping.',
                    },
                },
            },
        });
        renderEditor('7');

        await screen.findByLabelText('Label');
        await user.click(screen.getByRole('button', { name: 'Save changes' }));

        expect(await screen.findByText('Revoke keys first')).toBeInTheDocument();
        expect(navigateMock).not.toHaveBeenCalled();
    });

    it('loads agent discovery only after choosing the agent type', async () => {
        const user = userEvent.setup();
        vi.mocked(getAgentDiscovery).mockResolvedValue({
            host: {
                api_version: '1.1',
                signing_revision: 2,
                agent_version: '0.3.0',
                hostname: 'mac-mini',
                started_at: '2026-11-15T00:00:00Z',
                capabilities: ['health.http'],
            },
            services: [{
                id: 'litellm',
                name: 'LiteLLM',
                kind: 'httpd',
                actions: ['health', 'start', 'stop'],
                state: 'running',
                last_health: null,
            } as never],
        });
        renderEditor('new');

        expect(getAgentDiscovery).not.toHaveBeenCalled();
        await user.selectOptions(screen.getByLabelText('Type'), 'agent');

        expect(await screen.findByLabelText('Host agent service')).toBeInTheDocument();
        expect(getAgentDiscovery).toHaveBeenCalled();
    });

    it('rejects an oversized service id as an invalid editor link', async () => {
        renderEditor('99999999999999999999');

        expect(await screen.findByRole('heading', { name: 'Invalid service editor link' }))
            .toBeInTheDocument();
    });

    it('shows a not-found page for an unknown service id', async () => {
        vi.mocked(getAdminServices).mockResolvedValue({ services: [] });
        renderEditor('999');

        expect(await screen.findByRole('heading', { name: 'Service not found' })).toBeInTheDocument();
        expect(screen.queryByLabelText('Label')).not.toBeInTheDocument();
    });
});
