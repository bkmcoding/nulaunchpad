import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import AdminServiceScreen from '../src/client/screens/AdminServiceScreen';
import type { AdminService } from '../src/client/types';
import {
    deleteAdminService,
    getAdminAccessKeys,
    getAdminLiteLlmDetails,
    getAdminLiteLlmKeys,
    getAdminLiteLlmModelMap,
    getAdminLmStudioModels,
    getAdminServices,
    getAgentMetrics,
    getAgentRuntime,
    getServers,
    loadAdminLmStudioModel,
    refreshAdminServiceHealth,
    unloadAdminLmStudioModel,
} from '../src/client/api';
import { makeServer } from './helpers';
import { navigateMock } from './sdkMock';

vi.mock('../src/client/api', () => ({
    deleteAdminService: vi.fn(),
    getAdminAccessKeys: vi.fn(),
    getAdminLiteLlmDetails: vi.fn(),
    getAdminLiteLlmKeys: vi.fn(),
    getAdminLiteLlmModelMap: vi.fn(),
    getAdminLmStudioModels: vi.fn(),
    getAdminLmStudioOperation: vi.fn(),
    getAdminServices: vi.fn(),
    getAgentMetrics: vi.fn(),
    getAgentRuntime: vi.fn(),
    getServers: vi.fn(),
    loadAdminLmStudioModel: vi.fn(),
    refreshAdminServiceHealth: vi.fn(),
    swapAdminLmStudioModel: vi.fn(),
    unloadAdminLmStudioModel: vi.fn(),
}));

const service: AdminService = {
    id: 8,
    label: 'LiteLLM',
    kind: 'agent',
    url: null,
    api_base_url: 'https://llm.example.test/v1',
    api_auth_mode: 'none',
    agent_service_id: 'litellm',
    server_uuid: null,
    icon: 'bot',
    group_label: 'AI',
    sort_order: 1,
    is_visible: true,
    health_enabled: true,
    allow_private: false,
    health_url: null,
    health_expected_status: null,
    api_key_set: true,
    api_key_masked: '••••••••',
    blocking_keys: { litellm: 0, access: 0 },
};

function renderPage(search: unknown = '') {
    return render(
        <QueryClientProvider
            client={new QueryClient({
                defaultOptions: {
                    queries: { retry: false },
                    mutations: { retry: false },
                },
            })}
        >
            <AdminServiceScreen data={{ params: { service: '8' }, search }} />
        </QueryClientProvider>
    );
}

beforeEach(() => {
    vi.mocked(getAdminServices).mockResolvedValue({ services: [service] });
    vi.mocked(getServers).mockResolvedValue([]);
    vi.mocked(getAgentMetrics).mockResolvedValue({
        metrics: {
            cpu: { usage_percent: 12, load_average: [1, 2, 3] },
            memory: {
                total_bytes: 68719476736,
                available_bytes: 34359738368,
                swap_used_bytes: 0,
                pressure: 'normal',
            },
            gpu: { model: 'Example GPU', utilization_percent: 0, memory_used_bytes: 0 },
        },
        model_load: {
            memory_reserve_bytes: 2147483648,
            usable_memory_bytes: 32212254720,
        },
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
            last_health: null,
            agent_state: 'running',
            agent_actions: ['health', 'start', 'stop'],
            can_control: false,
            control_unavailable_reason: null,
            agent_operation: null,
        }],
    });
    vi.mocked(refreshAdminServiceHealth).mockResolvedValue({
        health: {
            '8': {
                state: 'up',
                http_status: 200,
                latency_ms: 12,
                checked_at: '2026-11-15T00:00:00Z',
                message: null,
            },
        },
        checked_at: '2026-11-15T00:00:00Z',
    });
    vi.mocked(getAdminLiteLlmDetails).mockResolvedValue({
        checked_at: '2026-11-15T00:00:00Z',
        gateway: { state: 'up', http_status: 200, latency_ms: 12, message: null },
        models: ['local-llm', 'local-tts'],
        admin_url: 'http://127.0.0.1:4000/ui',
    });
    vi.mocked(getAdminLiteLlmModelMap).mockResolvedValue({
        message: null,
        models: [{ alias: 'local-llm', upstream: 'openai/qwen/qwen3.8-27b' }],
    });
    vi.mocked(getAdminLmStudioModels).mockResolvedValue({
        message: null,
        models: [{ id: 'qwen/qwen3.8-27b', type: 'llm', state: 'loaded', quantization: 'Q4_K_M', size_bytes: null }],
    });
    vi.mocked(getAdminLiteLlmKeys).mockResolvedValue({
        keys: [],
        management: { configured: true, ready: true, message: null },
    });
    vi.mocked(getAdminAccessKeys).mockResolvedValue({
        keys: [],
        provider: { id: 'cloudflare_access', configured: true, ready: true, message: null },
    });
    vi.mocked(deleteAdminService).mockResolvedValue(undefined);
});

