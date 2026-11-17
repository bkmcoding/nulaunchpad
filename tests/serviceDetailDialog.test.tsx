import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { ServiceDetailDialog } from '../src/client/components/ServiceDetailDialog';
import type { LaunchpadService, LiteLlmDetailsResponse } from '../src/client/types';
import { makeServer } from './helpers';

const link: LaunchpadService = {
    id: 1,
    label: 'Jellyfin',
    kind: 'link',
    url: 'https://user:secret@jellyfin.test/app?token=secret#frag',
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
    api_base_url: 'https://llm.example.test',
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

const securedAgent: LaunchpadService = {
    ...agent,
    api_base_url: 'https://llm.bkmcoding.com/v1',
    api_auth_mode: 'cloudflare_access_caddy_basic',
};

const liteLlm: LiteLlmDetailsResponse = {
    checked_at: '2026-11-15T00:00:00Z',
    gateway: {
        state: 'up',
        http_status: 200,
        latency_ms: 12,
        message: null,
    },
    models: ['local-llm', 'local-tts'],
    admin_url: 'http://127.0.0.1:4000/ui',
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

function renderDialog(element: ReactElement) {
    return render(
        <QueryClientProvider
            client={new QueryClient({
                defaultOptions: {
                    queries: { retry: false },
                    mutations: { retry: false },
                },
            })}
        >
            {element}
        </QueryClientProvider>
    );
}

describe('ServiceDetailDialog', () => {
    beforeEach(() => {
        Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: {
                writeText: vi.fn().mockResolvedValue(undefined),
            },
        });
    });

    it('shows sanitized metadata and health without exposing URL credentials or query values', () => {
        renderDialog(
            <ServiceDetailDialog
                service={link}
                health={{
                    state: 'up',
                    http_status: 200,
                    latency_ms: 24,
                    checked_at: '2026-11-15T00:00:00Z',
                    message: null,
                }}
                onClose={vi.fn()}
            />
        );

        expect(screen.getByRole('dialog', { name: 'Jellyfin details' })).toBeInTheDocument();
        expect(screen.getByText('Jellyfin')).toBeInTheDocument();
        expect(screen.getByText('https://jellyfin.test/app')).toBeInTheDocument();
        expect(screen.getByText('Up')).toBeInTheDocument();
        expect(screen.getByText('HTTP status')).toBeInTheDocument();
        expect(screen.getByText('200')).toBeInTheDocument();
        expect(screen.getByText('24 ms')).toBeInTheDocument();
        expect(document.body.textContent).not.toContain('secret');
        expect(document.body.textContent).not.toContain('token=');
        expect(screen.queryByText('LiteLLM gateway')).not.toBeInTheDocument();
    });

    it('shows only the administrator-provided API key mask', () => {
        renderDialog(
            <ServiceDetailDialog
                service={agent}
                apiKeyMasked="••••••••"
                health={undefined}
                onClose={vi.fn()}
            />
        );

        expect(screen.getByText('API key')).toBeInTheDocument();
        expect(screen.getByText('••••••••')).toBeInTheDocument();
        expect(document.body.textContent).not.toContain('sk-live-secret');
    });

    it('shows agent metadata and the latest operation without control actions', () => {
        renderDialog(
            <ServiceDetailDialog
                service={{
                    ...agent,
                    agent_state: 'error',
                    agent_operation: {
                        id: 'operation-1',
                        service_id: 2,
                        action: 'start',
                        state: 'failed',
                        error_code: 'start_failed',
                        message: 'The LaunchAgent could not be started.',
                        created_at: '2026-11-15T00:00:00Z',
                        finished_at: '2026-11-15T00:01:00Z',
                        acknowledged_at: null,
                        can_acknowledge: false,
                    },
                }}
                health={undefined}
                onClose={vi.fn()}
            />
        );

        expect(screen.getAllByText('litellm').length).toBeGreaterThan(0);
        expect(screen.getByText('Error')).toBeInTheDocument();
        expect(screen.queryByText('Root-admin control available')).not.toBeInTheDocument();
        expect(screen.getAllByText('Read-only host agent').length).toBeGreaterThan(0);
        expect(screen.getByText('Start failed')).toBeInTheDocument();
        expect(screen.getByText('The LaunchAgent could not be started.')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /start|stop/i })).not.toBeInTheDocument();
    });

    it('shows read-only LiteLLM aliases, readiness, and the admin UI link', () => {
        renderDialog(
            <ServiceDetailDialog
                service={agent}
                health={undefined}
                liteLlm={liteLlm}
                onClose={vi.fn()}
            />
        );

        expect(screen.getByText('LiteLLM gateway')).toBeInTheDocument();
        expect(screen.getByText('Up')).toBeInTheDocument();
        expect(screen.getByText('local-llm')).toBeInTheDocument();
        expect(screen.getByText('local-tts')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: 'Open LiteLLM Admin UI' }))
            .toHaveAttribute('href', 'http://127.0.0.1:4000/ui');
    });

    it('refreshes LiteLLM details from the section action without closing the dialog', async () => {
        const user = userEvent.setup();
        const refresh = vi.fn();

        renderDialog(
            <ServiceDetailDialog
                service={agent}
                health={undefined}
                liteLlm={liteLlm}
                onLiteLlmRefresh={refresh}
                onClose={vi.fn()}
            />
        );

        await user.click(screen.getByRole('button', { name: 'Recheck LiteLLM gateway' }));

        expect(refresh).toHaveBeenCalledTimes(1);
        expect(screen.getByRole('dialog', { name: 'LiteLLM details' })).toBeInTheDocument();
    });

    it('marks the LiteLLM refresh action busy while a recheck is in flight', () => {
        renderDialog(
            <ServiceDetailDialog
                service={agent}
                health={undefined}
                liteLlm={liteLlm}
                liteLlmRefreshing
                onLiteLlmRefresh={vi.fn()}
                onClose={vi.fn()}
            />
        );

        expect(screen.getByRole('button', { name: 'Recheck LiteLLM gateway' })).toBeDisabled();
        expect(screen.getByText('local-llm')).toBeInTheDocument();
    });

    it('keeps the last LiteLLM result visible when a recheck fails', () => {
        renderDialog(
            <ServiceDetailDialog
                service={agent}
                health={undefined}
                liteLlm={liteLlm}
                liteLlmError="Gateway unreachable"
                onLiteLlmRefresh={vi.fn()}
                onClose={vi.fn()}
            />
        );

        expect(screen.getByText(/Recheck failed: Gateway unreachable/)).toBeInTheDocument();
        expect(screen.getByText(/showing the previous result from/i)).toBeInTheDocument();
        expect(screen.getByText('local-llm')).toBeInTheDocument();
        expect(screen.getByText('local-tts')).toBeInTheDocument();
        expect(screen.getByText('Up')).toBeInTheDocument();
    });

    it('explains missing LiteLLM server configuration and keys without exposing a secret', () => {
        renderDialog(
            <ServiceDetailDialog
                service={agent}
                health={undefined}
                liteLlm={{
                    ...liteLlm,
                    gateway: {
                        state: 'unknown',
                        http_status: null,
                        latency_ms: null,
                        message: 'Set the LiteLLM server URL in the extension settings.',
                    },
                    models: [],
                    admin_url: null,
                }}
                onClose={vi.fn()}
            />
        );

        expect(screen.getByText(/Set the LiteLLM server URL/)).toBeInTheDocument();
        expect(screen.queryByText('local-llm')).not.toBeInTheDocument();
        expect(document.body.textContent).not.toContain('sk-');
    });

    it('shows a missing-key hint when the LiteLLM section is configured without a stored key', () => {
        renderDialog(
            <ServiceDetailDialog
                service={agent}
                health={undefined}
                liteLlm={{
                    ...liteLlm,
                    gateway: {
                        state: 'unknown',
                        http_status: null,
                        latency_ms: null,
                        message: 'Store a LiteLLM API key for this service in Manage links.',
                    },
                    models: [],
                }}
                onClose={vi.fn()}
            />
        );

        expect(screen.getByText(/Store a LiteLLM API key/)).toBeInTheDocument();
        expect(screen.queryByText('local-llm')).not.toBeInTheDocument();
    });

    it('shows explicit start and stop controls for a controllable agent', () => {
        renderDialog(
            <ServiceDetailDialog
                service={{
                    ...agent,
                    can_control: true,
                    control_unavailable_reason: null,
                }}
                health={undefined}
                onClose={vi.fn()}
            />
        );

        expect(screen.getByText('Control available')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /^start$/i })).toBeDisabled();
        expect(screen.getByRole('button', { name: /^stop$/i })).toBeEnabled();
        expect(screen.getByText('Already running.')).toBeInTheDocument();
    });

    it('renders copyable OpenAI-compatible endpoints and never includes a real key', async () => {
        const user = userEvent.setup();
        const writeText = vi.fn().mockResolvedValue(undefined);
        Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: { writeText },
        });

        renderDialog(
            <ServiceDetailDialog
                service={securedAgent}
                health={{
                    state: 'up',
                    http_status: 200,
                    latency_ms: 10,
                    checked_at: '2026-11-15T00:00:00Z',
                    message: null,
                }}
                onClose={vi.fn()}
            />
        );

        expect(screen.getByText('Use with your app')).toBeInTheDocument();
        expect(screen.getAllByText('https://llm.bkmcoding.com/v1').length).toBeGreaterThan(0);
        expect(screen.getAllByText('https://llm.bkmcoding.com/v1/models').length).toBeGreaterThan(0);
        expect(screen.getAllByText('https://llm.bkmcoding.com/v1/chat/completions').length).toBeGreaterThan(0);
        expect(screen.getAllByText(/CF_ACCESS_CLIENT_ID/).length).toBeGreaterThan(0);
        expect(screen.getAllByText(/GATEWAY_CLIENT_ID/).length).toBeGreaterThan(0);
        expect(screen.getAllByText(/CF-Access-Client-Id: \$CF_ACCESS_CLIENT_ID/).length).toBeGreaterThan(0);
        expect(screen.getAllByText(/Authorization: Basic/).length).toBeGreaterThan(0);
        expect(document.body.textContent).not.toContain('Authorization: Bearer');
        expect(document.body.textContent).not.toContain('OPENAI_API_KEY');
        expect(document.body.textContent).not.toContain('sk-');

        await user.click(screen.getByRole('button', { name: 'Copy OPENAI_BASE_URL' }));

        expect(writeText).toHaveBeenCalledWith('https://llm.bkmcoding.com/v1');
        expect(screen.getByText('Copied')).toBeInTheDocument();
    });

    it('does not apply the gateway auth guidance to unrelated API base URLs', () => {
        renderDialog(
            <ServiceDetailDialog
                service={agent}
                health={undefined}
                onClose={vi.fn()}
            />
        );

        expect(screen.getByText('Use with your app')).toBeInTheDocument();
        expect(screen.getAllByText('https://llm.example.test/v1/models').length).toBeGreaterThan(0);
        expect(screen.getByText(/authentication required by your deployment/)).toBeInTheDocument();
        expect(screen.queryByText(/CF-Access-Client/)).not.toBeInTheDocument();
        expect(screen.queryByText(/CF_ACCESS_CLIENT_ID/)).not.toBeInTheDocument();
        expect(screen.queryByText(/Authorization: Basic/)).not.toBeInTheDocument();
    });

    it('does not infer gateway auth from the current host name when the mode is generic', () => {
        renderDialog(
            <ServiceDetailDialog
                service={{ ...securedAgent, api_auth_mode: 'none' }}
                health={undefined}
                onClose={vi.fn()}
            />
        );

        expect(screen.getAllByText('https://llm.bkmcoding.com/v1/models').length).toBeGreaterThan(0);
        expect(screen.getByText(/authentication required by your deployment/)).toBeInTheDocument();
        expect(screen.queryByText(/CF-Access-Client/)).not.toBeInTheDocument();
        expect(screen.queryByText(/Authorization: Basic/)).not.toBeInTheDocument();
    });

    it('applies the configured gateway guidance to another API base URL', () => {
        renderDialog(
            <ServiceDetailDialog
                service={{
                    ...agent,
                    api_base_url: 'https://gateway.example.test/v1',
                    api_auth_mode: 'cloudflare_access_caddy_basic',
                }}
                health={undefined}
                onClose={vi.fn()}
            />
        );

        expect(screen.getAllByText('https://gateway.example.test/v1/models').length).toBeGreaterThan(0);
        expect(screen.getAllByText(/CF-Access-Client-Id: \$CF_ACCESS_CLIENT_ID/).length).toBeGreaterThan(0);
        expect(screen.getAllByText(/Authorization: Basic/).length).toBeGreaterThan(0);
    });

    it('copies the two-layer auth example without a key', async () => {
        const user = userEvent.setup();
        const writeText = vi.fn().mockResolvedValue(undefined);
        Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: { writeText },
        });

        renderDialog(
            <ServiceDetailDialog
                service={securedAgent}
                health={undefined}
                onClose={vi.fn()}
            />
        );

        await user.click(screen.getByRole('button', { name: 'Copy Authentication headers snippet' }));

        expect(writeText).toHaveBeenCalledWith(expect.stringContaining(
            'CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID'
        ));
        expect(writeText).toHaveBeenCalledWith(expect.stringContaining('Authorization: Basic'));
        expect(writeText).not.toHaveBeenCalledWith(expect.stringContaining('Bearer'));
        expect(writeText).not.toHaveBeenCalledWith(expect.stringContaining('sk-'));
    });

    it('shows server metadata and resources for a Pterodactyl service', () => {
        renderDialog(
            <ServiceDetailDialog
                service={serverService}
                server={server}
                onClose={vi.fn()}
            />
        );

        expect(screen.getAllByText('Valheim').length).toBeGreaterThan(0);
        expect(screen.getByText('node-1')).toBeInTheDocument();
        expect(screen.getByText('abc12345')).toBeInTheDocument();
        expect(screen.getByText('Running')).toBeInTheDocument();
        expect(screen.getByText('512 MiB')).toBeInTheDocument();
    });

    it('shows an admin setup hint for a service without an application base URL', () => {
        renderDialog(
            <ServiceDetailDialog
                service={{ ...agent, api_base_url: null }}
                health={undefined}
                onClose={vi.fn()}
            />
        );

        expect(screen.getByText(/Add an Application API base URL in Manage links/)).toBeInTheDocument();
        expect(screen.queryByText('Use with your app')).not.toBeInTheDocument();
    });
});
