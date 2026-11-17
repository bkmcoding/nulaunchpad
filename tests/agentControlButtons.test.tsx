import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { toast } from '@pterodactyl/sdk';
import { AgentControlButtons } from '../src/client/components/AgentControlButtons';
import type { AgentOperation, LaunchpadService } from '../src/client/types';
import {
    acknowledgeAgentOperation,
    getAgentOperation,
    sendAgentAction,
} from '../src/client/api';

vi.mock('../src/client/api', () => ({
    sendAgentAction: vi.fn(),
    getAgentOperation: vi.fn(),
    acknowledgeAgentOperation: vi.fn(),
}));

const service: LaunchpadService = {
    id: 9,
    label: 'Local LLM',
    kind: 'agent',
    url: null,
    server_uuid: null,
    icon: null,
    group_label: 'AI',
    sort_order: 1,
    health_enabled: true,
    allow_private: false,
    agent_state: 'running',
    agent_actions: ['health', 'start', 'stop'],
    can_control: true,
    control_unavailable_reason: null,
    agent_operation: null,
};

const operation = (overrides: Partial<AgentOperation> = {}): AgentOperation => ({
    id: 'operation-1',
    service_id: 9,
    action: 'start',
    state: 'accepted',
    error_code: null,
    message: null,
    created_at: '2026-11-15T00:00:00Z',
    finished_at: null,
    acknowledged_at: null,
    can_acknowledge: false,
    ...overrides,
});

function renderControls(value: LaunchpadService) {
    return render(
        <QueryClientProvider
            client={new QueryClient({
                defaultOptions: {
                    queries: { retry: false },
                    mutations: { retry: false },
                },
            })}
        >
            <AgentControlButtons service={value} />
        </QueryClientProvider>
    );
}

beforeEach(() => {
    vi.mocked(getAgentOperation).mockResolvedValue(operation({
        state: 'noop',
        finished_at: '2026-11-15T00:01:00Z',
    }));
    vi.mocked(sendAgentAction).mockResolvedValue(operation());
    vi.mocked(acknowledgeAgentOperation).mockResolvedValue(operation({
        state: 'unknown',
        acknowledged_at: '2026-11-15T00:02:00Z',
        can_acknowledge: false,
    }));
});

describe('AgentControlButtons', () => {
    it('polls an active operation to a terminal state', async () => {
        renderControls({
            ...service,
            agent_state: 'starting',
            agent_operation: operation(),
        });

        expect(screen.getByRole('button', { name: /^start$/i })).toBeDisabled();
        expect(screen.getByRole('button', { name: /^stop$/i })).toBeDisabled();

        await waitFor(() => {
            expect(getAgentOperation).toHaveBeenCalledWith('operation-1');
        });
    });

    it('acknowledges an unresolved operation', async () => {
        const user = userEvent.setup();
        renderControls({
            ...service,
            agent_operation: operation({
                state: 'unknown',
                error_code: 'dispatch_outcome_unknown',
                message: 'The control outcome could not be determined.',
                finished_at: '2026-11-15T00:01:00Z',
                can_acknowledge: true,
            }),
        });

        await user.click(screen.getByRole('button', { name: /acknowledge/i }));

        await waitFor(() => {
            expect(acknowledgeAgentOperation).toHaveBeenCalledWith('operation-1');
        });
        expect(toast.success).toHaveBeenCalledWith('Unresolved outcome acknowledged.');
    });

    it('closes the confirmation after accepting a stop request', async () => {
        const user = userEvent.setup();
        renderControls(service);

        await user.click(screen.getByRole('button', { name: /^stop$/i }));
        expect(
            screen.getByRole('dialog', { name: /stop this launchagent/i })
        ).toBeInTheDocument();

        await user.click(screen.getByRole('button', { name: 'Stop service' }));

        await waitFor(() => {
            expect(sendAgentAction).toHaveBeenCalledWith(9, 'stop');
        });
        await waitFor(() => {
            expect(
                screen.queryByRole('dialog', { name: /stop this launchagent/i })
            ).not.toBeInTheDocument();
        });
    });

    it('reports a failed dispatch and re-enables the action', async () => {
        const user = userEvent.setup();
        vi.mocked(sendAgentAction).mockRejectedValue(
            new Error('The host agent refused the action.')
        );
        renderControls(service);

        await user.click(screen.getByRole('button', { name: /^stop$/i }));
        await user.click(screen.getByRole('button', { name: 'Stop service' }));

        await waitFor(() => {
            expect(sendAgentAction).toHaveBeenCalledWith(9, 'stop');
        });
        await waitFor(() => {
            expect(toast.error).toHaveBeenCalledWith('The host agent refused the action.');
        });
        expect(screen.getByRole('button', { name: /^stop$/i })).toBeEnabled();
    });
});
