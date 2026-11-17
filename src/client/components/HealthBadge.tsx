import { Badge } from '@pterodactyl/sdk';
import { CircleAlert, CircleCheck, CircleHelp, CircleX } from 'lucide-react';
import { healthLabel, healthTone } from '../logic';
import type { HealthResult, HealthState } from '../types';

const icons = {
    up: CircleCheck,
    degraded: CircleAlert,
    down: CircleX,
    unknown: CircleHelp,
    unavailable: CircleHelp,
    error: CircleX,
} satisfies Record<HealthState, typeof CircleHelp>;

const iconColors: Record<HealthState, string> = {
    up: 'nlp:text-success',
    degraded: 'nlp:text-warning',
    down: 'nlp:text-destructive',
    unknown: 'nlp:text-muted-foreground',
    unavailable: 'nlp:text-muted-foreground',
    error: 'nlp:text-destructive',
};

export function HealthBadge({
    result,
    enabled,
}: {
    result: HealthResult | undefined;
    enabled: boolean;
}) {
    if (!enabled) {
        return (
            <Badge tone="neutral" variant="soft">
                Not monitored
            </Badge>
        );
    }

    if (!result) {
        return (
            <Badge tone="neutral" variant="soft">
                Checking…
            </Badge>
        );
    }

    const Icon = icons[result.state];
    const detail = healthDetail(result);

    return (
        <span
            className="nlp:inline-flex nlp:max-w-full nlp:items-center nlp:gap-2"
            title={result.message ?? undefined}
        >
            <span className="nlp:inline-flex nlp:items-center nlp:gap-1.5">
                <Icon className={`nlp:size-3.5 nlp:shrink-0 ${iconColors[result.state]}`} aria-hidden />
                <Badge tone={healthTone(result.state)} variant="soft">
                    {healthLabel(result.state)}
                </Badge>
            </span>
            <span className="nlp:max-w-[15rem] nlp:truncate nlp:text-xs nlp:text-muted-foreground">
                {detail}
            </span>
        </span>
    );
}

function healthDetail(result: HealthResult): string {
    if (result.state === 'unknown' || result.state === 'unavailable' || result.state === 'error') {
        // A policy, DNS, timeout, or TLS problem is not proof that the service
        // is down. Show the diagnostic instead of the ambiguous "No response".
        return result.message || 'Could not check';
    }

    if (result.state === 'down' && result.http_status === null) {
        // A transport failure has no status; latency alone is not a reason.
        return result.message || 'Unreachable';
    }

    const status = result.http_status !== null ? `HTTP ${result.http_status}` : null;
    const latency = result.latency_ms !== null ? `${result.latency_ms} ms` : null;

    if (status && latency) {
        return `${status} · ${latency}`;
    }

    if (status) {
        return status;
    }

    if (latency) {
        return `${latency}`;
    }

    return result.message || 'No response';
}