describe('AdminServiceScreen', () => {
    it('opens on Overview with tabs but does not request gateway or model data', async () => {
        renderPage();

        expect(await screen.findByRole('heading', { name: 'LiteLLM' })).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Overview' })).toHaveAttribute('aria-current', 'page');
        expect(screen.getByRole('link', { name: 'Gateway' })).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Models' })).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Access' })).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Connect' })).toBeInTheDocument();
        expect(screen.getByText('Host agent')).toBeInTheDocument();
        expect(await screen.findByText('Up')).toBeInTheDocument();
        expect(screen.getByText('••••••••')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Edit' }))
            .toHaveAttribute('data-screen', 'admin-service-editor');
        expect(screen.getByRole('link', { name: 'Edit' }))
            .toHaveAttribute('data-params', JSON.stringify({ service: '8' }));
        expect(getAdminLiteLlmDetails).not.toHaveBeenCalled();
        expect(getAdminLiteLlmModelMap).not.toHaveBeenCalled();
        expect(getAdminLmStudioModels).not.toHaveBeenCalled();
        expect(getAdminLiteLlmKeys).not.toHaveBeenCalled();
        expect(getServers).not.toHaveBeenCalled();
    });

    it('reports a failed targeted health check as Unknown with its diagnostic', async () => {
        vi.mocked(refreshAdminServiceHealth).mockRejectedValue(new Error('Health probe timed out'));

        renderPage();

        // The diagnostic appears in the badge's supporting line and the detail grid.
        expect(await screen.findAllByText('Could not check: Health probe timed out')).not.toHaveLength(0);
        expect(screen.getByText('Unknown')).toHaveAttribute('data-tone', 'neutral');
        expect(screen.queryByText('Error')).not.toBeInTheDocument();
        expect(screen.queryByText('Unavailable')).not.toBeInTheDocument();
        expect(screen.queryByText('Down')).not.toBeInTheDocument();
    });

    it('reports a missing targeted health result as Unknown, not Unavailable', async () => {
        vi.mocked(refreshAdminServiceHealth).mockResolvedValue({
            health: {},
            checked_at: '2026-11-15T00:00:00Z',
        });

        renderPage();

        expect(await screen.findAllByText(
            'Could not check: no health result was returned for this service.'
        )).not.toHaveLength(0);
        expect(screen.getByText('Unknown')).toHaveAttribute('data-tone', 'neutral');
        expect(screen.queryByText('Unavailable')).not.toBeInTheDocument();
        expect(screen.queryByText('Error')).not.toBeInTheDocument();
    });

    it('waits for the catalog before deciding a direct visit is not found', () => {
        vi.mocked(getAdminServices).mockReturnValue(
            new Promise<Awaited<ReturnType<typeof getAdminServices>>>(() => {})
        );

        renderPage();

        expect(screen.getByRole('status')).toBeInTheDocument();
        expect(screen.queryByRole('heading', { name: 'Service not found' })).not.toBeInTheDocument();
    });

    it('hides the viewer action for a hidden agent service', async () => {
        vi.mocked(getAdminServices).mockResolvedValue({
            services: [{ ...service, is_visible: false }],
        });

        renderPage();

        expect(await screen.findByRole('heading', { name: 'LiteLLM' })).toBeInTheDocument();
        expect(screen.getByText('Hidden')).toBeInTheDocument();
        expect(screen.queryByRole('link', { name: 'Open service' })).not.toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Edit' })).toBeInTheDocument();
    });

    it('previews a hidden service under a clear admin banner', async () => {
        vi.mocked(getAdminServices).mockResolvedValue({
            services: [{ ...service, is_visible: false }],
        });

        renderPage('?tab=preview');

        expect(await screen.findByRole('heading', { name: 'LiteLLM' })).toBeInTheDocument();
        expect(screen.getByText('Admin preview')).toBeInTheDocument();
        expect(screen.getByText(/hidden from the Launchpad/)).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Preview' }))
            .toHaveAttribute('aria-current', 'page');
        expect(screen.getByText('Host agent')).toBeInTheDocument();
        expect(await screen.findByText('Up')).toBeInTheDocument();
        expect(refreshAdminServiceHealth).toHaveBeenCalledWith(8);
        expect(screen.queryByText('API key')).not.toBeInTheDocument();
        expect(getAdminLiteLlmDetails).not.toHaveBeenCalled();
    });

    it('keeps the hidden-entry preview off visible services', async () => {
        renderPage('?tab=preview');

        expect(await screen.findByRole('heading', { name: 'LiteLLM' })).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Overview' })).toHaveAttribute('aria-current', 'page');
        expect(screen.queryByRole('link', { name: 'Preview' })).not.toBeInTheDocument();
        expect(screen.queryByText('Admin preview')).not.toBeInTheDocument();
    });

    it('loads the gateway tab only when selected', async () => {
        const user = userEvent.setup();
        renderPage('?tab=gateway');

        expect(await screen.findByText('LiteLLM gateway')).toBeInTheDocument();
        expect(await screen.findByText('openai/qwen/qwen3.8-27b')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Open LiteLLM Admin UI' }))
            .toHaveAttribute('href', 'http://127.0.0.1:4000/ui');
        expect(getAdminLiteLlmDetails).toHaveBeenCalledWith(8);
        expect(getAdminLiteLlmModelMap).toHaveBeenCalledWith(8);
        expect(getAdminLmStudioModels).not.toHaveBeenCalled();
        expect(refreshAdminServiceHealth).not.toHaveBeenCalled();
        expect(navigateMock).not.toHaveBeenCalled();

        await user.click(screen.getByRole('button', { name: 'Recheck LiteLLM gateway' }));

        await waitFor(() => expect(getAdminLiteLlmDetails).toHaveBeenCalledTimes(2));
        await waitFor(() => expect(getAdminLiteLlmModelMap).toHaveBeenCalledTimes(2));
        expect(getAdminLmStudioModels).not.toHaveBeenCalled();
    });

    it('loads model inventory and routing coverage on the Models tab', async () => {
        renderPage('?tab=models');

        expect(await screen.findByText('LM Studio models')).toBeInTheDocument();
        expect((await screen.findAllByText('qwen/qwen3.8-27b')).length).toBeGreaterThan(0);
        expect(screen.getByText('Routing coverage')).toBeInTheDocument();
        expect(screen.getByTestId('routing-downloaded-routed')).toBeInTheDocument();
        expect(getAdminLmStudioModels).toHaveBeenCalledWith(8);
        expect(getAdminLiteLlmModelMap).toHaveBeenCalledWith(8);
        expect(getAdminLiteLlmDetails).not.toHaveBeenCalled();
        expect(refreshAdminServiceHealth).not.toHaveBeenCalled();
    });

    it('shows access keys only on the Access tab and fetches gateway models for the form', async () => {
        renderPage('?tab=access');

        expect(await screen.findByText('No access keys created by NuLaunchpad yet.')).toBeInTheDocument();
        expect(screen.getAllByText('Access keys').length).toBeGreaterThan(0);
        expect(getAdminLiteLlmKeys).toHaveBeenCalledWith(8);
        expect(getAdminLiteLlmDetails).toHaveBeenCalledWith(8);
        expect(modelTabNotLoaded()).toBe(true);
    });

    it('shows copyable connection details on the Connect tab', async () => {
        renderPage('?tab=connect');

        expect(await screen.findByText('Use with your app')).toBeInTheDocument();
        expect(screen.getByText('https://llm.example.test/v1/models')).toBeInTheDocument();
    });

    it('does not report missing gateway aliases on the Access tab while details load', async () => {
        vi.mocked(getAdminLiteLlmDetails).mockReturnValue(
            new Promise<Awaited<ReturnType<typeof getAdminLiteLlmDetails>>>(() => {})
        );

        renderPage('?tab=access');

        expect(await screen.findByText('No access keys created by NuLaunchpad yet.'))
            .toBeInTheDocument();
        expect(screen.queryByText(/Model aliases are unavailable/)).not.toBeInTheDocument();
        expect(screen.queryByText(/gateway reports no model aliases/)).not.toBeInTheDocument();
        expect(screen.queryByText(/gateway model list could not be read/)).not.toBeInTheDocument();
    });

    it('explains a failed gateway model list on the Access tab', async () => {
        vi.mocked(getAdminLiteLlmDetails).mockRejectedValue(
            new Error('Gateway details unavailable')
        );

        renderPage('?tab=access');

        expect(await screen.findByText('No access keys created by NuLaunchpad yet.'))
            .toBeInTheDocument();
        expect(screen.getByText(
            'The gateway model list could not be read, so new keys cannot be created yet.'
        )).toBeInTheDocument();
        expect(screen.queryByText(/Model aliases are unavailable/)).not.toBeInTheDocument();
    });

    it('opens a tab from the parsed search object the Panel passes to screens', async () => {
        renderPage({ tab: 'gateway' });

        expect(await screen.findByRole('heading', { name: 'LiteLLM' })).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Gateway' })).toHaveAttribute('aria-current', 'page');
        expect(await screen.findByText('LiteLLM gateway')).toBeInTheDocument();
    });

    it('falls back to Overview for an unknown tab and canonicalizes the URL', async () => {
        renderPage('?tab=unknown');

        expect(await screen.findByRole('heading', { name: 'LiteLLM' })).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Overview' })).toHaveAttribute('aria-current', 'page');
        expect(getAdminLiteLlmDetails).not.toHaveBeenCalled();
        await waitFor(() => expect(navigateMock).toHaveBeenCalledWith({
            extension: 'nulaunchpad',
            screen: 'admin-service',
            params: { service: '8' },
            search: { tab: 'overview' },
            replace: true,
        }));
    });

    it('canonicalizes a tab that is not available for this service', async () => {
        vi.mocked(getAdminServices).mockResolvedValue({
            services: [{
                ...service,
                kind: 'link',
                url: 'https://jellyfin.example.test',
                api_base_url: null,
                agent_service_id: null,
                health_enabled: false,
            }],
        });

        renderPage('?tab=gateway');

        expect(await screen.findByRole('heading', { name: 'LiteLLM' })).toBeInTheDocument();
        expect(screen.getByRole('heading', { name: 'Overview' })).toBeInTheDocument();
        expect(screen.queryByRole('link', { name: 'Gateway' })).not.toBeInTheDocument();
        await waitFor(() => expect(navigateMock).toHaveBeenCalledWith({
            extension: 'nulaunchpad',
            screen: 'admin-service',
            params: { service: '8' },
            search: { tab: 'overview' },
            replace: true,
        }));
    });

    it('removes the service from the page after confirmation and navigates back', async () => {
        const user = userEvent.setup();
        renderPage();

        await screen.findByRole('heading', { name: 'LiteLLM' });
        await user.click(screen.getByRole('button', { name: 'Delete LiteLLM' }));
        expect(screen.queryByText(/Revoke keys before/)).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'Remove' }));

        await waitFor(() => expect(deleteAdminService).toHaveBeenCalledWith(8));
        expect(navigateMock).toHaveBeenCalledWith({
            extension: 'nulaunchpad',
            screen: 'admin-links',
        });
    });

    it('warns before deleting a service with blocking keys and links to Access', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminServices).mockResolvedValue({
            services: [{ ...service, blocking_keys: { litellm: 2, access: 0 } }],
        });

        renderPage();

        await screen.findByRole('heading', { name: 'LiteLLM' });
        await user.click(screen.getByRole('button', { name: 'Delete LiteLLM' }));
        const dialog = screen.getByRole('dialog', { name: 'Remove this service?' });

        expect(within(dialog).getByText('Revoke keys before removing this service'))
            .toBeInTheDocument();
        expect(within(dialog).getByText(/2 active LiteLLM keys/)).toBeInTheDocument();
        expect(within(dialog).queryByText(/Expired access keys still block/))
            .not.toBeInTheDocument();

        const revokeLink = within(dialog).getByRole('link', {
            name: 'Revoke keys on the Access tab',
        });
        expect(revokeLink).toHaveAttribute('data-screen', 'admin-service');
        expect(revokeLink).toHaveAttribute('data-params', JSON.stringify({ service: '8' }));
        expect(revokeLink).toHaveAttribute('data-search', JSON.stringify({ tab: 'access' }));
    });

    it('waits for a deferred server list before showing a Pterodactyl server as unavailable', async () => {
        const server = makeServer();
        let resolveServers!: (value: Awaited<ReturnType<typeof getServers>>) => void;
        vi.mocked(getServers).mockReturnValue(new Promise((resolve) => {
            resolveServers = resolve;
        }));
        vi.mocked(getAdminServices).mockResolvedValue({
            services: [{
                ...service,
                kind: 'pterodactyl',
                api_base_url: null,
                agent_service_id: null,
                server_uuid: server.attributes.uuid,
            }],
        });

        renderPage();

        await waitFor(() => expect(getAdminServices).toHaveBeenCalledTimes(1));
        await act(async () => {});

        expect(screen.getByRole('status')).toBeInTheDocument();
        expect(screen.queryByRole('heading', { name: 'LiteLLM' })).not.toBeInTheDocument();
        expect(screen.queryByText(/no longer available to this account/)).not.toBeInTheDocument();

        await act(async () => {
            resolveServers([server]);
        });

        expect(await screen.findByRole('heading', { name: 'LiteLLM' })).toBeInTheDocument();
        expect(screen.getByText('node-1')).toBeInTheDocument();
        expect(screen.queryByText(/no longer available to this account/)).not.toBeInTheDocument();
    });

    it('shows a not-found page for an unknown service', async () => {
        vi.mocked(getAdminServices).mockResolvedValue({ services: [] });
        render(
            <QueryClientProvider client={new QueryClient()}>
                <AdminServiceScreen data={{ params: { service: '999' } }} />
            </QueryClientProvider>
        );

        expect(await screen.findByRole('heading', { name: 'Service not found' })).toBeInTheDocument();
    });
});

function modelTabNotLoaded(): boolean {
    return vi.mocked(getAdminLmStudioModels).mock.calls.length === 0;
}
