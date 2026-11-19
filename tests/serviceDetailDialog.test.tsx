import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import { ServiceDetailDialog } from '../src/client/components/ServiceDetailDialog';
import type { AccessKey, LaunchpadService, LiteLlmAccessKey, LiteLlmDetailsResponse } from '../src/client/types';
import {
    createAdminAccessKey,
    createAdminLiteLlmKey,
    getAdminAccessKeys,
    getAdminLiteLlmKeys,
    getAdminLiteLlmModelMap,
    revokeAdminAccessKey,
    revokeAdminLiteLlmKey,
} from '../src/client/api';
import { makeServer } from './helpers';

vi.mock('../src/client/api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../src/client/api')>();

    return {
        ...actual,
        getAdminLiteLlmKeys: vi.fn(),
        getAdminLiteLlmModelMap: vi.fn(),
        createAdminLiteLlmKey: vi.fn(),
        revokeAdminLiteLlmKey: vi.fn(),
        getAdminAccessKeys: vi.fn(),
        createAdminAccessKey: vi.fn(),
        revokeAdminAccessKey: vi.fn(),
    };
});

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

const comfyAgent: LaunchpadService = {
    ...agent,
    id: 4,
    label: 'ComfyUI',
    agent_service_id: 'comfyui',
    api_base_url: 'https://comfy.example.test',
    api_auth_mode: 'cloudflare_access_caddy_basic',
};

const cloudflareKey: AccessKey = {
    id: 1,
    provider: 'cloudflare_access',
    label: 'Living room',
    client_id: 'created-client.access',
    expires_at: null,
    created_at: '2026-11-18T00:00:00Z',
    created_by: 1,
    revoked_at: null,
    status: 'active',
};

