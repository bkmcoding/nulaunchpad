import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ServiceLinkCard } from '../src/client/components/ServiceLinkCard';
import type { LaunchpadService } from '../src/client/types';

const service: LaunchpadService = {
    id: 1,
    label: 'Jellyfin',
    kind: 'link',
    url: 'http://jellyfin.lan:8096',
    server_uuid: null,
    icon: 'film',
    group_label: 'Media',
    sort_order: 1,
    health_enabled: true,
    allow_private: true,
};

describe('ServiceLinkCard', () => {
    it('renders a safe external link and health latency', () => {
        render(
            <ServiceLinkCard
                service={service}
                health={{
                    state: 'up',
                    http_status: 200,
                    latency_ms: 24,
                    checked_at: 'now',
                    message: null,
                }}
            />
        );

        const link = screen.getByRole('link', { name: /jellyfin/i });
        expect(link).toHaveAttribute('href', 'http://jellyfin.lan:8096');
        expect(link).toHaveAttribute('target', '_blank');
        expect(link).toHaveAttribute('rel', 'noreferrer');
        expect(screen.getByText('Up')).toBeInTheDocument();
        expect(screen.getByText('HTTP 200 · 24 ms')).toBeInTheDocument();
        expect(screen.getByText('jellyfin.lan:8096')).toBeInTheDocument();
    });

    it('renders unknown differently from down and keeps the diagnostic visible', () => {
        const { rerender } = render(
            <ServiceLinkCard
                service={service}
                health={{
                    state: 'unknown',
                    http_status: null,
                    latency_ms: null,
                    checked_at: 'now',
                    message: 'The target hostname could not be resolved from the Panel host.',
                }}
            />
        );

        expect(screen.getByText('Unknown')).toBeInTheDocument();
        expect(
            screen.getByText('The target hostname could not be resolved from the Panel host.')
        ).toBeInTheDocument();
        expect(screen.queryByText('Down')).not.toBeInTheDocument();

        rerender(
            <ServiceLinkCard
                service={service}
                health={{
                    state: 'down',
                    http_status: 502,
                    latency_ms: 41,
                    checked_at: 'now',
                    message: null,
                }}
            />
        );

        expect(screen.getByText('Down')).toBeInTheDocument();
        expect(screen.getByText('HTTP 502 · 41 ms')).toBeInTheDocument();

        rerender(
            <ServiceLinkCard
                service={service}
                health={{
                    state: 'down',
                    http_status: null,
                    latency_ms: 3000,
                    checked_at: 'now',
                    message: null,
                }}
            />
        );

        expect(screen.getByText('Down')).toBeInTheDocument();
        expect(screen.getByText('Unreachable')).toBeInTheDocument();
        expect(screen.queryByText('3000 ms')).not.toBeInTheDocument();
    });

    it('says Not monitored when health is disabled', () => {
        render(
            <ServiceLinkCard
                service={{ ...service, health_enabled: false }}
                health={undefined}
            />
        );

        expect(screen.getByText('Not monitored')).toBeInTheDocument();
    });

    it('opens the details action without changing the external link', async () => {
        const onDetails = vi.fn();
        const user = userEvent.setup();

        render(
            <ServiceLinkCard
                service={service}
                health={undefined}
                onDetails={onDetails}
            />
        );

        await user.click(screen.getByRole('button', { name: 'View details for Jellyfin' }));

        expect(onDetails).toHaveBeenCalledTimes(1);
        expect(screen.getByRole('link', { name: /jellyfin/i })).toHaveAttribute(
            'href',
            'http://jellyfin.lan:8096'
        );
    });
});
