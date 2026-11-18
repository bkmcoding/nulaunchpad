import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
    Badge,
    Button,
    Dialog,
    httpErrorToHuman,
    toast,
} from '@pterodactyl/sdk';
import { AlertTriangle, Play, Square } from 'lucide-react';
import {
    agentActionDisabledReason,
    agentControlUnavailableLabel,
    agentOperationActive,
    agentOperationBadgeLabel,
    agentOperationLabel,
    agentOperationTone,
} from '../logic';
import type { AgentActionType, AgentOperation, LaunchpadService } from '../types';
import { acknowledgeAgentOperation, getAgentOperation, sendAgentAction } from '../api';

export function AgentControlButtons({ service }: { service: LaunchpadService }) {
    const queryClient = useQueryClient();
    const [operation, setOperation] = useState<AgentOperation | null>(service.agent_operation ?? null);
    const [pendingAction, setPendingAction] = useState<AgentActionType | null>(null);

    useEffect(() => {
        setOperation(service.agent_operation ?? null);
    }, [service.agent_operation?.id, service.agent_operation?.state, service.agent_operation?.acknowledged_at]);

    const refresh = () => {
        void queryClient.invalidateQueries({ queryKey: ['nulaunchpad'] });
    };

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
            refresh();
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [polling.data]);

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
            refresh();
        },
        onError: (error) => {
            setPendingAction(null);
            toast.error(httpErrorToHuman(error));
            refresh();
        },
    });

    const acknowledge = useMutation({
        mutationFn: () => acknowledgeAgentOperation(operation!.id),
        onSuccess: (result) => {
            setOperation(result);
            toast.success('Unresolved outcome acknowledged.');
            refresh();
        },
        onError: (error) => toast.error(httpErrorToHuman(error)),
    });

    const startReason = agentActionDisabledReason(service, 'start', operation);
    const stopReason = agentActionDisabledReason(service, 'stop', operation);
    const needsAcknowledgement = operation?.state === 'unknown' && !operation.acknowledged_at;
    const operationLabel = agentOperationBadgeLabel(operation, service.agent_state);
    const showActions = Boolean(service.can_control);
    const hint = startReason ?? stopReason;

    const confirm = () => {
        if (!pendingAction) {
            return;
        }

        control.mutate(pendingAction);
    };

    return (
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

            <div className="nlp:flex nlp:flex-wrap nlp:items-center nlp:gap-2">
                {showActions ? (
                    <>
                        <Button
                            size="small"
                            color="green"
                            disabled={control.isPending || startReason !== null}
                            title={startReason ?? undefined}
                            onClick={() => setPendingAction('start')}
                        >
                            <Play className="nlp:size-4" aria-hidden />
                            Start
                        </Button>
                        <Button
                            size="small"
                            color="red"
                            disabled={control.isPending || stopReason !== null}
                            title={stopReason ?? undefined}
                            onClick={() => setPendingAction('stop')}
                        >
                            <Square className="nlp:size-4" aria-hidden />
                            Stop
                        </Button>
                    </>
                ) : (
                    <span className="nlp:text-xs nlp:text-muted-foreground">
                        {agentControlUnavailableLabel(service.control_unavailable_reason)}
                    </span>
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
            </div>

            {showActions && hint && (
                <p className="nlp:text-xs nlp:text-muted-foreground">{hint}</p>
            )}

            {pendingAction !== null && (
                <Dialog
                    open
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
            )}
        </div>
    );
}