const expiredCloudflareKey: AccessKey = {
    ...cloudflareKey,
    id: 2,
    label: 'Old tablet',
    expires_at: '2020-01-01T00:00:00Z',
    status: 'expired',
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

const accessKey: LiteLlmAccessKey = {
    id: 1,
    alias: 'nulaunchpad-2-local-chat-1234abcd',
    label: 'Local chat',
    models: ['local-llm'],
    max_budget: 5,
    duration: '30d',
    expires_at: '2026-12-17T00:00:00Z',
    created_at: '2026-11-17T00:00:00Z',
    created_by: 1,
    revoked_at: null,
    status: 'active',
};

const server = makeServer();
const initialInnerWidth = window.innerWidth;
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

function expectOnlyCodeBlocksAreHorizontalScrollers(dialog: HTMLElement) {
    const horizontalScrollers = Array.from(
        dialog.querySelectorAll<HTMLElement>(
            '[class*="overflow-x-auto"], [class*="overflow-x-scroll"]'
        )
    );
    expect(horizontalScrollers.length).toBeGreaterThan(0);

    for (const element of horizontalScrollers) {
        expect(element.tagName).toBe('PRE');
        expect(element).toHaveClass('nlp:overflow-x-auto', 'nlp:min-w-0', 'nlp:max-w-full');
    }
}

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
    afterEach(() => {
        Object.defineProperty(window, 'innerWidth', {
            configurable: true,
            value: initialInnerWidth,
        });
    });

    beforeEach(() => {
        vi.mocked(getAdminLiteLlmKeys).mockResolvedValue({
            keys: [],
            management: { configured: true, ready: true, message: null },
        });
        vi.mocked(getAdminLiteLlmModelMap).mockResolvedValue({ message: null, models: [] });
        vi.mocked(createAdminLiteLlmKey).mockResolvedValue({
            key: 'sk-test-onetime',
            access_key: accessKey,
        });
        vi.mocked(revokeAdminLiteLlmKey).mockResolvedValue(undefined);
        vi.mocked(getAdminAccessKeys).mockResolvedValue({
            keys: [],
            provider: { id: 'cloudflare_access', configured: true, ready: true, message: null },
        });
        vi.mocked(createAdminAccessKey).mockResolvedValue({
            credentials: {
                client_id: 'created-client.access',
                client_secret: 'created-secret-once',
            },
            access_key: cloudflareKey,
        });
        vi.mocked(revokeAdminAccessKey).mockResolvedValue(undefined);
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
        expect(screen.queryByText('Access keys')).not.toBeInTheDocument();
    });

    it('focuses the dialog title and starts the dialog at the top', async () => {
        renderDialog(
            <ServiceDetailDialog
                service={comfyAgent}
                health={undefined}
                onClose={vi.fn()}
            />
        );

        const dialog = screen.getByRole('dialog', { name: 'ComfyUI details' });
        const title = within(dialog).getByRole('heading', { name: 'ComfyUI details' });
        const body = within(dialog).getByTestId('dialog-scroll-body');
        body.scrollTop = 180;
        dialog.scrollTop = 120;

        await waitFor(() => expect(title).toHaveFocus());
        await waitFor(() => expect(body.scrollTop).toBe(0));

        expect(dialog.scrollTop).toBe(0);
        expect(title).toHaveAttribute('tabindex', '-1');
        expect(screen.getByRole('heading', { name: 'ComfyUI' })).not.toHaveFocus();
    });

    it.each([320, 390])(
        'keeps the content constrained and code blocks as the only horizontal scrollers at %ipx',
        (width) => {
            Object.defineProperty(window, 'innerWidth', {
                configurable: true,
                value: width,
            });

            renderDialog(
                <ServiceDetailDialog
                    service={securedAgent}
                    health={undefined}
                    onClose={vi.fn()}
                />
            );

            const dialog = screen.getByRole('dialog', { name: 'LiteLLM details' });
            const content = within(dialog).getByTestId('service-detail-content');
            expect(content).toHaveClass(
                'nlp:grid-cols-1',
                'nlp:w-full',
                'nlp:min-w-0',
                'nlp:max-w-full'
            );

            expectOnlyCodeBlocksAreHorizontalScrollers(dialog);
        }
    );

    it.each([320, 390])(
        'keeps LiteLLM access-key setup code blocks contained at %ipx',
        async (width) => {
            Object.defineProperty(window, 'innerWidth', {
                configurable: true,
                value: width,
            });
            vi.mocked(getAdminLiteLlmKeys).mockResolvedValue({
                keys: [],
                management: {
                    configured: false,
                    ready: false,
                    message: 'Set litellm_management_key in NuLaunchpad Settings.',
                },
            });

            renderDialog(
                <ServiceDetailDialog
                    service={agent}
                    health={undefined}
                    liteLlm={liteLlm}
                    showAccessKeys
                    onClose={vi.fn()}
                />
            );

            await screen.findByText('Key management needs setup');
            const dialog = screen.getByRole('dialog', { name: 'LiteLLM details' });
            expectOnlyCodeBlocksAreHorizontalScrollers(dialog);
        }
    );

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
        expect(screen.getByText('Last action: Start failed')).toBeInTheDocument();
        expect(screen.getByText('The LaunchAgent could not be started.')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /start|stop/i })).not.toBeInTheDocument();
    });

    it('shows read-only LiteLLM aliases, readiness, and the admin UI link', () => {
        renderDialog(
            <ServiceDetailDialog
                service={agent}
                health={undefined}
                liteLlm={liteLlm}
                showAccessKeys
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

    it('loads the read-only alias-to-upstream model map lazily', async () => {
        vi.mocked(getAdminLiteLlmModelMap).mockResolvedValue({
            message: null,
            models: [
                { alias: 'local-llm', upstream: 'openai/qwen/qwen3.8-27b' },
                { alias: 'local-tts', upstream: 'openai/tts-1' },
            ],
        });

        renderDialog(
            <ServiceDetailDialog
                service={agent}
                health={undefined}
                liteLlm={liteLlm}
                onClose={vi.fn()}
            />
        );

        expect(screen.getByText('Up')).toBeInTheDocument();
        expect(await screen.findByText('openai/qwen/qwen3.8-27b')).toBeInTheDocument();
        expect(getAdminLiteLlmModelMap).toHaveBeenCalledWith(agent.id);
        expect(screen.getByText('Alias to upstream map')).toBeInTheDocument();
        expect(screen.queryByText('Model aliases')).not.toBeInTheDocument();
        expect(screen.getAllByText('local-llm')).toHaveLength(1);
        expect(screen.getAllByText('local-tts')).toHaveLength(1);
        expect(screen.getByText('openai/tts-1')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /model map|upstream/i })).not.toBeInTheDocument();
    });

    it('explains when the management key cannot provide the model map', async () => {
        vi.mocked(getAdminLiteLlmModelMap).mockResolvedValue({
            message: 'Set litellm_management_key in the NuLaunchpad extension settings.',
            models: [],
        });

        renderDialog(
            <ServiceDetailDialog
                service={agent}
                health={undefined}
                liteLlm={liteLlm}
                onClose={vi.fn()}
            />
        );

        expect(await screen.findByText(/Set litellm_management_key/)).toBeInTheDocument();
        expect(screen.getByText('Alias to upstream map')).toBeInTheDocument();
        expect(screen.getByText('Model aliases')).toBeInTheDocument();
        expect(screen.getAllByText('local-llm').length).toBeGreaterThan(0);
        expect(screen.queryByText('openai/qwen/qwen3.8-27b')).not.toBeInTheDocument();
        expect(document.body.textContent).not.toContain('sk-');
    });

    it('reports an empty model map and failures without hiding the aliases', async () => {
        vi.mocked(getAdminLiteLlmModelMap).mockResolvedValue({ message: null, models: [] });

        const { unmount } = renderDialog(
            <ServiceDetailDialog
                service={agent}
                health={undefined}
                liteLlm={liteLlm}
                onClose={vi.fn()}
            />
        );

        expect(await screen.findByText('LiteLLM returned an empty model map.')).toBeInTheDocument();
        expect(screen.getAllByText('local-llm').length).toBeGreaterThan(0);
        unmount();

        vi.mocked(getAdminLiteLlmModelMap).mockResolvedValue({
            message: 'LiteLLM rejected the management key for the model map.',
            models: [],
        });

        const failed = renderDialog(
            <ServiceDetailDialog
                service={agent}
                health={undefined}
                liteLlm={liteLlm}
                onClose={vi.fn()}
            />
        );

        expect(await screen.findByText('LiteLLM rejected the management key for the model map.')).toBeInTheDocument();
        expect(screen.getAllByText('local-llm').length).toBeGreaterThan(0);
        failed.unmount();

        vi.mocked(getAdminLiteLlmModelMap).mockRejectedValue(new Error('Request failed with status code 500'));

        renderDialog(
            <ServiceDetailDialog
                service={agent}
                health={undefined}
                liteLlm={liteLlm}
                onClose={vi.fn()}
            />
        );

        expect(await screen.findByText('The LiteLLM model map could not be read.')).toBeInTheDocument();
        expect(screen.getAllByText('local-llm').length).toBeGreaterThan(0);
    });

    it('does not render access keys outside the admin Configured services view', () => {
        renderDialog(
            <ServiceDetailDialog
                service={agent}
                health={undefined}
                liteLlm={liteLlm}
                onClose={vi.fn()}
            />
        );

        expect(screen.queryByText('Access keys')).not.toBeInTheDocument();
        expect(getAdminLiteLlmKeys).not.toHaveBeenCalled();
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
        expect(screen.getByRole('link', { name: /Admin.*Extensions.*NuLaunchpad.*Settings/ }))
            .toHaveAttribute('href', '/panel/extensions');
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

    it('hides a completed stop badge while the agent is running', () => {
        renderDialog(
            <ServiceDetailDialog
                service={{
                    ...agent,
                    can_control: true,
                    control_unavailable_reason: null,
                    agent_state: 'running',
                    agent_operation: {
                        id: 'operation-stop',
                        service_id: 2,
                        action: 'stop',
                        state: 'succeeded',
                        error_code: null,
                        message: null,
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

        expect(screen.getByText('Running')).toBeInTheDocument();
        expect(screen.queryByText('Stopped')).not.toBeInTheDocument();
        expect(screen.queryByText('Last action: Stopped')).not.toBeInTheDocument();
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

    it('shows the key-management setup state without exposing a secret', async () => {
        vi.mocked(getAdminLiteLlmKeys).mockResolvedValue({
            keys: [],
            management: {
                configured: false,
                ready: false,
                message: 'Set litellm_management_key in the NuLaunchpad extension settings. Create a Management key in the LiteLLM Admin UI under Virtual Keys.',
            },
        });

        renderDialog(
            <ServiceDetailDialog
                service={agent}
                health={undefined}
                liteLlm={liteLlm}
                showAccessKeys
                onClose={vi.fn()}
            />
        );

        expect(await screen.findByText('Key management needs setup')).toBeInTheDocument();
        expect(screen.getAllByText(/litellm_management_key/).length).toBeGreaterThan(0);
        expect(screen.getByText('proxy_admin')).toBeInTheDocument();
        expect(screen.getByText('Virtual Keys → Create New Key')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: /Admin.*Extensions.*NuLaunchpad.*Settings/ }))
            .toHaveAttribute('href', '/panel/extensions');
        expect(screen.getByText(/Management-type key is supported as the broad fallback/)).toBeInTheDocument();
        expect(screen.getByText('Scoped alternative via API')).toBeInTheDocument();
        expect(screen.getAllByText(/allowed_routes/).length).toBeGreaterThan(0);
        expect(screen.getAllByText(/llm_api/).length).toBeGreaterThan(0);
        expect(screen.getByText(/cannot call management routes such as/)).toBeInTheDocument();
        expect(screen.getAllByText(/key\/generate/).length).toBeGreaterThan(0);
        expect(screen.getAllByText(/key\/delete/).length).toBeGreaterThan(0);
        expect(screen.getAllByText(/model\/info/).length).toBeGreaterThan(0);
        expect(screen.getByText(/reopen Details or reload this page/)).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Create key' })).toBeDisabled();
        expect(document.body.textContent).not.toContain('sk-');
    });

    it('shows actionable guidance when LiteLLM rejects the management key', async () => {
        vi.mocked(getAdminLiteLlmKeys).mockResolvedValue({
            keys: [],
            management: {
                configured: true,
                ready: false,
                message: 'LiteLLM rejected the management key or it lacks key-management permission.',
            },
        });

        renderDialog(
            <ServiceDetailDialog
                service={agent}
                health={undefined}
                liteLlm={liteLlm}
                showAccessKeys
                onClose={vi.fn()}
            />
        );

        expect(await screen.findByText('Key management unavailable')).toBeInTheDocument();
        expect(screen.getAllByText(/litellm_management_key/).length).toBeGreaterThan(0);
        expect(screen.getByRole('button', { name: 'Create key' })).toBeDisabled();
    });

    it('reveals a newly created key once and requires confirmation before dismissing it', async () => {
        const user = userEvent.setup();

        renderDialog(
            <ServiceDetailDialog
                service={agent}
                health={undefined}
                liteLlm={liteLlm}
                showAccessKeys
                onClose={vi.fn()}
            />
        );

        await screen.findByText('No access keys created by NuLaunchpad yet.');
        const create = screen.getByRole('button', { name: 'Create key' });
        await waitFor(() => expect(create).toBeEnabled());
        await user.click(create);
        await user.type(screen.getByLabelText('Name'), 'Local chat');
        await user.click(screen.getByRole('checkbox', { name: 'local-llm' }));
        await user.click(screen.getByRole('button', { name: 'Create access key' }));

        expect(await screen.findByText('You will not see this key again')).toBeInTheDocument();
        expect(screen.getByDisplayValue('sk-test-onetime')).toBeInTheDocument();
        expect(createAdminLiteLlmKey).toHaveBeenCalledWith(2, {
            label: 'Local chat',
            models: ['local-llm'],
            duration: null,
            max_budget: null,
        });

        const secretDialog = screen.getByRole('dialog', { name: 'Access key created' });
        const done = within(secretDialog).getByRole('button', { name: 'Done' });
        expect(secretDialog).toHaveAttribute('data-prevent-external-close', 'true');
        expect(secretDialog).toHaveAttribute('data-hide-close-icon', 'true');
        expect(within(secretDialog).queryByRole('button', { name: /Close Access key created/ }))
            .not.toBeInTheDocument();
        expect(done).toBeDisabled();

        await user.keyboard('{Escape}');
        await user.click(within(secretDialog).getByRole('button', { name: 'Dismiss Access key created' }));

        expect(screen.getByDisplayValue('sk-test-onetime')).toBeInTheDocument();

        await user.click(within(secretDialog).getByRole('checkbox', { name: /I copied this key/ }));
        expect(done).toBeEnabled();
        await user.click(done);

        expect(screen.queryByDisplayValue('sk-test-onetime')).not.toBeInTheDocument();
        expect(screen.getByText('No access keys created by NuLaunchpad yet.')).toBeInTheDocument();
    });

    it('shows ComfyUI access keys only in the admin Configured services view', async () => {
        renderDialog(
            <ServiceDetailDialog
                service={comfyAgent}
                health={undefined}
                showAccessKeys
                onClose={vi.fn()}
            />
        );

        expect(await screen.findByText('No access keys created by NuLaunchpad yet.')).toBeInTheDocument();
        expect(getAdminAccessKeys).toHaveBeenCalledWith(4);
        expect(screen.getByText(/Cloudflare Access service tokens/)).toBeInTheDocument();
        expect(screen.getByText(/The ComfyUI Caddy Basic credential remains a separate shared secret/)).toBeInTheDocument();
    });

    it('does not render ComfyUI access keys outside the admin view', () => {
        renderDialog(
            <ServiceDetailDialog
                service={comfyAgent}
                health={undefined}
                onClose={vi.fn()}
            />
        );

        expect(screen.queryByText('Access keys')).not.toBeInTheDocument();
        expect(getAdminAccessKeys).not.toHaveBeenCalled();
    });

    it('does not present access-key Details as read-only', () => {
        for (const [label, service] of [
            ['LiteLLM', agent],
            ['ComfyUI', comfyAgent],
        ] as const) {
            const { unmount } = renderDialog(
                <ServiceDetailDialog
                    service={{ ...service, health_enabled: false }}
                    health={undefined}
                    showAccessKeys
                    onClose={vi.fn()}
                />
            );

            expect(screen.queryByText('Read-only')).not.toBeInTheDocument();
            expect(screen.getByText('Key management')).toBeInTheDocument();
            expect(screen.getByText('Service metadata, health, and access-key management.'))
                .toBeInTheDocument();
            expect(screen.getByText(label)).toBeInTheDocument();
            unmount();
        }
    });

    it('renders copyable ComfyUI API paths and placeholder auth headers', async () => {
        const user = userEvent.setup();
        const writeText = vi.fn().mockResolvedValue(undefined);
        Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: { writeText },
        });

        renderDialog(
            <ServiceDetailDialog
                service={comfyAgent}
                health={undefined}
                onClose={vi.fn()}
            />
        );

        expect(screen.getByText('ComfyUI API access')).toBeInTheDocument();
        expect(screen.getByText(/The credential values below are placeholders/)).toBeInTheDocument();
        expect(screen.getByText(/Create a Cloudflare Access service token in Access keys above/)).toBeInTheDocument();
        expect(screen.getByText(/Cloudflare Access client secret only once at creation and never stores it/)).toBeInTheDocument();
        expect(screen.getByText(/the Caddy Basic credential is not stored or displayed/)).toBeInTheDocument();
        expect(screen.getByText(/On the bundled public gateway/)).toBeInTheDocument();
        expect(screen.getByText(/prompt JSON is capped at/)).toBeInTheDocument();
        expect(screen.getByText(/other ComfyUI requests at/)).toBeInTheDocument();
        expect(screen.getByText(/WebSocket alias for/)).toBeInTheDocument();
        expect(screen.getAllByText('https://comfy.example.test').length).toBeGreaterThan(0);
        expect(screen.getAllByText('https://comfy.example.test/upload/image').length).toBeGreaterThan(0);
        expect(screen.getAllByText('https://comfy.example.test/prompt').length).toBeGreaterThan(0);
        expect(screen.getAllByText('wss://comfy.example.test/ws').length).toBeGreaterThan(0);
        expect(screen.getAllByText(/CF-Access-Client-Id: \$CF_ACCESS_CLIENT_ID/).length).toBeGreaterThan(0);
        expect(screen.getAllByText(/Authorization: Basic/).length).toBeGreaterThan(0);
        expect(screen.queryByText(/\/v1\/models/)).not.toBeInTheDocument();
        expect(document.body.textContent).not.toContain('created-secret-once');
        expect(document.body.textContent).not.toContain('cf-api-token-secret');
        expect(document.body.textContent).not.toContain('sk-');

        await user.click(screen.getByRole('button', { name: 'Copy Upload endpoint' }));

        expect(writeText).toHaveBeenCalledWith('https://comfy.example.test/upload/image');
        expect(screen.getByText('Copied')).toBeInTheDocument();
    });

    it('uses the configured auth mode for ComfyUI instead of inferring from the host', () => {
        renderDialog(
            <ServiceDetailDialog
                service={{ ...comfyAgent, api_auth_mode: 'none' }}
                health={undefined}
                onClose={vi.fn()}
            />
        );

        expect(screen.getByText('ComfyUI API access')).toBeInTheDocument();
        expect(screen.getByText(/The credential values below are placeholders/)).toBeInTheDocument();
        expect(screen.getByText(/Cloudflare Access client secret only once at creation and never stores it/)).toBeInTheDocument();
        expect(screen.getAllByText('https://comfy.example.test/upload/image').length).toBeGreaterThan(0);
        expect(screen.getByText(/authentication your deployment requires/)).toBeInTheDocument();
        expect(screen.queryByText(/CF-Access-Client/)).not.toBeInTheDocument();
        expect(screen.queryByText(/Authorization: Basic/)).not.toBeInTheDocument();
    });

    it('prompts for a ComfyUI base URL without showing endpoints', () => {
        renderDialog(
            <ServiceDetailDialog
                service={{ ...comfyAgent, api_base_url: null }}
                health={undefined}
                onClose={vi.fn()}
            />
        );

        expect(screen.getByText(/Add an Application API base URL/)).toBeInTheDocument();
        expect(screen.getByText(/copyable ComfyUI endpoints/)).toBeInTheDocument();
        expect(screen.queryByText('ComfyUI API access')).not.toBeInTheDocument();
    });

    it('creates a ComfyUI key, reveals the client secret once, and requires confirmation before dismissing it', async () => {
        const user = userEvent.setup();

        renderDialog(
            <ServiceDetailDialog
                service={comfyAgent}
                health={undefined}
                showAccessKeys
                onClose={vi.fn()}
            />
        );

        await screen.findByText('No access keys created by NuLaunchpad yet.');
        const create = screen.getByRole('button', { name: 'Create key' });
        await waitFor(() => expect(create).toBeEnabled());
        await user.click(create);
        expect(screen.getByLabelText('Name')).toHaveAttribute('maxLength', '100');
        await user.type(screen.getByLabelText('Name'), 'Living room');
        await user.click(screen.getByRole('button', { name: 'Create access key' }));

        expect(await screen.findByText('You will not see the client secret again')).toBeInTheDocument();
        expect(screen.getByDisplayValue('created-client.access')).toBeInTheDocument();
        expect(screen.getByDisplayValue('created-secret-once')).toBeInTheDocument();
        expect(createAdminAccessKey).toHaveBeenCalledWith(4, {
            label: 'Living room',
            duration: null,
        });

        const secretDialog = screen.getByRole('dialog', { name: 'Access key created' });
        const done = within(secretDialog).getByRole('button', { name: 'Done' });
        expect(secretDialog).toHaveAttribute('data-prevent-external-close', 'true');
        expect(secretDialog).toHaveAttribute('data-hide-close-icon', 'true');
        expect(within(secretDialog).queryByRole('button', { name: /Close Access key created/ }))
            .not.toBeInTheDocument();
        expect(done).toBeDisabled();

        await user.keyboard('{Escape}');
        await user.click(within(secretDialog).getByRole('button', { name: 'Dismiss Access key created' }));

        expect(screen.getByDisplayValue('created-secret-once')).toBeInTheDocument();

        await user.click(within(secretDialog).getByRole('checkbox', { name: /I copied the client ID and client secret/ }));
        expect(done).toBeEnabled();
        await user.click(done);

        expect(screen.queryByDisplayValue('created-secret-once')).not.toBeInTheDocument();
        expect(screen.getByText('No access keys created by NuLaunchpad yet.')).toBeInTheDocument();
    });

    it('confirms revocation of a ComfyUI key', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminAccessKeys).mockResolvedValue({
            keys: [cloudflareKey],
            provider: { id: 'cloudflare_access', configured: true, ready: true, message: null },
        });

        renderDialog(
            <ServiceDetailDialog
                service={comfyAgent}
                health={undefined}
                showAccessKeys
                onClose={vi.fn()}
            />
        );

        await user.click(await screen.findByRole('button', { name: 'Revoke Living room' }));

        expect(screen.getByRole('dialog', { name: 'Revoke access key?' })).toBeInTheDocument();
        expect(screen.getByText(/best-effort cleanup/i)).toBeInTheDocument();
        expect(revokeAdminAccessKey).not.toHaveBeenCalled();

        await user.click(screen.getByRole('button', { name: 'Revoke key' }));

        await waitFor(() => {
            expect(revokeAdminAccessKey).toHaveBeenCalledWith(4, 1);
        });
    });

    it('explains and disables creation when the ComfyUI auth mode is not Cloudflare Access', async () => {
        vi.mocked(getAdminAccessKeys).mockResolvedValue({
            keys: [cloudflareKey],
            provider: { id: 'cloudflare_access', configured: true, ready: true, message: null },
        });

        renderDialog(
            <ServiceDetailDialog
                service={{ ...comfyAgent, api_auth_mode: 'none' }}
                health={undefined}
                showAccessKeys
                onClose={vi.fn()}
            />
        );

        expect(await screen.findByText('Cloudflare Access auth is not enabled')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Create key' })).toBeDisabled();
        expect(await screen.findByRole('button', { name: 'Revoke Living room' })).toBeInTheDocument();
    });

    it('shows the Settings link and missing-settings title in the create dialog', async () => {
        const user = userEvent.setup();
        vi.mocked(createAdminAccessKey).mockRejectedValue({
            response: {
                data: {
                    error: {
                        code: 'access_provider_not_configured',
                        message: 'Set cloudflare_api_token in NuLaunchpad Settings.',
                    },
                },
            },
        });

        renderDialog(
            <ServiceDetailDialog
                service={comfyAgent}
                health={undefined}
                showAccessKeys
                onClose={vi.fn()}
            />
        );

        await screen.findByText('No access keys created by NuLaunchpad yet.');
        const create = screen.getByRole('button', { name: 'Create key' });
        await waitFor(() => expect(create).toBeEnabled());
        await user.click(create);
        await user.type(screen.getByLabelText('Name'), 'Living room');
        await user.click(screen.getByRole('button', { name: 'Create access key' }));

        expect(await screen.findByText('Access-key provisioning needs setup')).toBeInTheDocument();
        expect(screen.getByRole('link', { name: /Admin.*Extensions.*NuLaunchpad.*Settings/ }))
            .toHaveAttribute('href', '/panel/extensions');
        expect(screen.queryByText('PATCH /api/admin/extensions/nulaunchpad/settings')).not.toBeInTheDocument();
        expect(screen.queryByText(/no Extensions settings page/)).not.toBeInTheDocument();
    });

    it('shows an expired ComfyUI key as Expired and keeps it revocable', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminAccessKeys).mockResolvedValue({
            keys: [expiredCloudflareKey],
            provider: { id: 'cloudflare_access', configured: true, ready: true, message: null },
        });

        renderDialog(
            <ServiceDetailDialog
                service={comfyAgent}
                health={undefined}
                showAccessKeys
                onClose={vi.fn()}
            />
        );

        expect(await screen.findByText('Expired')).toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: 'Revoke Old tablet' }));
        expect(screen.getByRole('dialog', { name: 'Revoke access key?' })).toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: 'Revoke key' }));

        await waitFor(() => {
            expect(revokeAdminAccessKey).toHaveBeenCalledWith(4, 2);
        });
    });

    it('shows the ComfyUI setup state without exposing a token', async () => {
        vi.mocked(getAdminAccessKeys).mockResolvedValue({
            keys: [],
            provider: {
                id: 'cloudflare_access',
                configured: false,
                ready: false,
                message: 'Set cloudflare_api_token in NuLaunchpad Settings.',
            },
        });

        renderDialog(
            <ServiceDetailDialog
                service={comfyAgent}
                health={undefined}
                showAccessKeys
                onClose={vi.fn()}
            />
        );

        expect(await screen.findByText('Access-key provisioning needs setup')).toBeInTheDocument();
        expect(screen.getAllByText(/cloudflare_api_token/).length).toBeGreaterThan(0);
        expect(screen.getAllByText(/cloudflare_access_app_id/).length).toBeGreaterThan(0);
        expect(screen.getByRole('link', { name: /Admin.*Extensions.*NuLaunchpad.*Settings/ }))
            .toHaveAttribute('href', '/panel/extensions');
        expect(screen.getByRole('button', { name: 'Create key' })).toBeDisabled();
        expect(document.body.textContent).not.toContain('cf-api-token-secret');
    });

    it('confirms revocation before invalidating a managed key', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminLiteLlmKeys).mockResolvedValue({
            keys: [accessKey],
            management: { configured: true, ready: true, message: null },
        });

        renderDialog(
            <ServiceDetailDialog
                service={agent}
                health={undefined}
                liteLlm={liteLlm}
                showAccessKeys
                onClose={vi.fn()}
            />
        );

        await user.click(await screen.findByRole('button', { name: 'Revoke Local chat' }));

        expect(screen.getByRole('dialog', { name: 'Revoke access key?' })).toBeInTheDocument();
        expect(screen.getByText(/Clients using it will receive 401/)).toBeInTheDocument();
        expect(revokeAdminLiteLlmKey).not.toHaveBeenCalled();

        await user.click(screen.getByRole('button', { name: 'Revoke key' }));

        await waitFor(() => {
            expect(revokeAdminLiteLlmKey).toHaveBeenCalledWith(2, accessKey.alias);
        });
    });
});
