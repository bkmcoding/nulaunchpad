import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
    Alert,
    Button,
    Card,
    PanelLink,
    Stat,
    httpErrorToHuman,
    invalidateServerData,
    toast,
    useServerResources,
} from '@pterodactyl/sdk';
import { Cpu, HardDrive, Info, MemoryStick, Server as ServerIcon } from 'lucide-react';
import { sendPower } from '../api';
import {
    canPower,
    formatBytes,
    formatPercent,
    formatUptime,
    permissionsFor,
    serverState,
    stateLabel,
} from '../logic';
import type { LaunchpadService, PowerSignal, ServicePermissions } from '../types';
import { PowerControls } from './PowerControls';
import { StatusBadge } from './StatusBadge';
import type { SdkServer } from '@pterodactyl/sdk';

export function ServerServiceCard({
    service,
    server,
    permissions,
    onDetails,
}: {
    service: LaunchpadService;
    server: SdkServer;
    permissions: Record<string, ServicePermissions>;
    onDetails?: () => void;
}) {
    const queryClient = useQueryClient();
    const resources = useServerResources(server.attributes.uuid);
    const state = serverState(server, resources.data);
    const usage = resources.data?.attributes.resources;
    const granted = permissionsFor(server, permissions);
    const uuid = server.attributes.uuid;
    const limits = server.attributes.limits;

    const memoryLimit = limits.memory > 0 ? limits.memory * 1024 * 1024 : null;
    const diskLimit = limits.disk > 0 ? limits.disk * 1024 * 1024 : null;
    const memoryPercent = usage && memoryLimit
        ? Math.min(100, (usage.memory_bytes / memoryLimit) * 100)
        : null;
    const diskPercent = usage && diskLimit
        ? Math.min(100, (usage.disk_bytes / diskLimit) * 100)
        : null;
    const cpuPercent = usage?.cpu_absolute ?? null;

    const power = useMutation({
        mutationFn: (signal: PowerSignal) => sendPower(uuid, signal),
        onSuccess: (_data, signal) => {
            toast.success(signal === 'start' ? 'Start signal sent.' : 'Stop signal sent.');
            void queryClient.invalidateQueries({ queryKey: ['nulaunchpad', 'servers'] });
            void invalidateServerData(uuid, ['server', 'resources']);
        },
        onError: (error) => toast.error(httpErrorToHuman(error)),
    });

    return (
        <Card
            className="nlp:h-full"
            title={(
                <PanelLink
                    destination={{
                        extension: 'nulaunchpad',
                        screen: 'launchpad-service',
                        params: { service: String(service.id) },
                    }}
                    className="nlp:hover:underline nlp:hover:underline-offset-4"
                >
                    {service.label || server.attributes.name}
                </PanelLink>
            )}
            icon={ServerIcon}
            actions={<StatusBadge state={state} />}
            bodyClassName="nlp:flex nlp:h-full nlp:flex-col nlp:gap-5"
        >
            <div className="nlp:flex nlp:items-start nlp:justify-between nlp:gap-3">
                <div className="nlp:min-w-0">
                    <div className="nlp:truncate nlp:text-sm nlp:font-medium">{server.attributes.name}</div>
                    <div className="nlp:mt-0.5 nlp:truncate nlp:text-xs nlp:text-muted-foreground">
                        {server.attributes.node} · {server.attributes.identifier}
                    </div>
                </div>
                {resources.isLoading && (
                    <span className="nlp:text-xs nlp:text-muted-foreground">Reading…</span>
                )}
            </div>

            <div className="nlp:grid nlp:gap-3">
                <Stat
                    label="CPU"
                    value={formatPercent(cpuPercent)}
                    icon={Cpu}
                    meter={cpuPercent === null ? null : Math.min(100, cpuPercent)}
                    tone={alarmTone(cpuPercent)}
                    unavailable={cpuPercent === null}
                />
                <Stat
                    label="Memory"
                    value={usage ? formatBytes(usage.memory_bytes) : '—'}
                    limit={memoryLimit ? `/ ${formatBytes(memoryLimit)}` : undefined}
                    icon={MemoryStick}
                    meter={memoryPercent}
                    tone={alarmTone(memoryPercent)}
                    unavailable={!usage || memoryLimit === null}
                />
                <Stat
                    label="Disk"
                    value={usage ? formatBytes(usage.disk_bytes) : '—'}
                    limit={diskLimit ? `/ ${formatBytes(diskLimit)}` : undefined}
                    icon={HardDrive}
                    meter={diskPercent}
                    tone={alarmTone(diskPercent)}
                    unavailable={!usage || diskLimit === null}
                />
            </div>

            {power.error && (
                <Alert type="danger" title="Power action failed">
                    {httpErrorToHuman(power.error)}
                </Alert>
            )}

            <div className="nlp:mt-auto nlp:flex nlp:flex-wrap nlp:items-center nlp:justify-between nlp:gap-3">
                <div className="nlp:flex nlp:flex-wrap nlp:items-center nlp:gap-3">
                    <span className="nlp:text-xs nlp:text-muted-foreground">
                        {usage ? `Uptime ${formatUptime(usage.uptime)}` : stateLabel(state)}
                    </span>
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
                    <PanelLink
                        destination={{ to: '/server/$id', params: { id: server.attributes.identifier } }}
                        className="nlp:text-xs nlp:font-medium nlp:text-foreground nlp:underline nlp:underline-offset-4"
                    >
                        Open console
                    </PanelLink>
                </div>
                <PowerControls
                    state={state}
                    canStart={canPower(server, granted, 'start')}
                    canStop={canPower(server, granted, 'stop')}
                    isPending={power.isPending}
                    onPower={(signal) => power.mutate(signal)}
                />
            </div>
        </Card>
    );
}

function alarmTone(value: number | null): 'danger' | undefined {
    return value !== null && value >= 90 ? 'danger' : undefined;
}
