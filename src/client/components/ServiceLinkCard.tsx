import { Button, NamedIcon } from '@pterodactyl/sdk';
import { ExternalLink, Globe, Info } from 'lucide-react';
import { safeDisplayUrl } from '../logic';
import type { HealthResult, LaunchpadService } from '../types';
import { HealthBadge } from './HealthBadge';

export function ServiceLinkCard({
    service,
    health,
    onDetails,
}: {
    service: LaunchpadService;
    health: HealthResult | undefined;
    onDetails?: () => void;
}) {
    if (!service.url) {
        return null;
    }

    return (
        <article className="nlp:group nlp:flex nlp:h-full nlp:flex-col nlp:justify-between nlp:gap-5 nlp:rounded-xl nlp:border nlp:border-border nlp:bg-card nlp:p-5 nlp:text-card-foreground nlp:transition-colors nlp:hover:border-accent nlp:hover:bg-accent/5">
            <a
                href={service.url}
                target="_blank"
                rel="noreferrer"
                className="nlp:flex nlp:min-w-0 nlp:items-start nlp:gap-3"
                title={safeDisplayUrl(service.url) ?? undefined}
            >
                <span className="nlp:flex nlp:size-10 nlp:shrink-0 nlp:items-center nlp:justify-center nlp:rounded-lg nlp:bg-muted nlp:text-muted-foreground">
                    <NamedIcon
                        name={service.icon || 'globe'}
                        fallback={Globe}
                        className="nlp:size-5"
                        aria-hidden
                    />
                </span>
                <span className="nlp:min-w-0 nlp:flex-1">
                    <span className="nlp:block nlp:truncate nlp:font-medium">{service.label}</span>
                    <span className="nlp:mt-0.5 nlp:block nlp:truncate nlp:text-xs nlp:text-muted-foreground">
                        {service.group_label || 'Service'}
                    </span>
                </span>
                <ExternalLink className="nlp:size-4 nlp:shrink-0 nlp:text-muted-foreground nlp:transition-colors nlp:group-hover:text-foreground" aria-hidden />
            </a>

            <div className="nlp:flex nlp:flex-wrap nlp:items-center nlp:justify-between nlp:gap-3">
                <HealthBadge result={health} enabled={service.health_enabled} />
                <div className="nlp:flex nlp:items-center nlp:gap-2">
                    <span className="nlp:truncate nlp:text-xs nlp:text-muted-foreground">{hostname(service.url)}</span>
                    {onDetails && (
                        <Button
                            isSecondary
                            size="xsmall"
                            type="button"
                            onClick={onDetails}
                            aria-label={`View details for ${service.label}`}
                        >
                            <Info className="nlp:size-3.5" aria-hidden />
                            Details
                        </Button>
                    )}
                </div>
            </div>
        </article>
    );
}

function hostname(url: string): string {
    try {
        return new URL(url).host;
    } catch {
        return url;
    }
}
