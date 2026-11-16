import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
    Badge,
    Button,
    Dialog,
    NamedIcon,
    httpErrorToHuman,
    toast,
} from '@pterodactyl/sdk';
import { AlertTriangle, Bot, Play, Square } from 'lucide-react';
import {
    agentOperationActive,
    agentOperationLabel,
    agentOperationTone,
    agentStateLabel,
    agentStateTone,
    canControlAgent,
} from '../logic';
import type { AgentActionType, AgentOperation, HealthResult, LaunchpadService } from '../types';
import { acknowledgeAgentOperation, getAgentOperation, sendAgentAction } from '../api';
import { HealthBadge } from './HealthBadge';

export function AgentServiceCard({
    service,
    health,
}: {
    service: LaunchpadService;
    health: HealthResult | undefined;
}) {
    const queryClient = useQueryClient();
    const [operation, setOperation] = useState<AgentOperation | null>(service.agent_operation ?? null);
    const [pendingAction, setPendingAction] = useState<AgentActionType | null>(null);

    useEffect(() => {
        setOperation(service.agent_operation ?? null);
    }, [service.agent_operation?.id, service.agent_operation?.state, service.agent_operation?.acknowledged_at]);

    const active = agentOperationActive(operation);
    const polling = useQuery({
        queryKey: ['nulaunchpad', 'agent-operation', operation?.id],
        queryFn: () => getAgentOperation(operation!.id),
        enabled: active,
        refetchInterval: active ? 2_000 : false,
        staleTime: 0,
    });

    useEffect(() => {
        if (!polling.data) {
            return;
        }

        setOperation(polling.data);
        if (!agentOperationActive(polling.data)) {
            void queryClient.invalidateQueries({ queryKey: ['nulaunchpad', 'catalog'] });
            void queryClient.invalidateQueries({ queryKey: ['nulaunchpad', 'health'] });
        }
    }, [polling.data, queryClient]);

    const control = useMutation({
        mutationFn: (action: AgentActionType) => sendAgentAction(service.id, action),
        onSuccess: (result) => {
            setOperation(result);
            setPendingAction(null);
            if (result.state === 'failed') {
                toast.error(result.message || `${result.action === 'start' ? 'Start' : 'Stop'} failed.`);
            } else if (result.state === 'unknown') {
                toast.error('The host agent returned an unresolved outcome.');
            } else {
                toast.success(agentOperationLabel(result) ?? 'Control request accepted.');
            }
            void queryClient.invalidateQueries({ queryKey: ['nulaunchpad', 'catalog'] });
        },
        onError: (error) => {
            setPendingAction(null);
            toast.error(httpErrorToHuman(error));
            void queryClient.invalidateQueries({ queryKey: ['nulaunchpad', 'catalog'] });
            void queryClient.invalidateQueries({ queryKey: ['nulaunchpad', 'health'] });
        },
    });

    const acknowledge = useMutation({
        mutationFn: () => acknowledgeAgentOperation(operation!.id),
        onSuccess: (result) => {
            setOperation(result);
            toast.success('Unresolved outcome acknowledged.');
            void queryClient.invalidateQueries({ queryKey: ['nulaunchpad', 'catalog'] });
        },
        onError: (error) => toast.error(httpErrorToHuman(error)),
    });

    const startAvailable = !active && canControlAgent(service, 'start', operation);
    const stopAvailable = !active && canControlAgent(service, 'stop', operation);
    const needsAcknowledgement = operation?.state === 'unknown' && !operation.acknowledged_at;
    const operationLabel = agentOperationLabel(operation);

    const confirm = () => {
        if (!pendingAction) {
            return;
        }

        control.mutate(pendingAction);
    };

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
                    <span className="nlp:block nlp:truncate nlp:font-medium">{service.label}</span>
                    <span className="nlp:mt-0.5 nlp:block nlp:truncate nlp:text-xs nlp:text-muted-foreground">
                        {service.group_label || 'Host agent'} · launchd
                    </span>
                </span>
                <Badge tone={agentStateTone(service.agent_state)} variant="soft">
                    {agentStateLabel(service.agent_state)}
                </Badge>
            </div>

            <div className="nlp:flex nlp:flex-col nlp:gap-3">
                {operationLabel && (
                    <div className="nlp:flex nlp:flex-wrap nlp:items-center nlp:gap-2">
                        <Badge tone={agentOperationTone(operation)} variant="soft">
                            {operationLabel}
                        </Badge>
                        {operation?.message && (
                            <span className="nlp:min-w-0 nlp:flex-1 nlp:text-xs nlp:text-muted-foreground">
                                {operation.message}
                            </span>
                        )}
                    </div>
                )}

                <div className="nlp:flex nlp:flex-wrap nlp:items-center nlp:justify-between nlp:gap-3">
                    <HealthBadge result={health} enabled={service.health_enabled} />
                    <div className="nlp:flex nlp:items-center nlp:gap-2">
                        {startAvailable && (
                            <Button
                                size="small"
                                color="green"
                                disabled={control.isPending}
                                onClick={() => setPendingAction('start')}
                            >
                                <Play className="nlp:size-4" aria-hidden />
                                Start
                            </Button>
                        )}
                        {stopAvailable && (
                            <Button
                                size="small"
                                color="red"
                                disabled={control.isPending}
                                onClick={() => setPendingAction('stop')}
                            >
                                <Square className="nlp:size-4" aria-hidden />
                                Stop
                            </Button>
                        )}
                        {needsAcknowledgement && (
                            <Button
                                size="small"
                                isSecondary
                                isLoading={acknowledge.isPending}
                                onClick={() => acknowledge.mutate()}
                            >
                                <AlertTriangle className="nlp:size-4" aria-hidden />
                                Acknowledge
                            </Button>
                        )}
                        {!service.can_control && !operation && (
                            <span className="nlp:text-xs nlp:text-muted-foreground">
                                Read-only host agent
                            </span>
                        )}
                    </div>
                </div>
            </div>

            <Dialog
                open={pendingAction !== null}
                onClose={() => setPendingAction(null)}
                title={pendingAction === 'start' ? 'Start this LaunchAgent?' : 'Stop this LaunchAgent?'}
                description={
                    pendingAction === 'start'
                        ? 'The host agent will bootstrap or kickstart the configured LaunchAgent. The service is not reported as started until it reaches the running state.'
                        : 'The host agent will unload the configured LaunchAgent. Processes that need more than the plist ExitTimeOut may leave the outcome unknown.'
                }
            >
                <Dialog.Footer>
                    <Button isSecondary disabled={control.isPending} onClick={() => setPendingAction(null)}>
                        Cancel
                    </Button>
                    <Button
                        color={pendingAction === 'start' ? 'green' : 'red'}
                        isLoading={control.isPending}
                        onClick={confirm}
                    >
                        {pendingAction === 'start' ? 'Start service' : 'Stop service'}
                    </Button>
                </Dialog.Footer>
            </Dialog>
        </article>
    );
}
