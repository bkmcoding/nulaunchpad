import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AgentServiceCard } from '../src/client/components/AgentServiceCard';
import type { LaunchpadService } from '../src/client/types';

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
    agent_actions: ['health'],
    can_control: false,
    agent_operation: null,
};

const renderCard = (value: LaunchpadService) => render(
    <QueryClientProvider client={new QueryClient()}>
        <AgentServiceCard
            service={value}
            health={{
                state: 'up',
                http_status: 200,
                latency_ms: 12,
                checked_at: '2026-11-15T00:00:00Z',
                message: null,
            }}
        />
    </QueryClientProvider>
);

describe('AgentServiceCard', () => {
    it('renders state and health without control buttons for a read-only mapping', () => {
        renderCard(service);

        expect(screen.getByText('Local LLM')).toBeInTheDocument();
        expect(screen.getByText('Running')).toBeInTheDocument();
        expect(screen.getByText('Up')).toBeInTheDocument();
        expect(screen.getByText('Read-only host agent')).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /start|stop/i })).not.toBeInTheDocument();
    });

    it('offers start for a stopped controllable service and confirms before dispatch', async () => {
        renderCard({
            ...service,
            agent_state: 'stopped',
            agent_actions: ['health', 'start', 'stop'],
            can_control: true,
        });

        const start = screen.getByRole('button', { name: /start/i });
        await userEvent.click(start);

        expect(screen.getByText('Start this LaunchAgent?')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /start service/i })).toBeInTheDocument();
    });

    it('shows an unresolved outcome without enabling a new action', () => {
        renderCard({
            ...service,
            agent_state: 'running',
            agent_actions: ['health', 'start', 'stop'],
            can_control: true,
            agent_operation: {
                id: '5b2f6c1e-3a4d-4e5f-8a7b-1c2d3e4f5a6b',
                service_id: 9,
                action: 'start',
                state: 'unknown',
                error_code: 'dispatch_outcome_unknown',
                message: 'The control outcome could not be determined.',
                created_at: '2026-11-15T00:00:00Z',
                finished_at: '2026-11-15T00:01:00Z',
                acknowledged_at: null,
                can_acknowledge: true,
            },
        });

        expect(screen.getByText('Outcome unknown')).toBeInTheDocument();
        expect(screen.getByRole('button', { name: /acknowledge/i })).toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /start/i })).not.toBeInTheDocument();
        expect(screen.queryByRole('button', { name: /stop/i })).not.toBeInTheDocument();
    });
});
