import { Badge } from '@pterodactyl/sdk';
import { stateLabel, stateTone } from '../logic';
import type { ServerState } from '../types';

export function StatusBadge({ state }: { state: ServerState }) {
    return (
        <Badge tone={stateTone(state)} variant="soft">
            {stateLabel(state)}
        </Badge>
    );
}
