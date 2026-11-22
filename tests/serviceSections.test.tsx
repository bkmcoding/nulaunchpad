import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { toast } from '@pterodactyl/sdk';
import type { ReactElement } from 'react';
import { AccessKeysSection } from '../src/client/components/AccessKeysSection';
import { ComfyUiAccessKeysSection } from '../src/client/components/ComfyUiAccessKeysSection';
import { ServiceConnectSection } from '../src/client/components/service/ServiceConnect';
import { LiteLlmGatewaySection } from '../src/client/components/service/ServiceGateway';
import { HostMetricsSection } from '../src/client/components/service/ServiceHostMetrics';
import { LmStudioModelsSection } from '../src/client/components/service/ServiceModels';
import {
    ServerDetailSection,
    ServiceHealthSection,
    ServiceMetadataSection,
} from '../src/client/components/service/ServiceOverview';
import type {
    AccessKey,
    LaunchpadService,
    LiteLlmAccessKey,
} from '../src/client/types';
import {
    createAdminAccessKey,
    createAdminLiteLlmKey,
    estimateAdminLmStudioModel,
    getAdminAccessKeys,
    getAdminLiteLlmKeys,
    getAdminLiteLlmModelMap,
    getAdminLmStudioModels,
    getAdminLmStudioOperation,
    getAgentMetrics,
    loadAdminLmStudioModel,
    revokeAdminAccessKey,
    revokeAdminLiteLlmKey,
    smokeAdminLmStudioModel,
    swapAdminLmStudioModel,
    unloadAdminLmStudioModel,
    upsertAdminLiteLlmModelAlias,
} from '../src/client/api';
import { makeServer } from './helpers';

