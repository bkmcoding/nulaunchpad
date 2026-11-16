import { useState } from 'react';
import { Button, Dialog } from '@pterodactyl/sdk';
import { Play, Square } from 'lucide-react';
import type { PowerSignal, ServerState } from '../types';

export function PowerControls({
    state,
    canStart,
    canStop,
    isPending,
    onPower,
}: {
    state: ServerState;
    canStart: boolean;
    canStop: boolean;
    isPending: boolean;
    onPower: (signal: PowerSignal) => void;
}) {
    const [pendingSignal, setPendingSignal] = useState<PowerSignal | null>(null);

    const startAvailable = canStart && (state === 'stopped' || state === 'offline');
    const stopAvailable = canStop && (state === 'running' || state === 'starting' || state === 'stopping');

    if (!startAvailable && !stopAvailable) {
        return null;
    }

    const confirm = () => {
        if (!pendingSignal) {
            return;
        }

        onPower(pendingSignal);
        setPendingSignal(null);
    };

    return (
        <div className="nlp:flex nlp:items-center nlp:gap-2">
            {startAvailable && (
                <Button
                    size="small"
                    color="green"
                    disabled={isPending}
                    onClick={() => setPendingSignal('start')}
                >
                    <Play className="nlp:size-4" aria-hidden />
                    Start
                </Button>
            )}
            {stopAvailable && (
                <Button
                    size="small"
                    color="red"
                    disabled={isPending}
                    onClick={() => setPendingSignal('stop')}
                >
                    <Square className="nlp:size-4" aria-hidden />
                    Stop
                </Button>
            )}

            <Dialog
                open={pendingSignal !== null}
                onClose={() => setPendingSignal(null)}
                title={pendingSignal === 'start' ? 'Start this server?' : 'Stop this server?'}
                description={
                    pendingSignal === 'start'
                        ? 'The Panel will send a start signal. The server may take a few moments to become ready.'
                        : 'The Panel will ask the server to stop gracefully. Unsaved world data may still be at risk if the process ignores the signal.'
                }
            >
                <Dialog.Footer>
                    <Button isSecondary disabled={isPending} onClick={() => setPendingSignal(null)}>
                        Cancel
                    </Button>
                    <Button
                        color={pendingSignal === 'start' ? 'green' : 'red'}
                        isLoading={isPending}
                        onClick={confirm}
                    >
                        {pendingSignal === 'start' ? 'Start server' : 'Stop server'}
                    </Button>
                </Dialog.Footer>
            </Dialog>
        </div>
    );
}
