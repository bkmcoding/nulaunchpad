import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import AdminLinksScreen from '../src/client/screens/AdminLinksScreen';
import type { AdminService } from '../src/client/types';
import {
    createAdminService,
    deleteAdminService,
    getAdminLiteLlmDetails,
    getAdminServices,
    getAgentDiscovery,
    getAgentRuntime,
    getServers,
    refreshAdminServiceHealth,
    sendAgentAction,
    getAgentOperation,
    acknowledgeAgentOperation,
    updateAdminService,
} from '../src/client/api';

vi.mock('../src/client/api', () => ({
    getAdminServices: vi.fn(),
    getAdminLiteLlmDetails: vi.fn(),
    getAgentDiscovery: vi.fn(),
    getAgentRuntime: vi.fn(),
    getServers: vi.fn(),
    refreshAdminServiceHealth: vi.fn(),
    createAdminService: vi.fn(),
    updateAdminService: vi.fn(),
    deleteAdminService: vi.fn(),
    sendAgentAction: vi.fn(),
    getAgentOperation: vi.fn(),
    acknowledgeAgentOperation: vi.fn(),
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
};

const hiddenService: AdminService = {
    ...service,
    id: 9,
    label: 'Hidden Jellyfin',
    is_visible: false,
};

const agentService: AdminService = {
    id: 8,
    label: 'LiteLLM agent',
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
    vi.mocked(getAdminLiteLlmDetails).mockResolvedValue({
        checked_at: '2026-11-15T00:00:00Z',
        gateway: {
            state: 'up',
            http_status: 200,
            latency_ms: 12,
            message: null,
        },
        models: ['local-llm', 'local-tts'],
        admin_url: 'http://127.0.0.1:4000/ui',
    });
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
    vi.mocked(getAgentRuntime).mockResolvedValue({
        host: {
            available: true,
            enabled: true,
            api_version: '1.1',
            agent_version: '0.1.0',
            hostname: 'mac-mini',
            message: null,
            checked_at: '2026-11-15T00:00:00Z',
        },
        services: [],
    });
    vi.mocked(getServers).mockResolvedValue({ data: [] });
    vi.mocked(refreshAdminServiceHealth).mockResolvedValue({
        health: {},
        checked_at: '2026-11-15T00:00:00Z',
    });
    vi.mocked(createAdminService).mockResolvedValue(undefined);
    vi.mocked(updateAdminService).mockResolvedValue(undefined);
    vi.mocked(deleteAdminService).mockResolvedValue(undefined);
    vi.mocked(sendAgentAction).mockResolvedValue({
        id: 'operation-1',
        service_id: 8,
        action: 'stop',
        state: 'accepted',
        error_code: null,
        message: null,
        created_at: '2026-11-15T00:00:00Z',
        finished_at: null,
        acknowledged_at: null,
        can_acknowledge: false,
    });
    vi.mocked(getAgentOperation).mockResolvedValue({
        id: 'operation-1',
        service_id: 8,
        action: 'stop',
        state: 'noop',
        error_code: null,
        message: null,
        created_at: '2026-11-15T00:00:00Z',
        finished_at: '2026-11-15T00:01:00Z',
        acknowledged_at: null,
        can_acknowledge: false,
    });
    vi.mocked(acknowledgeAgentOperation).mockResolvedValue({
        id: 'operation-1',
        service_id: 8,
        action: 'stop',
        state: 'unknown',
        error_code: 'dispatch_outcome_unknown',
        message: 'The control outcome could not be determined.',
        created_at: '2026-11-15T00:00:00Z',
        finished_at: '2026-11-15T00:01:00Z',
        acknowledged_at: '2026-11-15T00:02:00Z',
        can_acknowledge: false,
    });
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
                api_base_url: null,
                api_auth_mode: 'none',
                api_key: null,
                clear_api_key: false,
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

    it('saves an optional application API base URL without a key', async () => {
        const user = userEvent.setup();
        renderScreen();

        await user.type(await screen.findByLabelText('Label'), 'LiteLLM');
        await user.type(screen.getByLabelText('URL'), 'http://litellm.test');
        expect(screen.getByText(/Controls the copy-ready handoff examples/)).toBeInTheDocument();
        await user.type(screen.getByLabelText('Application API base URL'), 'https://llm.example.test/v1');
        await user.selectOptions(
            screen.getByLabelText('API authentication'),
            'cloudflare_access_caddy_basic'
        );
        await user.click(screen.getByRole('button', { name: 'Add service' }));

        await waitFor(() => {
            expect(createAdminService).toHaveBeenCalledWith(expect.objectContaining({
                label: 'LiteLLM',
                api_base_url: 'https://llm.example.test/v1',
                api_auth_mode: 'cloudflare_access_caddy_basic',
            }));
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

    it('opens read-only details without entering edit mode', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminServices).mockResolvedValue({ services: [service] });
        renderScreen();

        await user.click(await screen.findByRole('button', { name: 'View details for Jellyfin' }));

        expect(screen.getByRole('dialog', { name: 'Jellyfin details' })).toBeInTheDocument();
        expect(screen.getByText('Read-only service metadata, health, and agent state.')).toBeInTheDocument();
        expect(screen.getByLabelText('Label')).toHaveValue('');
        expect(screen.getAllByText('API key').length).toBeGreaterThan(1);
        expect(screen.getByText('••••••••')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Edit Jellyfin' })).toBeInTheDocument();
    });

    it('creates a service with an encrypted API key and clears the input', async () => {
        const user = userEvent.setup();
        renderScreen();

        await user.type(await screen.findByLabelText('Label'), 'LiteLLM');
        await user.type(screen.getByLabelText('URL'), 'http://litellm.test');
        await user.type(screen.getByLabelText('API key'), 'sk-live-secret-value');
        await user.click(screen.getByRole('button', { name: 'Add service' }));

        await waitFor(() => {
            expect(createAdminService).toHaveBeenCalledWith(expect.objectContaining({
                label: 'LiteLLM',
                api_key: 'sk-live-secret-value',
                clear_api_key: false,
            }));
        });
        await waitFor(() => expect(screen.getByLabelText('API key')).toHaveValue(''));
        expect(document.body.textContent).not.toContain('sk-live-secret-value');
    });

    it('keeps a stored key when editing without a replacement and can remove it', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminServices).mockResolvedValue({ services: [service] });
        renderScreen();

        await user.click(await screen.findByRole('button', { name: 'Edit Jellyfin' }));

        expect(screen.getByLabelText('API key')).toHaveValue('');
        expect(screen.getByText(/A key is stored as ••••••••/)).toBeInTheDocument();

        await user.click(screen.getByRole('checkbox', { name: /Remove stored API key/ }));
        await user.click(screen.getByRole('button', { name: 'Save changes' }));

        await waitFor(() => {
            expect(updateAdminService).toHaveBeenCalledWith(
                7,
                expect.objectContaining({
                    api_key: null,
                    clear_api_key: true,
                })
            );
        });
    });

    it('replaces a stored key when a new value is entered', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminServices).mockResolvedValue({ services: [service] });
        renderScreen();

        await user.click(await screen.findByRole('button', { name: 'Edit Jellyfin' }));
        await user.type(screen.getByLabelText('API key'), 'sk-new-value');
        await user.click(screen.getByRole('button', { name: 'Save changes' }));

        await waitFor(() => {
            expect(updateAdminService).toHaveBeenCalledWith(
                7,
                expect.objectContaining({
                    api_key: 'sk-new-value',
                    clear_api_key: false,
                })
            );
        });
    });

    it('loads live health for the selected link in details', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminServices).mockResolvedValue({ services: [service] });
        vi.mocked(refreshAdminServiceHealth).mockResolvedValue({
            health: {
                '7': {
                    state: 'up',
                    http_status: 200,
                    latency_ms: 14,
                    checked_at: '2026-11-15T00:00:00Z',
                    message: null,
                },
            },
            checked_at: '2026-11-15T00:00:00Z',
        });
        renderScreen();

        await user.click(await screen.findByRole('button', { name: 'View details for Jellyfin' }));

        expect(await screen.findByText('Up')).toBeInTheDocument();
        expect(screen.getByText('HTTP 200 · 14 ms')).toBeInTheDocument();
        expect(refreshAdminServiceHealth).toHaveBeenCalledWith(7);
    });

    it('loads health for a hidden link in details', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminServices).mockResolvedValue({ services: [hiddenService] });
        vi.mocked(refreshAdminServiceHealth).mockResolvedValue({
            health: {
                '9': {
                    state: 'up',
                    http_status: 200,
                    latency_ms: 18,
                    checked_at: '2026-11-15T00:00:00Z',
                    message: null,
                },
            },
            checked_at: '2026-11-15T00:00:00Z',
        });
        renderScreen();

        await user.click(await screen.findByRole('button', { name: 'View details for Hidden Jellyfin' }));

        expect(await screen.findByText('Up')).toBeInTheDocument();
        expect(screen.getByText('HTTP 200 · 18 ms')).toBeInTheDocument();
        expect(refreshAdminServiceHealth).toHaveBeenCalledWith(9);
    });

    it('shows the health error diagnostic when the selected refresh fails', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminServices).mockResolvedValue({ services: [service] });
        vi.mocked(refreshAdminServiceHealth).mockRejectedValue(
            new Error('The selected service probe timed out.')
        );
        renderScreen();

        await user.click(await screen.findByRole('button', { name: 'View details for Jellyfin' }));

        expect(
            (await screen.findAllByText(
                'Health check unavailable: The selected service probe timed out.'
            )).length
        ).toBeGreaterThan(0);
        expect(screen.getByText('Error')).toBeInTheDocument();
        expect(screen.queryByText('A health result has not arrived yet.')).not.toBeInTheDocument();
    });

    it('shows an unavailable result when the health response has no selected result', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminServices).mockResolvedValue({ services: [service] });
        vi.mocked(refreshAdminServiceHealth).mockResolvedValue({
            health: {},
            checked_at: '2026-11-15T00:00:00Z',
        });
        renderScreen();

        await user.click(await screen.findByRole('button', { name: 'View details for Jellyfin' }));

        expect(
            (await screen.findAllByText(
                'Health check unavailable: no result was returned for this service.'
            )).length
        ).toBeGreaterThan(0);
        expect(screen.getByText('Unavailable')).toBeInTheDocument();
        expect(screen.queryByText('A health result has not arrived yet.')).not.toBeInTheDocument();
    });

    it('loads agent runtime state and health in details', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminServices).mockResolvedValue({ services: [agentService] });
        vi.mocked(getAgentRuntime).mockResolvedValue({
            host: {
                available: true,
                enabled: true,
                api_version: '1.1',
                agent_version: '0.1.0',
                hostname: 'mac-mini',
                message: null,
                checked_at: '2026-11-15T00:00:00Z',
            },
            services: [{
                id: 8,
                health_enabled: true,
                agent_state: 'running',
                agent_actions: ['health', 'start', 'stop'],
                can_control: true,
                control_unavailable_reason: null,
                agent_operation: null,
                last_health: {
                    state: 'down',
                    http_status: null,
                    latency_ms: null,
                    checked_at: '2026-11-15T00:00:00Z',
                    message: 'Previous check failed.',
                },
            }],
        });
        vi.mocked(refreshAdminServiceHealth).mockResolvedValue({
            health: {
                '8': {
                    state: 'up',
                    http_status: 200,
                    latency_ms: 9,
                    checked_at: '2026-11-15T00:01:00Z',
                    message: null,
                },
            },
            checked_at: '2026-11-15T00:01:00Z',
        });
        renderScreen();

        await user.click(await screen.findByRole('button', { name: 'Manage LiteLLM agent' }));

        expect((await screen.findAllByText('Running')).length).toBeGreaterThan(0);
        expect((await screen.findAllByText('Up')).length).toBeGreaterThan(0);
        expect(screen.getByText('health, start, stop')).toBeInTheDocument();
        expect(getAgentRuntime).toHaveBeenCalled();
        expect(refreshAdminServiceHealth).toHaveBeenCalledWith(8);
    });

    it('labels a terminal operation that agrees with the current state as the last action', async () => {
        vi.mocked(getAdminServices).mockResolvedValue({ services: [agentService] });
        vi.mocked(getAgentRuntime).mockResolvedValue({
            host: {
                available: true,
                enabled: true,
                api_version: '1.1',
                agent_version: '0.1.0',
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
        expect(await screen.findByText('Last action: Started')).toBeInTheDocument();
    });

    it('hides a terminal operation that conflicts with the current agent state', async () => {
        vi.mocked(getAdminServices).mockResolvedValue({ services: [agentService] });
        vi.mocked(getAgentRuntime).mockResolvedValue({
            host: {
                available: true,
                enabled: true,
                api_version: '1.1',
                agent_version: '0.1.0',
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
                can_control: true,
                control_unavailable_reason: null,
                agent_operation: {
                    id: 'operation-1',
                    service_id: 8,
                    action: 'stop',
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
        expect(screen.queryByText('Stopped')).not.toBeInTheDocument();
        expect(screen.queryByText('Last action: Stopped')).not.toBeInTheDocument();
    });

    it('shows disabled start and dispatches a confirmed stop from admin details', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminServices).mockResolvedValue({ services: [agentService] });
        vi.mocked(getAgentRuntime).mockResolvedValue({
            host: {
                available: true,
                enabled: true,
                api_version: '1.1',
                agent_version: '0.1.0',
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
                can_control: true,
                control_unavailable_reason: null,
                agent_operation: null,
            }],
        });
        renderScreen();

        await user.click(await screen.findByRole('button', { name: 'Manage LiteLLM agent' }));

        expect(screen.getByRole('button', { name: /^start$/i })).toBeDisabled();
        expect(screen.getByText('Already running.')).toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: /^stop$/i }));
        expect(screen.getByRole('dialog', { name: 'Stop this LaunchAgent?' })).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'Stop service' }));

        await waitFor(() => expect(sendAgentAction).toHaveBeenCalledWith(8, 'stop'));
    });

    it('shows read-only LiteLLM aliases, readiness, and the admin UI link', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminServices).mockResolvedValue({ services: [agentService] });
        renderScreen();

        await user.click(await screen.findByRole('button', { name: 'Manage LiteLLM agent' }));

        expect(await screen.findByText('LiteLLM gateway')).toBeInTheDocument();
        expect(screen.getByText('local-llm')).toBeInTheDocument();
        expect(screen.getByText('local-tts')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Open LiteLLM Admin UI' }))
            .toHaveAttribute('href', 'http://127.0.0.1:4000/ui');
        expect(getAdminLiteLlmDetails).toHaveBeenCalledWith(8);
        expect(document.body.textContent).not.toContain('sk-');
    });

    it('refetches LiteLLM details from the open dialog', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminServices).mockResolvedValue({ services: [agentService] });
        renderScreen();

        await user.click(await screen.findByRole('button', { name: 'Manage LiteLLM agent' }));
        await screen.findByText('LiteLLM gateway');

        await user.click(screen.getByRole('button', { name: 'Recheck LiteLLM gateway' }));

        await waitFor(() => expect(getAdminLiteLlmDetails).toHaveBeenCalledTimes(2));
        expect(getAdminLiteLlmDetails).toHaveBeenNthCalledWith(2, 8);
        expect(screen.getByRole('dialog', { name: 'LiteLLM agent details' })).toBeInTheDocument();
    });

    it('disables the LiteLLM recheck while the request is in flight', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminServices).mockResolvedValue({ services: [agentService] });

        let finish!: (details: Awaited<ReturnType<typeof getAdminLiteLlmDetails>>) => void;
        vi.mocked(getAdminLiteLlmDetails)
            .mockResolvedValueOnce({
                checked_at: '2026-11-15T00:00:00Z',
                gateway: { state: 'up', http_status: 200, latency_ms: 12, message: null },
                models: ['local-llm'],
                admin_url: null,
            })
            .mockImplementationOnce(() => new Promise((resolve) => {
                finish = resolve;
            }));

        renderScreen();

        await user.click(await screen.findByRole('button', { name: 'Manage LiteLLM agent' }));
        await screen.findByText('local-llm');

        await user.click(screen.getByRole('button', { name: 'Recheck LiteLLM gateway' }));

        await waitFor(() => expect(
            screen.getByRole('button', { name: 'Recheck LiteLLM gateway' })
        ).toBeDisabled());

        finish({
            checked_at: '2026-11-15T00:01:00Z',
            gateway: { state: 'up', http_status: 200, latency_ms: 8, message: null },
            models: ['local-llm', 'local-tts'],
            admin_url: null,
        });

        await waitFor(() => expect(
            screen.getByRole('button', { name: 'Recheck LiteLLM gateway' })
        ).toBeEnabled());
        expect(screen.getByText('local-tts')).toBeInTheDocument();
    });

    it('keeps the last LiteLLM result when a recheck fails', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminServices).mockResolvedValue({ services: [agentService] });
        vi.mocked(getAdminLiteLlmDetails)
            .mockResolvedValueOnce({
                checked_at: '2026-11-15T00:00:00Z',
                gateway: { state: 'up', http_status: 200, latency_ms: 12, message: null },
                models: ['local-llm'],
                admin_url: null,
            })
            .mockRejectedValueOnce(new Error('Gateway unreachable'));

        renderScreen();

        await user.click(await screen.findByRole('button', { name: 'Manage LiteLLM agent' }));
        await screen.findByText('local-llm');

        await user.click(screen.getByRole('button', { name: 'Recheck LiteLLM gateway' }));

        expect(await screen.findByText(/Recheck failed: Gateway unreachable/)).toBeInTheDocument();
        expect(screen.getByText('local-llm')).toBeInTheDocument();
        expect(screen.getByText(/showing the previous result from/i)).toBeInTheDocument();
    });

    it('does not request LiteLLM details for a non-LiteLLM service', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminServices).mockResolvedValue({ services: [service] });
        renderScreen();

        await user.click(await screen.findByRole('button', { name: 'View details for Jellyfin' }));

        expect(screen.getByText('Jellyfin details')).toBeInTheDocument();
        expect(getAdminLiteLlmDetails).not.toHaveBeenCalled();
    });

    it('explains when the host agent is unavailable instead of hiding the service', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminServices).mockResolvedValue({ services: [agentService] });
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
            services: [{
                id: 8,
                health_enabled: true,
                last_health: null,
                agent_state: 'unknown',
                agent_actions: ['health', 'start', 'stop'],
                can_control: false,
                control_unavailable_reason: 'agent_unavailable',
                agent_operation: null,
            }],
        });
        renderScreen();

        expect(await screen.findByText('Host agent unavailable')).toBeInTheDocument();
        expect(screen.getByText(/The host agent could not be reached/)).toBeInTheDocument();

        await user.click(await screen.findByRole('button', { name: 'Manage LiteLLM agent' }));

        expect(screen.getAllByText('The host agent is unavailable.').length).toBeGreaterThan(0);
        expect(screen.queryByRole('button', { name: /start|stop/i })).not.toBeInTheDocument();
    });

    it('shows a neutral note instead of a warning when the host agent is disabled', async () => {
        vi.mocked(getAdminServices).mockResolvedValue({ services: [agentService] });
        vi.mocked(getAgentRuntime).mockResolvedValue({
            host: {
                available: false,
                enabled: false,
                api_version: null,
                agent_version: null,
                hostname: null,
                message: 'The host agent is disabled.',
                checked_at: '2026-11-15T00:00:00Z',
            },
            services: [{
                id: 8,
                health_enabled: true,
                last_health: null,
                agent_state: 'unknown',
                agent_actions: ['health', 'start', 'stop'],
                can_control: false,
                control_unavailable_reason: 'agent_unavailable',
                agent_operation: null,
            }],
        });
        renderScreen();

        expect(await screen.findByText(/Agent entries stay read-only/)).toBeInTheDocument();
        expect(screen.queryByText('Host agent unavailable')).not.toBeInTheDocument();
    });

    it('warns when the host agent is enabled but unconfigured', async () => {
        vi.mocked(getAdminServices).mockResolvedValue({ services: [agentService] });
        vi.mocked(getAgentRuntime).mockResolvedValue({
            host: {
                available: false,
                enabled: true,
                api_version: null,
                agent_version: null,
                hostname: null,
                message: 'Set the host agent HTTPS origin in the extension settings.',
                checked_at: '2026-11-15T00:00:00Z',
            },
            services: [{
                id: 8,
                health_enabled: true,
                last_health: null,
                agent_state: 'unknown',
                agent_actions: ['health', 'start', 'stop'],
                can_control: false,
                control_unavailable_reason: 'agent_unavailable',
                agent_operation: null,
            }],
        });
        renderScreen();

        expect(await screen.findByText('Host agent unavailable')).toBeInTheDocument();
        expect(screen.getByText(/Set the host agent HTTPS origin/)).toBeInTheDocument();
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