vi.mock('../src/client/api', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../src/client/api')>();

    return {
        ...actual,
        getAdminLiteLlmKeys: vi.fn(),
        getAdminLiteLlmModelMap: vi.fn(),
        getAdminLmStudioModels: vi.fn(),
        getAdminLmStudioOperation: vi.fn(),
        createAdminLiteLlmKey: vi.fn(),
        revokeAdminLiteLlmKey: vi.fn(),
        getAdminAccessKeys: vi.fn(),
        createAdminAccessKey: vi.fn(),
        revokeAdminAccessKey: vi.fn(),
        getAgentMetrics: vi.fn(),
        loadAdminLmStudioModel: vi.fn(),
        estimateAdminLmStudioModel: vi.fn(),
        smokeAdminLmStudioModel: vi.fn(),
        swapAdminLmStudioModel: vi.fn(),
        unloadAdminLmStudioModel: vi.fn(),
        upsertAdminLiteLlmModelAlias: vi.fn(),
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

const liteLlmKey: LiteLlmAccessKey = {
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

function renderSection(element: ReactElement) {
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

async function openLoadSettings(
    user: ReturnType<typeof userEvent.setup>,
    modelId: string
): Promise<HTMLElement> {
    await user.click(await screen.findByRole('button', { name: `Load settings for ${modelId}` }));

    return screen.getByRole('dialog', { name: 'Load settings' });
}

function operation(action: 'load' | 'unload' | 'swap', state: 'running' | 'succeeded' = 'succeeded') {
    return {
        id: 'op_' + 'a'.repeat(32),
        service_id: 'lmstudio-inventory',
        action,
        state,
        accepted_at: '2026-11-21T01:00:00Z',
        started_at: '2026-11-21T01:00:00Z',
        finished_at: state === 'running' ? null : '2026-11-21T01:00:04Z',
        error_code: null,
        message: null,
    };
}

beforeEach(() => {
    vi.mocked(getAdminLiteLlmKeys).mockResolvedValue({
        keys: [],
        management: { configured: true, ready: true, message: null },
    });
    vi.mocked(getAdminLiteLlmModelMap).mockResolvedValue({ message: null, models: [] });
    vi.mocked(getAdminLmStudioModels).mockResolvedValue({ message: null, models: [] });
    vi.mocked(loadAdminLmStudioModel).mockResolvedValue({
        operation: operation('load'),
        result: null,
    });
    vi.mocked(unloadAdminLmStudioModel).mockResolvedValue({
        operation: operation('unload'),
        result: null,
    });
    vi.mocked(swapAdminLmStudioModel).mockResolvedValue({
        operation: operation('swap'),
        result: null,
    });
    vi.mocked(smokeAdminLmStudioModel).mockResolvedValue({
        ok: true,
        route: 'litellm',
        model: 'local-llm',
        alias: 'local-chat',
        prompt: 'Reply with exactly: pong',
        response: 'pong',
        latency_ms: 120,
        http_status: 200,
        error_code: null,
        error: null,
    });
    vi.mocked(upsertAdminLiteLlmModelAlias).mockResolvedValue({
        alias: 'local-llm',
        upstream: 'openai/local-llm',
        action: 'created',
    });
    vi.mocked(getAdminLmStudioOperation).mockResolvedValue(operation('load'));
    vi.mocked(getAgentMetrics).mockResolvedValue({
        metrics: {
            cpu: { usage_percent: 22, load_average: [3.15, 4.6, 3.8] },
            memory: {
                total_bytes: 68719476736,
                available_bytes: 34359738368,
                swap_used_bytes: 2147483648,
                pressure: 'normal',
            },
            gpu: {
                model: 'Example GPU',
                utilization_percent: 18,
                memory_used_bytes: 1073741824,
            },
        },
        model_load: {
            memory_reserve_bytes: 2147483648,
            usable_memory_bytes: 32212254720,
        },
    });
    vi.mocked(createAdminLiteLlmKey).mockResolvedValue({
        key: 'sk-test-onetime',
        access_key: liteLlmKey,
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
        value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
});

describe('service page sections', () => {
    it('shows sanitized metadata and health without URL credentials or query values', () => {
        renderSection(
            <>
                <ServiceMetadataSection service={link} />
                <ServiceHealthSection
                    service={link}
                    health={{
                        state: 'up',
                        http_status: 200,
                        latency_ms: 24,
                        checked_at: '2026-11-15T00:00:00Z',
                        message: null,
                    }}
                />
            </>
        );

        expect(screen.getByText('https://jellyfin.test/app')).toBeInTheDocument();
        expect(screen.getByText('Up')).toBeInTheDocument();
        expect(screen.getByText('HTTP status')).toBeInTheDocument();
        expect(screen.getByText('24 ms')).toBeInTheDocument();
        expect(document.body.textContent).not.toContain('secret');
        expect(document.body.textContent).not.toContain('token=');
    });

    it('renders server metadata and resources', () => {
        renderSection(<ServerDetailSection server={server} service={serverService} />);

        expect(screen.getByText('node-1')).toBeInTheDocument();
        expect(screen.getByText('abc12345')).toBeInTheDocument();
        expect(screen.getByText('Running')).toBeInTheDocument();
        expect(screen.getByText('512 MiB')).toBeInTheDocument();
    });

    it('renders and copies OpenAI-compatible endpoints with the configured auth guidance', async () => {
        const user = userEvent.setup();
        const writeText = vi.fn().mockResolvedValue(undefined);
        Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: { writeText },
        });
        renderSection(<ServiceConnectSection service={securedAgent} />);

        expect(screen.getByText('Use with your app')).toBeInTheDocument();
        expect(screen.getAllByText('https://llm.bkmcoding.com/v1').length).toBeGreaterThan(0);
        expect(screen.getAllByText('https://llm.bkmcoding.com/v1/models').length).toBeGreaterThan(0);
        expect(screen.getAllByText(/CF-Access-Client-Id: \$CF_ACCESS_CLIENT_ID/).length)
            .toBeGreaterThan(0);
        expect(screen.getAllByText(/Authorization: Basic/).length).toBeGreaterThan(0);
        expect(document.body.textContent).not.toContain('Authorization: Bearer');
        expect(document.body.textContent).not.toContain('sk-');

        await user.click(screen.getByRole('button', { name: 'Copy OPENAI_BASE_URL' }));

        expect(writeText).toHaveBeenCalledWith('https://llm.bkmcoding.com/v1');
    });

    it('does not infer gateway auth for a generic API endpoint', () => {
        renderSection(<ServiceConnectSection service={agent} />);

        expect(screen.getAllByText('https://llm.example.test/v1/models').length).toBeGreaterThan(0);
        expect(screen.getByText(/authentication required by your deployment/)).toBeInTheDocument();
        expect(screen.queryByText(/CF-Access-Client/)).not.toBeInTheDocument();
        expect(screen.queryByText(/Authorization: Basic/)).not.toBeInTheDocument();
    });

    it('renders copyable ComfyUI paths with placeholder auth headers', async () => {
        const user = userEvent.setup();
        const writeText = vi.fn().mockResolvedValue(undefined);
        Object.defineProperty(navigator, 'clipboard', {
            configurable: true,
            value: { writeText },
        });
        renderSection(<ServiceConnectSection service={comfyAgent} />);

        expect(screen.getByText('ComfyUI API access')).toBeInTheDocument();
        expect(screen.getAllByText('https://comfy.example.test/upload/image').length).toBeGreaterThan(0);
        expect(screen.getAllByText('wss://comfy.example.test/ws').length).toBeGreaterThan(0);
        expect(screen.queryByText(/\/v1\/models/)).not.toBeInTheDocument();
        expect(document.body.textContent).not.toContain('created-secret-once');
        expect(document.body.textContent).not.toContain('sk-');

        await user.click(screen.getByRole('button', { name: 'Copy Upload endpoint' }));

        expect(writeText).toHaveBeenCalledWith(
            'https://comfy.example.test/upload/image'
        );
    });

    it('reveals a newly created LiteLLM key once and requires confirmation before dismissing it', async () => {
        const user = userEvent.setup();
        renderSection(
            <AccessKeysSection service={agent} models={['local-llm']} adminUrl={null} />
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
        expect(done).toBeDisabled();

        await user.click(within(secretDialog).getByRole('button', { name: 'Dismiss Access key created' }));
        expect(screen.getByDisplayValue('sk-test-onetime')).toBeInTheDocument();

        await user.click(within(secretDialog).getByRole('checkbox', { name: /I copied this key/ }));
        await user.click(done);

        expect(screen.queryByDisplayValue('sk-test-onetime')).not.toBeInTheDocument();
    });

    it('explains missing LiteLLM key management and disables creation', async () => {
        vi.mocked(getAdminLiteLlmKeys).mockResolvedValue({
            keys: [],
            management: {
                configured: false,
                ready: false,
                message: 'Set litellm_management_key in the NuLaunchpad extension settings.',
            },
        });

        renderSection(
            <AccessKeysSection service={agent} models={['local-llm']} adminUrl={null} />
        );

        expect(await screen.findByText('Key management needs setup')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Create key' })).toBeDisabled();
        expect(document.body.textContent).not.toContain('sk-');
    });

    it('creates a ComfyUI key and reveals the client secret once', async () => {
        const user = userEvent.setup();
        renderSection(<ComfyUiAccessKeysSection service={comfyAgent} />);

        await screen.findByText('No access keys created by NuLaunchpad yet.');
        const create = screen.getByRole('button', { name: 'Create key' });
        await waitFor(() => expect(create).toBeEnabled());
        await user.click(create);
        await user.type(screen.getByLabelText('Name'), 'Living room');
        await user.click(screen.getByRole('button', { name: 'Create access key' }));

        expect(await screen.findByText('You will not see the client secret again')).toBeInTheDocument();
        expect(screen.getByDisplayValue('created-secret-once')).toBeInTheDocument();
        expect(createAdminAccessKey).toHaveBeenCalledWith(4, {
            label: 'Living room',
            duration: null,
        });

        const secretDialog = screen.getByRole('dialog', { name: 'Access key created' });
        expect(within(secretDialog).getByRole('button', { name: 'Done' })).toBeDisabled();
        await user.click(
            within(secretDialog).getByRole('checkbox', {
                name: /I copied the client ID and client secret/,
            })
        );
        await user.click(within(secretDialog).getByRole('button', { name: 'Done' }));

        expect(screen.queryByDisplayValue('created-secret-once')).not.toBeInTheDocument();
    });

    it('confirms revocation before invalidating a managed LiteLLM key', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminLiteLlmKeys).mockResolvedValue({
            keys: [liteLlmKey],
            management: { configured: true, ready: true, message: null },
        });
        renderSection(
            <AccessKeysSection service={agent} models={['local-llm']} adminUrl={null} />
        );

        await user.click(await screen.findByRole('button', { name: 'Revoke Local chat' }));

        expect(screen.getByRole('dialog', { name: 'Revoke access key?' })).toBeInTheDocument();
        expect(revokeAdminLiteLlmKey).not.toHaveBeenCalled();

        await user.click(screen.getByRole('button', { name: 'Revoke key' }));

        await waitFor(() => {
            expect(revokeAdminLiteLlmKey).toHaveBeenCalledWith(2, liteLlmKey.alias);
        });
    });

    it('does not claim an empty LiteLLM model map before the model map query settles', async () => {
        vi.mocked(getAdminLiteLlmModelMap).mockReturnValue(
            new Promise<Awaited<ReturnType<typeof getAdminLiteLlmModelMap>>>(() => {})
        );

        renderSection(
            <LiteLlmGatewaySection
                serviceId={2}
                details={{
                    checked_at: '2026-11-15T00:00:00Z',
                    gateway: { state: 'up', http_status: 200, latency_ms: 24, message: null },
                    models: [],
                    admin_url: null,
                }}
                loading={false}
                refreshing={false}
                error={null}
            />
        );

        expect(await screen.findByText('Reading model aliases…')).toBeInTheDocument();
        expect(screen.queryByText('LiteLLM returned an empty model map.')).not.toBeInTheDocument();
    });

    it('shows a reading state instead of an empty LM Studio inventory before queries settle', async () => {
        vi.mocked(getAdminLmStudioModels).mockReturnValue(
            new Promise<Awaited<ReturnType<typeof getAdminLmStudioModels>>>(() => {})
        );

        renderSection(<LmStudioModelsSection serviceId={2} />);

        expect(await screen.findByText('Reading LM Studio models…')).toBeInTheDocument();
        expect(screen.queryByText('LM Studio reported no downloaded models.')).not.toBeInTheDocument();
        expect(screen.queryByText('Routing coverage')).not.toBeInTheDocument();
    });

    it('waits for the model map before rendering routing coverage', async () => {
        vi.mocked(getAdminLmStudioModels).mockResolvedValue({
            message: null,
            models: [{ id: 'local-llm', type: 'llm', state: 'loaded', quantization: 'Q4', size_bytes: null }],
        });
        vi.mocked(getAdminLiteLlmModelMap).mockReturnValue(
            new Promise<Awaited<ReturnType<typeof getAdminLiteLlmModelMap>>>(() => {})
        );

        renderSection(<LmStudioModelsSection serviceId={2} />);

        expect(await screen.findByText('local-llm')).toBeInTheDocument();
        expect(screen.getByText('Reading LiteLLM routes…')).toBeInTheDocument();
        expect(screen.queryByText('Routing coverage')).not.toBeInTheDocument();
        expect(screen.queryByText('Downloaded but not routed')).not.toBeInTheDocument();
    });

    it('explains when the model map fails instead of hiding routing coverage', async () => {
        vi.mocked(getAdminLmStudioModels).mockResolvedValue({
            message: null,
            models: [{ id: 'local-llm', type: 'llm', state: 'loaded', quantization: 'Q4', size_bytes: null }],
        });
        vi.mocked(getAdminLiteLlmModelMap).mockRejectedValue(new Error('Model map unavailable'));

        renderSection(<LmStudioModelsSection serviceId={2} />);

        expect(await screen.findByText('local-llm')).toBeInTheDocument();
        expect(await screen.findByText(
            'The LiteLLM alias-to-upstream map could not be read, so routing coverage is unavailable.'
        )).toBeInTheDocument();
        expect(screen.queryByText('Routing coverage')).not.toBeInTheDocument();
    });

    it('prefills and confirms a LiteLLM alias for an unrouted model', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminLmStudioModels).mockResolvedValue({
            message: null,
            models: [
                {
                    id: 'qwen/qwen3.8-27b',
                    type: 'llm',
                    state: 'not-loaded',
                    quantization: 'Q4',
                    size_bytes: null,
                },
            ],
        });
        vi.mocked(getAdminLiteLlmModelMap).mockResolvedValue({ message: null, models: [] });
        vi.mocked(upsertAdminLiteLlmModelAlias).mockResolvedValue({
            alias: 'qwen-qwen3-8-27b',
            upstream: 'openai/qwen/qwen3.8-27b',
            action: 'created',
        });

        renderSection(<LmStudioModelsSection serviceId={2} />);

        await user.click(await screen.findByRole('button', {
            name: 'Add LiteLLM route for qwen/qwen3.8-27b',
        }));

        expect(screen.getByRole('dialog', { name: 'Create LiteLLM alias' })).toBeInTheDocument();
        expect(screen.getByLabelText('Model alias')).toHaveValue('qwen-qwen3-8-27b');
        expect(screen.getByText('openai/qwen/qwen3.8-27b')).toBeInTheDocument();
        expect(upsertAdminLiteLlmModelAlias).not.toHaveBeenCalled();

        await user.click(screen.getByRole('button', { name: 'Create alias' }));

        await waitFor(() => {
            expect(upsertAdminLiteLlmModelAlias).toHaveBeenCalledWith(
                2,
                'qwen-qwen3-8-27b',
                'qwen/qwen3.8-27b'
            );
        });
        await waitFor(() => {
            expect(getAdminLiteLlmModelMap).toHaveBeenCalledTimes(2);
        });
    });

    it('fixes an existing alias after showing the prefilled collision', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminLmStudioModels).mockResolvedValue({
            message: null,
            models: [
                { id: 'local-llm', type: 'llm', state: 'not-loaded', quantization: 'Q4', size_bytes: null },
            ],
        });
        vi.mocked(getAdminLiteLlmModelMap).mockResolvedValue({
            message: null,
            models: [{ alias: 'local-llm', upstream: 'openai/old-model' }],
        });
        vi.mocked(upsertAdminLiteLlmModelAlias).mockResolvedValue({
            alias: 'local-llm',
            upstream: 'openai/local-llm',
            action: 'updated',
        });

        renderSection(<LmStudioModelsSection serviceId={2} />);

        await user.click(await screen.findByRole('button', {
            name: 'Add LiteLLM route for local-llm',
        }));

        expect(screen.getByRole('dialog', { name: 'Fix LiteLLM alias' })).toBeInTheDocument();
        expect(screen.getByLabelText('Model alias')).toHaveValue('local-llm');
        expect(screen.getByText(/Its single deployment will be pointed at this model/)).toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: 'Fix alias' }));

        await waitFor(() => {
            expect(upsertAdminLiteLlmModelAlias).toHaveBeenCalledWith(2, 'local-llm', 'local-llm');
        });
    });

    it('does not submit an invalid prefilled alias', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminLmStudioModels).mockResolvedValue({
            message: null,
            models: [
                { id: 'local-llm', type: 'llm', state: 'not-loaded', quantization: 'Q4', size_bytes: null },
            ],
        });

        renderSection(<LmStudioModelsSection serviceId={2} />);

        await user.click(await screen.findByRole('button', {
            name: 'Add LiteLLM route for local-llm',
        }));
        await user.clear(screen.getByLabelText('Model alias'));
        await user.type(screen.getByLabelText('Model alias'), 'bad alias');

        expect(screen.getByRole('button', { name: 'Create alias' })).toBeDisabled();
        expect(screen.getByText(/Start with a letter or number/)).toBeInTheDocument();
        expect(upsertAdminLiteLlmModelAlias).not.toHaveBeenCalled();
    });

    it('shows the underlying error when the model inventory cannot be read', async () => {
        vi.mocked(getAdminLmStudioModels).mockRejectedValue({
            isAxiosError: true,
            message: 'Request failed with status code 502',
            response: {
                status: 502,
                data: {
                    error: {
                        code: 'transport_error',
                        message: 'The host agent could not be reached.',
                    },
                },
            },
        });

        renderSection(<LmStudioModelsSection serviceId={2} />);

        expect(await screen.findByText(
            'The LM Studio model list could not be read. The host agent could not be reached.'
        )).toBeInTheDocument();
    });

    it('smoke-tests a loaded routed model through its LiteLLM alias', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminLmStudioModels).mockResolvedValue({
            message: null,
            models: [
                { id: 'local-llm', type: 'llm', state: 'loaded', quantization: 'Q4', size_bytes: null },
            ],
        });
        vi.mocked(getAdminLiteLlmModelMap).mockResolvedValue({
            message: null,
            models: [{ alias: 'local-chat', upstream: 'openai/local-llm' }],
        });

        renderSection(<LmStudioModelsSection serviceId={2} />);

        await user.click(await screen.findByRole('button', { name: 'Smoke test local-llm' }));

        expect(smokeAdminLmStudioModel).toHaveBeenCalledWith(2, 'local-llm', 'local-chat');
        expect(await screen.findByText('Smoke test passed')).toBeInTheDocument();
        expect(screen.getByText('LiteLLM alias local-chat')).toBeInTheDocument();
        expect(screen.getByText('120 ms')).toBeInTheDocument();
        expect(screen.getByText('HTTP 200')).toBeInTheDocument();
        expect(screen.getByText(/pong/)).toBeInTheDocument();
    });

    it('smoke-tests an unrouted loaded model directly and shows a backend error', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminLmStudioModels).mockResolvedValue({
            message: null,
            models: [
                { id: 'local-llm', type: 'llm', state: 'loaded', quantization: 'Q4', size_bytes: null },
            ],
        });
        vi.mocked(smokeAdminLmStudioModel).mockResolvedValue({
            ok: false,
            route: 'lmstudio',
            model: 'local-llm',
            alias: null,
            prompt: 'Reply with exactly: pong',
            response: null,
            latency_ms: null,
            http_status: null,
            error_code: 'unreachable',
            error: 'The LM Studio server could not be reached.',
        });

        renderSection(<LmStudioModelsSection serviceId={2} />);

        await user.click(await screen.findByRole('button', { name: 'Smoke test local-llm' }));

        expect(smokeAdminLmStudioModel).toHaveBeenCalledWith(2, 'local-llm', null);
        expect(await screen.findByText('Smoke test failed')).toBeInTheDocument();
        expect(screen.getByText('LM Studio direct')).toBeInTheDocument();
        expect(screen.getByText('The LM Studio server could not be reached.')).toBeInTheDocument();
    });

    it('shows a LiteLLM routing error with its latency and status', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminLmStudioModels).mockResolvedValue({
            message: null,
            models: [
                { id: 'local-llm', type: 'llm', state: 'loaded', quantization: 'Q4', size_bytes: null },
            ],
        });
        vi.mocked(getAdminLiteLlmModelMap).mockResolvedValue({
            message: null,
            models: [{ alias: 'local-chat', upstream: 'openai/local-llm' }],
        });
        vi.mocked(smokeAdminLmStudioModel).mockResolvedValue({
            ok: false,
            route: 'litellm',
            model: 'local-llm',
            alias: 'local-chat',
            prompt: 'Reply with exactly: pong',
            response: null,
            latency_ms: 42,
            http_status: 404,
            error_code: 'model_not_found',
            error: 'LiteLLM could not route alias local-chat. Check the model map and the stored key\'s access to it.',
        });

        renderSection(<LmStudioModelsSection serviceId={2} />);

        await user.click(await screen.findByRole('button', { name: 'Smoke test local-llm' }));

        expect(await screen.findByText('Smoke test failed')).toBeInTheDocument();
        expect(screen.getByText('42 ms')).toBeInTheDocument();
        expect(screen.getByText('HTTP 404')).toBeInTheDocument();
        expect(screen.getByText(/could not route alias local-chat/)).toBeInTheDocument();
    });

    it('loads a downloaded model on demand and refreshes the inventory', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminLmStudioModels).mockResolvedValue({
            message: null,
            models: [{ id: 'local-llm', type: 'llm', state: 'not-loaded', quantization: 'Q4', size_bytes: null }],
        });

        renderSection(<LmStudioModelsSection serviceId={2} />);

        await user.click(await screen.findByRole('button', { name: 'Load local-llm' }));

        await waitFor(() => {
            expect(loadAdminLmStudioModel).toHaveBeenCalledWith(2, 'local-llm', false, {
                contextLength: null,
                flashAttention: null,
                evalBatchSize: null,
                numExperts: null,
                offloadKvCacheToGpu: null,
            });
        });
        await waitFor(() => {
            expect(getAdminLmStudioModels).toHaveBeenCalledTimes(2);
        });
    });

    it('shows progress and blocks other controls while a load is running', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminLmStudioModels).mockResolvedValue({
            message: null,
            models: [
                { id: 'local-llm', type: 'llm', state: 'not-loaded', quantization: 'Q4', size_bytes: null },
                { id: 'local-tts', type: 'llm', state: 'loaded', quantization: 'Q4', size_bytes: null },
            ],
        });
        let finish: ((result: Awaited<ReturnType<typeof loadAdminLmStudioModel>>) => void) | undefined;
        vi.mocked(loadAdminLmStudioModel).mockImplementation(() => new Promise((resolve) => {
            finish = resolve;
        }));

        renderSection(<LmStudioModelsSection serviceId={2} />);

        await user.click(await screen.findByRole('button', { name: 'Load local-llm' }));

        expect(await screen.findByRole('button', { name: 'Load local-llm' })).toHaveTextContent('Loading…');
        expect(screen.getByRole('status')).toHaveTextContent('Loading local-llm');
        expect(screen.getByRole('button', { name: 'Unload local-tts' })).toBeDisabled();

        finish?.({
            operation: operation('load'),
            result: null,
        });

        await waitFor(() => {
            expect(screen.queryByRole('status')).not.toBeInTheDocument();
        });
    });

    it('shows progress while an unload is running', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminLmStudioModels).mockResolvedValue({
            message: null,
            models: [
                { id: 'local-llm', type: 'llm', state: 'loaded', quantization: 'Q4', size_bytes: null },
                { id: 'local-tts', type: 'llm', state: 'not-loaded', quantization: 'Q4', size_bytes: null },
            ],
        });
        let finish: ((result: Awaited<ReturnType<typeof unloadAdminLmStudioModel>>) => void) | undefined;
        vi.mocked(unloadAdminLmStudioModel).mockImplementation(() => new Promise((resolve) => {
            finish = resolve;
        }));

        renderSection(<LmStudioModelsSection serviceId={2} />);

        await user.click(await screen.findByRole('button', { name: 'Unload local-llm' }));

        expect(await screen.findByRole('button', { name: 'Unload local-llm' })).toHaveTextContent('Unloading…');
        expect(screen.getByRole('status')).toHaveTextContent('Unloading local-llm');
        expect(screen.getByRole('button', { name: 'Load local-tts' })).toBeDisabled();

        finish?.({
            operation: operation('unload'),
            result: null,
        });

        await waitFor(() => {
            expect(screen.queryByRole('status')).not.toBeInTheDocument();
        });
    });

    it('shows a control-in-progress conflict from another administrator', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminLmStudioModels).mockResolvedValue({
            message: null,
            models: [{ id: 'local-llm', type: 'llm', state: 'not-loaded', quantization: 'Q4', size_bytes: null }],
        });
        vi.mocked(loadAdminLmStudioModel).mockRejectedValue(
            new Error('Another administrator is already loading or unloading a model on this host. Wait for it to finish, then retry.'),
        );

        renderSection(<LmStudioModelsSection serviceId={2} />);

        await user.click(await screen.findByRole('button', { name: 'Load local-llm' }));

        expect(await screen.findByText('Control in progress')).toBeInTheDocument();
        expect(screen.getByRole('status')).toHaveTextContent('Another administrator is already loading');
        expect(screen.getByText('Not loaded')).toBeInTheDocument();
    });

    it('uses the configured reserve and offers an explicit load override', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminLmStudioModels).mockResolvedValue({
            message: null,
            models: [{ id: 'local-llm', type: 'llm', state: 'not-loaded', quantization: 'Q4', size_bytes: 33285996544 }],
        });

        renderSection(<LmStudioModelsSection serviceId={2} />);

        expect(await screen.findByText("Won't fit in 30.0 GiB usable")).toBeInTheDocument();
        expect(within(screen.getByRole('table')).getByText(/2\.00 GiB reserve/)).toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: 'Load local-llm anyway' }));

        await waitFor(() => {
            expect(loadAdminLmStudioModel).toHaveBeenCalledWith(2, 'local-llm', true, {
                contextLength: null,
                flashAttention: null,
                evalBatchSize: null,
                numExperts: null,
                offloadKvCacheToGpu: null,
            });
        });
    });

    it('offers an override when the server rejects a stale fit estimate', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminLmStudioModels).mockResolvedValue({
            message: null,
            models: [{ id: 'local-llm', type: 'llm', state: 'not-loaded', quantization: 'Q4', size_bytes: null }],
        });
        vi.mocked(loadAdminLmStudioModel).mockRejectedValue({
            response: {
                data: {
                    error: {
                        code: 'insufficient_memory',
                        message: 'That model needs 31.0 GiB, but only 30.0 GiB is usable after the 2.0 GiB memory reserve (32.0 GiB available on the host).',
                    },
                },
            },
        });

        renderSection(<LmStudioModelsSection serviceId={2} />);

        await user.click(await screen.findByRole('button', { name: 'Load local-llm' }));
        expect(await screen.findByText('Memory check')).toBeInTheDocument();
        expect(screen.getByText(/only 30\.0 GiB is usable/)).toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: 'Load anyway' }));
        await waitFor(() => {
            expect(loadAdminLmStudioModel).toHaveBeenCalledWith(2, 'local-llm', true, {
                contextLength: null,
                flashAttention: null,
                evalBatchSize: null,
                numExperts: null,
                offloadKvCacheToGpu: null,
            });
        });
    });

    it('polls the agent operation until the model load finishes', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminLmStudioModels).mockResolvedValue({
            message: null,
            models: [{ id: 'local-llm', type: 'llm', state: 'not-loaded', quantization: 'Q4', size_bytes: null }],
        });
        vi.mocked(loadAdminLmStudioModel).mockResolvedValue({
            operation: operation('load', 'running'),
            result: null,
        });
        vi.mocked(getAdminLmStudioOperation)
            .mockResolvedValueOnce(operation('load', 'running'))
            .mockResolvedValue(operation('load'));

        renderSection(<LmStudioModelsSection serviceId={2} pollIntervalMs={10} />);

        await user.click(await screen.findByRole('button', { name: 'Load local-llm' }));

        expect(await screen.findByText(/Loading local-llm/)).toBeInTheDocument();
        await waitFor(() => {
            expect(getAdminLmStudioOperation).toHaveBeenCalledWith(2, operation('load').id);
        });
        await waitFor(() => {
            expect(screen.queryByRole('status')).not.toBeInTheDocument();
        }, { timeout: 2_000 });
    });

    it('shows available host memory next to the model list', async () => {
        vi.mocked(getAdminLmStudioModels).mockResolvedValue({
            message: null,
            models: [{ id: 'local-llm', type: 'llm', state: 'not-loaded', quantization: 'Q4', size_bytes: 21474836480 }],
        });

        renderSection(<LmStudioModelsSection serviceId={2} />);

        expect(await screen.findByText('Available memory')).toBeInTheDocument();
        expect(await screen.findByText('32.0 GiB')).toBeInTheDocument();
        expect(screen.getByText(/of 64.0 GiB/)).toBeInTheDocument();
        expect(screen.getByText(/2\.00 GiB reserved/)).toBeInTheDocument();
        expect(screen.getByText(/30\.0 GiB usable for a load/)).toBeInTheDocument();
        expect(screen.getByText(/Loads are checked against this reading/)).toBeInTheDocument();
    });

    it('shows the reported context window for each model', async () => {
        vi.mocked(getAdminLmStudioModels).mockResolvedValue({
            message: null,
            models: [
                {
                    id: 'local-llm',
                    type: 'llm',
                    state: 'loaded',
                    quantization: 'Q4',
                    size_bytes: null,
                    max_context_length: 131072,
                    context_length: 32768,
                },
                {
                    id: 'local-small',
                    type: 'llm',
                    state: 'not-loaded',
                    quantization: 'Q4',
                    size_bytes: null,
                    max_context_length: 8192,
                    context_length: null,
                },
            ],
        });

        renderSection(<LmStudioModelsSection serviceId={2} />);

        expect(await screen.findByText(/32,768 of 131,072 context/)).toBeInTheDocument();
        expect(screen.getByText(/8,192 max context/)).toBeInTheDocument();
    });

    it('sends the load settings with a load', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminLmStudioModels).mockResolvedValue({
            message: null,
            models: [
                {
                    id: 'local-llm',
                    type: 'llm',
                    state: 'not-loaded',
                    quantization: 'Q4',
                    size_bytes: null,
                    max_context_length: 32768,
                },
            ],
        });

        renderSection(<LmStudioModelsSection serviceId={2} />);

        await openLoadSettings(user, 'local-llm');
        await user.type(screen.getByLabelText('Context length'), '65536');
        await user.type(screen.getByLabelText('Eval batch size'), '512');
        await user.type(screen.getByLabelText('Expert count'), '8');
        await user.selectOptions(screen.getByLabelText('Flash attention'), 'on');
        await user.selectOptions(screen.getByLabelText('KV cache'), 'gpu');
        await user.click(screen.getByRole('button', { name: 'Save settings' }));
        await user.click(screen.getByRole('button', { name: 'Load local-llm' }));

        await waitFor(() => {
            expect(loadAdminLmStudioModel).toHaveBeenCalledWith(2, 'local-llm', false, {
                contextLength: 65536,
                flashAttention: true,
                evalBatchSize: 512,
                numExperts: 8,
                offloadKvCacheToGpu: true,
            });
        });
    });

    it('keeps the KV cache on the CPU when RAM is selected', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminLmStudioModels).mockResolvedValue({
            message: null,
            models: [
                { id: 'local-llm', type: 'llm', state: 'not-loaded', quantization: 'Q4', size_bytes: null },
            ],
        });

        renderSection(<LmStudioModelsSection serviceId={2} />);

        await openLoadSettings(user, 'local-llm');
        await user.selectOptions(screen.getByLabelText('KV cache'), 'cpu');
        await user.click(screen.getByRole('button', { name: 'Save settings' }));
        await user.click(screen.getByRole('button', { name: 'Load local-llm' }));

        await waitFor(() => {
            expect(loadAdminLmStudioModel).toHaveBeenCalledWith(2, 'local-llm', false, {
                contextLength: null,
                flashAttention: null,
                evalBatchSize: null,
                numExperts: null,
                offloadKvCacheToGpu: false,
            });
        });
    });

    it('sends an explicit flash-attention off and resets to LM Studio defaults', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminLmStudioModels).mockResolvedValue({
            message: null,
            models: [
                { id: 'local-llm', type: 'llm', state: 'not-loaded', quantization: 'Q4', size_bytes: null },
            ],
        });

        renderSection(<LmStudioModelsSection serviceId={2} />);

        await openLoadSettings(user, 'local-llm');
        expect(screen.getByLabelText('About context length')).toBeInTheDocument();

        await user.selectOptions(screen.getByLabelText('Flash attention'), 'off');
        await user.type(screen.getByLabelText('Context length'), '4096');
        await user.click(screen.getByRole('button', { name: 'Reset to defaults' }));
        expect((screen.getByLabelText('Context length') as HTMLInputElement).value).toBe('');

        await user.selectOptions(screen.getByLabelText('Flash attention'), 'off');
        await user.click(screen.getByRole('button', { name: 'Save settings' }));
        expect(await screen.findByText('Custom load settings')).toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: 'Load local-llm' }));

        await waitFor(() => {
            expect(loadAdminLmStudioModel).toHaveBeenCalledWith(2, 'local-llm', false, {
                contextLength: null,
                flashAttention: false,
                evalBatchSize: null,
                numExperts: null,
                offloadKvCacheToGpu: null,
            });
        });
    });

    it('associates every load-settings hint with its tooltip text', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminLmStudioModels).mockResolvedValue({
            message: null,
            models: [
                { id: 'local-llm', type: 'llm', state: 'not-loaded', quantization: 'Q4', size_bytes: null },
            ],
        });

        renderSection(<LmStudioModelsSection serviceId={2} />);
        await openLoadSettings(user, 'local-llm');

        const expected = [
            ['About context length', 'Tokens of conversation'],
            ['About flash attention', 'Default lets LM Studio decide'],
            ['About KV cache placement', 'GPU keeps the cache'],
            ['About eval batch size', 'Prompt tokens processed'],
            ['About expert count', 'Only for Mixture-of-Experts'],
        ];
        const ids = expected.map(([label, text]) => {
            const icon = screen.getByLabelText(label);
            const id = icon.getAttribute('aria-describedby') ?? '';
            expect(id).not.toBe('');

            const tooltip = document.getElementById(id);
            expect(tooltip).not.toBeNull();
            expect(tooltip).toHaveTextContent(text);

            return id;
        });

        expect(new Set(ids).size).toBe(expected.length);
    });

    it('requests LM Studio memory estimate on demand for the drafted context', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminLmStudioModels).mockResolvedValue({
            message: null,
            models: [
                {
                    id: 'local-llm',
                    type: 'llm',
                    state: 'not-loaded',
                    quantization: 'Q4',
                    size_bytes: 21474836480,
                    max_context_length: 32768,
                },
            ],
            load_timeout_ms: 180000,
        });
        vi.mocked(estimateAdminLmStudioModel).mockResolvedValue({
            estimate: {
                model: 'local-llm',
                context_length: 32768,
                gpu_memory_bytes: 27217567744,
                total_memory_bytes: 27217567744,
                confidence: 'LOW',
                message: 'This model may be loaded based on your resource guardrails settings.',
            },
            message: null,
        });

        renderSection(<LmStudioModelsSection serviceId={2} />);

        expect(await screen.findByRole('button', { name: 'Estimate memory for local-llm' })).toBeInTheDocument();
        expect(estimateAdminLmStudioModel).not.toHaveBeenCalled();

        await openLoadSettings(user, 'local-llm');
        await user.type(screen.getByLabelText('Context length'), '32768');
        await user.click(screen.getByRole('button', { name: 'Save settings' }));
        await user.click(screen.getByRole('button', { name: 'Estimate memory for local-llm' }));

        await waitFor(() => {
            expect(estimateAdminLmStudioModel).toHaveBeenCalledWith(2, 'local-llm', 32768);
        });
        expect(await screen.findByText('LM Studio estimate')).toBeInTheDocument();
        expect(screen.getByText(/GiB total/)).toBeInTheDocument();
        expect(screen.getByText(/LOW confidence/)).toBeInTheDocument();
        expect(screen.getByText(/fits in 30\.0 GiB usable/)).toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: 'Load local-llm' }));

        await waitFor(() => {
            expect(loadAdminLmStudioModel).toHaveBeenCalledWith(2, 'local-llm', true, {
                contextLength: 32768,
                flashAttention: null,
                evalBatchSize: null,
                numExperts: null,
                offloadKvCacheToGpu: null,
            });
        });
        expect(estimateAdminLmStudioModel).toHaveBeenCalledTimes(1);
    });

    it('runs an agent load only after its LM Studio estimate fits', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminLmStudioModels).mockResolvedValue({
            message: null,
            models: [
                {
                    id: 'local-llm',
                    type: 'llm',
                    state: 'not-loaded',
                    quantization: 'Q4',
                    size_bytes: 33285996544,
                    max_context_length: 32768,
                },
            ],
            load_timeout_ms: 180000,
        });
        vi.mocked(estimateAdminLmStudioModel).mockResolvedValue({
            estimate: {
                model: 'local-llm',
                context_length: 32768,
                total_memory_bytes: 26843545600,
                confidence: 'LOW',
                message: 'This model may be loaded based on your resource guardrails settings.',
            },
            message: null,
        });

        renderSection(<LmStudioModelsSection serviceId={2} />);

        expect(await screen.findByText("Won't fit in 30.0 GiB usable")).toBeInTheDocument();
        const loadButton = await screen.findByRole('button', { name: 'Load local-llm' });
        expect(loadButton.textContent).toBe('Load');

        await openLoadSettings(user, 'local-llm');
        await user.type(screen.getByLabelText('Context length'), '32768');
        await user.click(screen.getByRole('button', { name: 'Save settings' }));
        await user.click(loadButton);

        await waitFor(() => {
            expect(estimateAdminLmStudioModel).toHaveBeenCalledWith(2, 'local-llm', 32768);
        });
        await waitFor(() => {
            expect(loadAdminLmStudioModel).toHaveBeenCalledWith(2, 'local-llm', true, {
                contextLength: 32768,
                flashAttention: null,
                evalBatchSize: null,
                numExperts: null,
                offloadKvCacheToGpu: null,
            });
        });
        expect(screen.queryByText('Memory check')).not.toBeInTheDocument();
    });

    it('requires an explicit override when the LM Studio estimate exceeds usable memory', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminLmStudioModels).mockResolvedValue({
            message: null,
            models: [
                {
                    id: 'local-llm',
                    type: 'llm',
                    state: 'not-loaded',
                    quantization: 'Q4',
                    size_bytes: null,
                    max_context_length: 32768,
                },
            ],
            load_timeout_ms: 180000,
        });
        vi.mocked(estimateAdminLmStudioModel).mockResolvedValue({
            estimate: {
                model: 'local-llm',
                context_length: 32768,
                total_memory_bytes: 35433480192,
                confidence: 'LOW',
                message: 'This model may be loaded based on your resource guardrails settings.',
            },
            message: null,
        });

        renderSection(<LmStudioModelsSection serviceId={2} />);

        await openLoadSettings(user, 'local-llm');
        await user.type(screen.getByLabelText('Context length'), '32768');
        await user.click(screen.getByRole('button', { name: 'Save settings' }));
        await user.click(screen.getByRole('button', { name: 'Load local-llm' }));

        expect(await screen.findByText('Memory check')).toBeInTheDocument();
        expect(screen.getByText(/LM Studio estimates 33\.0 GiB at 32,768 context, but only 30\.0 GiB is usable after the 2\.00 GiB memory reserve\./)).toBeInTheDocument();
        expect(loadAdminLmStudioModel).not.toHaveBeenCalled();

        await user.click(screen.getByRole('button', { name: 'Load anyway' }));

        await waitFor(() => {
            expect(loadAdminLmStudioModel).toHaveBeenCalledWith(2, 'local-llm', true, {
                contextLength: 32768,
                flashAttention: null,
                evalBatchSize: null,
                numExperts: null,
                offloadKvCacheToGpu: null,
            });
        });
    });

    it('estimates the target and swaps it in as one agent operation', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminLmStudioModels).mockResolvedValue({
            message: null,
            models: [
                { id: 'local-llm', type: 'llm', state: 'loaded', quantization: 'Q4', size_bytes: 21474836480 },
                {
                    id: 'local-tts',
                    type: 'llm',
                    state: 'not-loaded',
                    quantization: 'Q4',
                    size_bytes: null,
                    max_context_length: 32768,
                },
            ],
            load_timeout_ms: 180000,
        });
        vi.mocked(estimateAdminLmStudioModel).mockResolvedValue({
            estimate: {
                model: 'local-tts',
                context_length: 8192,
                total_memory_bytes: 21474836480,
                confidence: 'LOW',
                message: null,
            },
            message: null,
        });

        renderSection(<LmStudioModelsSection serviceId={2} />);

        await openLoadSettings(user, 'local-tts');
        await user.type(screen.getByLabelText('Context length'), '8192');
        await user.click(screen.getByRole('button', { name: 'Save settings' }));
        await user.click(screen.getByRole('button', { name: 'Swap in local-tts for local-llm' }));

        await waitFor(() => {
            expect(estimateAdminLmStudioModel).toHaveBeenCalledWith(2, 'local-tts', 8192);
        });
        await waitFor(() => {
            expect(swapAdminLmStudioModel).toHaveBeenCalledWith(2, 'local-tts', 'local-llm', {
                contextLength: 8192,
                flashAttention: null,
                evalBatchSize: null,
                numExperts: null,
                offloadKvCacheToGpu: null,
            });
        });
        expect(loadAdminLmStudioModel).not.toHaveBeenCalled();
        expect(unloadAdminLmStudioModel).not.toHaveBeenCalled();
    });

    it('polls one operation while a model swap is running', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminLmStudioModels).mockResolvedValue({
            message: null,
            models: [
                { id: 'local-llm', type: 'llm', state: 'loaded', quantization: 'Q4', size_bytes: 42949672960 },
                { id: 'local-tts', type: 'llm', state: 'not-loaded', quantization: 'Q4', size_bytes: null },
            ],
            load_timeout_ms: 180000,
        });
        vi.mocked(estimateAdminLmStudioModel).mockResolvedValue({
            estimate: {
                model: 'local-tts',
                total_memory_bytes: 21474836480,
            },
            message: null,
        });
        vi.mocked(swapAdminLmStudioModel).mockResolvedValue({
            operation: operation('swap', 'running'),
            result: null,
        });
        vi.mocked(getAdminLmStudioOperation)
            .mockResolvedValueOnce(operation('swap', 'running'))
            .mockResolvedValue(operation('swap'));

        renderSection(<LmStudioModelsSection serviceId={2} pollIntervalMs={10} />);

        await user.click(await screen.findByRole('button', { name: 'Swap in local-tts for local-llm' }));

        expect(await screen.findByText(/Swapping local-tts in/)).toBeInTheDocument();
        await waitFor(() => {
            expect(getAdminLmStudioOperation).toHaveBeenCalledWith(2, operation('swap').id);
        });
        await waitFor(() => {
            expect(screen.queryByText(/Swapping local-tts in/)).not.toBeInTheDocument();
        }, { timeout: 2_000 });
        expect(swapAdminLmStudioModel).toHaveBeenCalledTimes(1);
    });

    it('requires confirmation when a swap has no memory estimate', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminLmStudioModels).mockResolvedValue({
            message: null,
            models: [
                { id: 'local-llm', type: 'llm', state: 'loaded', quantization: 'Q4', size_bytes: null },
                { id: 'local-tts', type: 'llm', state: 'not-loaded', quantization: 'Q4', size_bytes: null },
            ],
            load_timeout_ms: 180000,
        });
        vi.mocked(estimateAdminLmStudioModel).mockResolvedValue({
            estimate: null,
            message: 'The LM Studio CLI is unavailable, so no memory estimate can be made.',
        });

        renderSection(<LmStudioModelsSection serviceId={2} />);

        await user.click(await screen.findByRole('button', { name: 'Swap in local-tts for local-llm' }));

        expect(await screen.findByText('Memory check')).toBeInTheDocument();
        expect(screen.getByText(/could not estimate local-tts/)).toBeInTheDocument();
        expect(swapAdminLmStudioModel).not.toHaveBeenCalled();

        await user.click(screen.getByRole('button', { name: 'Swap anyway' }));

        await waitFor(() => {
            expect(swapAdminLmStudioModel).toHaveBeenCalledWith(2, 'local-tts', 'local-llm', {
                contextLength: null,
                flashAttention: null,
                evalBatchSize: null,
                numExperts: null,
                offloadKvCacheToGpu: null,
            });
        });
    });

    it('requires confirmation when the target cannot fit on the host at all', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminLmStudioModels).mockResolvedValue({
            message: null,
            models: [
                { id: 'local-llm', type: 'llm', state: 'loaded', quantization: 'Q4', size_bytes: 42949672960 },
                { id: 'local-tts', type: 'llm', state: 'not-loaded', quantization: 'Q4', size_bytes: null },
            ],
            load_timeout_ms: 180000,
        });
        vi.mocked(estimateAdminLmStudioModel).mockResolvedValue({
            estimate: {
                model: 'local-tts',
                context_length: 32768,
                total_memory_bytes: 75161927680,
            },
            message: null,
        });

        renderSection(<LmStudioModelsSection serviceId={2} />);

        await user.click(await screen.findByRole('button', { name: 'Swap in local-tts for local-llm' }));

        expect(await screen.findByText(/would leave at most 62\.0 GiB usable/)).toBeInTheDocument();
        expect(swapAdminLmStudioModel).not.toHaveBeenCalled();

        await user.click(screen.getByRole('button', { name: 'Swap anyway' }));

        await waitFor(() => {
            expect(swapAdminLmStudioModel).toHaveBeenCalledTimes(1);
        });
    });

    it('does not offer a swap when more than one model is loaded', async () => {
        vi.mocked(getAdminLmStudioModels).mockResolvedValue({
            message: null,
            models: [
                { id: 'local-llm', type: 'llm', state: 'loaded', quantization: 'Q4', size_bytes: null },
                { id: 'local-tts', type: 'llm', state: 'loaded', quantization: 'Q4', size_bytes: null },
                { id: 'local-small', type: 'llm', state: 'not-loaded', quantization: 'Q4', size_bytes: null },
            ],
            load_timeout_ms: 180000,
        });

        renderSection(<LmStudioModelsSection serviceId={2} />);

        expect(await screen.findByRole('button', { name: 'Load local-small' })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /^Swap in / })).not.toBeInTheDocument();
    });

    it('loads when the LM Studio estimate is unavailable', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminLmStudioModels).mockResolvedValue({
            message: null,
            models: [{ id: 'local-llm', type: 'llm', state: 'not-loaded', quantization: 'Q4', size_bytes: null }],
            load_timeout_ms: 180000,
        });
        vi.mocked(estimateAdminLmStudioModel).mockResolvedValue({
            estimate: null,
            message: 'The LM Studio CLI is unavailable, so no memory estimate can be made.',
        });

        renderSection(<LmStudioModelsSection serviceId={2} />);

        await user.click(await screen.findByRole('button', { name: 'Load local-llm' }));

        await waitFor(() => {
            expect(estimateAdminLmStudioModel).toHaveBeenCalledWith(2, 'local-llm', null);
        });
        await waitFor(() => {
            expect(loadAdminLmStudioModel).toHaveBeenCalledWith(2, 'local-llm', false, {
                contextLength: null,
                flashAttention: null,
                evalBatchSize: null,
                numExperts: null,
                offloadKvCacheToGpu: null,
            });
        });
        expect(await screen.findByText(/LM Studio CLI is unavailable/)).toBeInTheDocument();
    });

    it('shows the host agent effective load timeout from the inventory', async () => {
        vi.mocked(getAdminLmStudioModels).mockResolvedValue({
            message: null,
            models: [],
            load_timeout_ms: 180000,
        });

        renderSection(<LmStudioModelsSection serviceId={2} />);

        expect(await screen.findByText(/Effective agent load timeout: 3 minutes/)).toBeInTheDocument();
    });

    it('uses an unload-specific message when the operation times out without one', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminLmStudioModels).mockResolvedValue({
            message: null,
            models: [{ id: 'local-llm', type: 'llm', state: 'loaded', quantization: 'Q4', size_bytes: null }],
        });
        vi.mocked(unloadAdminLmStudioModel).mockResolvedValue({
            operation: operation('unload', 'running'),
            result: null,
        });
        vi.mocked(getAdminLmStudioOperation).mockResolvedValue({
            ...operation('unload'),
            state: 'failed' as const,
            error_code: 'upstream_timeout',
            message: null,
        });

        renderSection(<LmStudioModelsSection serviceId={2} pollIntervalMs={10} />);

        await user.click(await screen.findByRole('button', { name: 'Unload local-llm' }));

        await waitFor(() => {
            expect(toast.error).toHaveBeenCalledWith(
                'LM Studio did not answer before the unload timeout. The model may still be loaded.'
            );
        });
    });

    it('unloads a loaded model from the inventory table', async () => {
        const user = userEvent.setup();
        vi.mocked(getAdminLmStudioModels).mockResolvedValue({
            message: null,
            models: [{ id: 'local-llm', type: 'llm', state: 'loaded', quantization: 'Q4', size_bytes: null }],
        });

        renderSection(<LmStudioModelsSection serviceId={2} />);

        await user.click(await screen.findByRole('button', { name: 'Unload local-llm' }));

        await waitFor(() => {
            expect(unloadAdminLmStudioModel).toHaveBeenCalledWith(2, 'local-llm');
        });
    });

    it('surfaces a load failure without claiming the model is in memory', async () => {
        vi.mocked(getAdminLmStudioModels).mockResolvedValue({
            message: null,
            models: [{ id: 'local-llm', type: 'llm', state: 'not-loaded', quantization: null, size_bytes: null }],
        });
        vi.mocked(loadAdminLmStudioModel).mockResolvedValue({
            operation: null,
            result: {
                message: 'LM Studio does not support model load or unload requests. Update LM Studio to 0.4.0 or newer.',
                model: null,
                status: null,
                instance_id: null,
                load_time_seconds: null,
            },
        });

        renderSection(<LmStudioModelsSection serviceId={2} />);

        const user = userEvent.setup();
        await user.click(await screen.findByRole('button', { name: 'Load local-llm' }));

        await waitFor(() => {
            expect(loadAdminLmStudioModel).toHaveBeenCalled();
        });
        expect(await screen.findByText('Not loaded')).toBeInTheDocument();
    });

    it('renders CPU, memory and GPU load reported by the host agent', async () => {
        renderSection(<HostMetricsSection />);

        expect(await screen.findByText('22.0%')).toBeInTheDocument();
        expect(screen.getByText('Normal')).toBeInTheDocument();
        expect(screen.getByText('18.0%')).toBeInTheDocument();
        expect(screen.getByText(/Load average 3.15 \/ 4.60 \/ 3.80/)).toBeInTheDocument();
        expect(screen.getByText(/32.0 GiB available of 64.0 GiB/)).toBeInTheDocument();
        expect(screen.getByText(/1.00 GiB GPU memory/)).toBeInTheDocument();
        expect(screen.getByText('Example GPU')).toBeInTheDocument();
    });

    it('explains unavailable host metrics instead of showing zero load', async () => {
        vi.mocked(getAgentMetrics).mockRejectedValue(new Error('agent disabled'));

        renderSection(<HostMetricsSection />);

        expect(await screen.findByText(/Host metrics are unavailable/)).toBeInTheDocument();
        expect(screen.queryByText('0.0%')).not.toBeInTheDocument();
    });

    it('shows the Panel error message for Axios-style host metric failures', async () => {
        vi.mocked(getAgentMetrics).mockRejectedValue({
            isAxiosError: true,
            message: 'Request failed with status code 502',
            response: {
                status: 502,
                data: {
                    error: {
                        code: 'transport_error',
                        message: 'The host agent metrics could not be read.',
                    },
                },
            },
        });

        renderSection(<HostMetricsSection />);

        expect(await screen.findByText(
            'Host metrics are unavailable. The host agent metrics could not be read.'
        )).toBeInTheDocument();
        expect(screen.queryByText(/Request failed with status code 502/)).not.toBeInTheDocument();
    });

    it('does not report missing gateway aliases on the Access tab while models load', () => {
        vi.mocked(getAdminLiteLlmKeys).mockReturnValue(
            new Promise<Awaited<ReturnType<typeof getAdminLiteLlmKeys>>>(() => {})
        );

        renderSection(
            <AccessKeysSection service={agent} models={[]} modelsLoading adminUrl={null} />
        );

        expect(screen.getByText('Reading access keys…')).toBeInTheDocument();
        expect(screen.queryByText(/Model aliases are unavailable/)).not.toBeInTheDocument();
        expect(screen.queryByText(/gateway reports no model aliases/)).not.toBeInTheDocument();
        expect(screen.queryByText(/gateway model list could not be read/)).not.toBeInTheDocument();
        expect(screen.getByRole('button', { name: 'Create key' })).toBeDisabled();
    });

    it('explains a failed gateway model list instead of claiming there are no aliases', async () => {
        renderSection(
            <AccessKeysSection service={agent} models={[]} modelsError adminUrl={null} />
        );

        expect(await screen.findByText('No access keys created by NuLaunchpad yet.')).toBeInTheDocument();
        expect(screen.getByText(
            'The gateway model list could not be read, so new keys cannot be created yet.'
        )).toBeInTheDocument();
        expect(screen.queryByText(/gateway reports no model aliases/)).not.toBeInTheDocument();
    });

    it('shows a reading state for ComfyUI access keys before the key list settles', () => {
        vi.mocked(getAdminAccessKeys).mockReturnValue(
            new Promise<Awaited<ReturnType<typeof getAdminAccessKeys>>>(() => {})
        );

        renderSection(<ComfyUiAccessKeysSection service={comfyAgent} />);

        expect(screen.getByText('Reading access keys…')).toBeInTheDocument();
        expect(screen.queryByText('No access keys created by NuLaunchpad yet.')).not.toBeInTheDocument();
        expect(screen.queryByText('Access keys are unavailable')).not.toBeInTheDocument();
    });
});
