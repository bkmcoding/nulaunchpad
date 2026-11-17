import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ServerServiceCard } from '../src/client/components/ServerServiceCard';
import { sendPower } from '../src/client/api';
import type { LaunchpadService } from '../src/client/types';
import { makeServer } from './helpers';

vi.mock('../src/client/api', () => ({
    sendPower: vi.fn(),
}));

const server = makeServer();
const service: LaunchpadService = {
    id: 2,
    label: 'Valheim',
    kind: 'pterodactyl',
    url: null,
    server_uuid: server.attributes.uuid,
    icon: 'gamepad-2',
    group_label: 'Game servers',
    sort_order: 1,
    health_enabled: false,
    allow_private: false,
};

function renderCard(onDetails?: () => void) {
    const client = new QueryClient({
        defaultOptions: {
            queries: { retry: false },
            mutations: { retry: false },
        },
    });

    return render(
        <QueryClientProvider client={client}>
            <ServerServiceCard
                service={service}
                server={server}
                permissions={{
                    [server.attributes.uuid]: { start: true, stop: true },
                }}
                onDetails={onDetails}
            />
        </QueryClientProvider>
    );
}

beforeEach(() => {
    vi.mocked(sendPower).mockReset();
});

describe('ServerServiceCard', () => {
    it('shows a readable inline error when the power request fails', async () => {
        const user = userEvent.setup();
        vi.mocked(sendPower).mockRejectedValue(new Error('The server is already stopping.'));

        renderCard();

        await user.click(screen.getByRole('button', { name: /^stop$/i }));
        await user.click(screen.getByRole('button', { name: 'Stop server' }));

        await waitFor(() => {
            expect(screen.getByRole('alert')).toHaveTextContent('The server is already stopping.');
        });
        expect(screen.getByText('Power action failed')).toBeInTheDocument();
        expect(sendPower).toHaveBeenCalledWith(server.attributes.uuid, 'stop');
    });

    it('opens the read-only details action', async () => {
        const onDetails = vi.fn();
        const user = userEvent.setup();

        renderCard(onDetails);

        await user.click(screen.getByRole('button', { name: 'View details for Valheim' }));

        expect(onDetails).toHaveBeenCalledTimes(1);
    });
});
