import { Badge, Button, NamedIcon, PanelLink } from '@pterodactyl/sdk';
import { Bot, Info } from 'lucide-react';
import { agentStateLabel, agentStateTone } from '../logic';
import type { HealthResult, LaunchpadService } from '../types';
import { AgentControlButtons } from './AgentControlButtons';
import { HealthBadge } from './HealthBadge';

export function AgentServiceCard({
    service,
    health,
    onDetails,
}: {
    service: LaunchpadService;
    health: HealthResult | undefined;
    onDetails?: () => void;
}) {
    return (
        <article className="nlp:flex nlp:h-full nlp:flex-col nlp:justify-between nlp:gap-5 nlp:rounded-xl nlp:border nlp:border-border nlp:bg-card nlp:p-5 nlp:text-card-foreground">
            <div className="nlp:flex nlp:items-start nlp:gap-3">
                <span className="nlp:flex nlp:size-10 nlp:shrink-0 nlp:items-center nlp:justify-center nlp:rounded-lg nlp:bg-muted nlp:text-muted-foreground">
                    <NamedIcon
                        name={service.icon || 'bot'}
                        fallback={Bot}
                        className="nlp:size-5"
                        aria-hidden
                    />
                </span>
                <span className="nlp:min-w-0 nlp:flex-1">
                    <PanelLink
                        destination={{
                            extension: 'nulaunchpad',
                            screen: 'launchpad-service',
                            params: { service: String(service.id) },
                        }}
                        className="nlp:block nlp:truncate nlp:font-medium nlp:hover:underline nlp:hover:underline-offset-4"
                    >
                        {service.label}
                    </PanelLink>
                    <span className="nlp:mt-0.5 nlp:block nlp:truncate nlp:text-xs nlp:text-muted-foreground">
                        {service.group_label || 'Host agent'} · launchd
                    </span>
                </span>
                <Badge tone={agentStateTone(service.agent_state)} variant="soft">
                    {agentStateLabel(service.agent_state)}
                </Badge>
            </div>

            <div className="nlp:flex nlp:flex-col nlp:gap-3">
                <div className="nlp:flex nlp:flex-wrap nlp:items-center nlp:justify-between nlp:gap-3">
                    <HealthBadge result={health} enabled={service.health_enabled} />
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
                <AgentControlButtons service={service} />
            </div>
        </article>
    );
}
