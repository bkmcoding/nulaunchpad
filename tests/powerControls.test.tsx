import { describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { PowerControls } from '../src/client/components/PowerControls';

describe('PowerControls', () => {
    it('shows only Stop for a running server and confirms the signal', async () => {
        const user = userEvent.setup();
        const onPower = vi.fn();

        render(
            <PowerControls
                state="running"
                canStart
                canStop
                isPending={false}
                onPower={onPower}
            />
        );

        expect(screen.queryByRole('button', { name: /^start$/i })).not.toBeInTheDocument();
        await user.click(screen.getByRole('button', { name: /^stop$/i }));

        expect(screen.getByRole('dialog', { name: 'Stop this server?' })).toBeInTheDocument();
        expect(onPower).not.toHaveBeenCalled();

        await user.click(screen.getByRole('button', { name: 'Stop server' }));
        expect(onPower).toHaveBeenCalledWith('stop');
    });

    it('shows Start for a stopped server only when start is granted', async () => {
        const user = userEvent.setup();
        const onPower = vi.fn();

        const { rerender } = render(
            <PowerControls
                state="stopped"
                canStart={false}
                canStop
                isPending={false}
                onPower={onPower}
            />
        );

        expect(screen.queryByRole('button')).not.toBeInTheDocument();

        rerender(
            <PowerControls
                state="stopped"
                canStart
                canStop={false}
                isPending={false}
                onPower={onPower}
            />
        );

        await user.click(screen.getByRole('button', { name: /^start$/i }));
        await user.click(screen.getByRole('button', { name: 'Start server' }));
        expect(onPower).toHaveBeenCalledWith('start');
    });

    it('disables confirmation while a request is pending', async () => {
        const user = userEvent.setup();

        render(
            <PowerControls
                state="running"
                canStart
                canStop
                isPending
                onPower={vi.fn()}
            />
        );

        expect(screen.getByRole('button', { name: /^stop$/i })).toBeDisabled();
        await user.click(screen.getByRole('button', { name: /^stop$/i }));
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    });
});
