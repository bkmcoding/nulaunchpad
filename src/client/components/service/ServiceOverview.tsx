import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
    Alert,
    Button,
    httpErrorToHuman,
    invalidateServerData,
    toast,
    useServerResources,
} from '@pterodactyl/sdk';
import { sendPower } from '../../api';
import {
    agentControlUnavailableLabel,
    agentStateLabel,
    canPower,
    formatBytes,
    formatPercent,
    formatTimestamp,
    formatUptime,
    permissionsFor,
    safeDisplayUrl,
    serverState,
    stateLabel,
} from '../../logic';
import type {
    HealthResult,
    LaunchpadService,
    PowerSignal,
    ServicePermissions,
} from '../../types';
import type { SdkServer } from '@pterodactyl/sdk';
import { AgentControlButtons } from '../AgentControlButtons';
import { HealthBadge } from '../HealthBadge';
import { PowerControls } from '../PowerControls';
import { Detail, DetailGrid, ServiceSection, serviceKindLabel } from './ServicePrimitives';

export function ServiceMetadataSection({
    service,
    apiKeyMasked,
    showApiKeyStatus = false,
}: {
    service: LaunchpadService;
    apiKeyMasked?: string | null;
    showApiKeyStatus?: boolean;
}) {
    const displayUrl = safeDisplayUrl(service.url);

    return (
        <ServiceSection title="Overview">
            <DetailGrid>
                <Detail term="Type" value={serviceKindLabel(service)} />
                <Detail term="Group" value={service.group_label || 'Services'} />
                {service.kind === 'link' && (
                    <Detail term="URL" value={displayUrl || 'Configured URL'} />
                )}
                {service.kind === 'agent' && (
                    <Detail term="Agent service" value={service.agent_service_id || 'Not mapped'} />
                )}
                {service.kind === 'pterodactyl' && service.server_uuid && (
                    <Detail term="Server UUID" value={service.server_uuid} />
                )}
                {showApiKeyStatus && (
                    <Detail term="API key" value={apiKeyMasked || 'Not set'} />
                )}
            </DetailGrid>
        </ServiceSection>
    );
}

export function ServiceHealthSection({
    service,
    health,
}: {
    service: LaunchpadService;
    health?: HealthResult;
}) {
    return (
        <ServiceSection title="Health">
            <HealthBadge result={health} enabled={service.health_enabled} />
            {service.health_enabled && health ? (
                <DetailGrid className="nlp:mt-4">
                    <Detail
                        term="HTTP status"
                        value={health.http_status === null ? 'No response' : String(health.http_status)}
                    />
                    <Detail
                        term="Latency"
                        value={health.latency_ms === null ? '—' : `${health.latency_ms} ms`}
                    />
                    <Detail term="Checked" value={formatTimestamp(health.checked_at)} />
                    {health.message && <Detail term="Diagnostic" value={health.message} />}
                </DetailGrid>
            ) : (
                <p className="nlp:mt-3 nlp:text-sm nlp:text-muted-foreground">
                    {service.health_enabled
                        ? 'A health result has not arrived yet.'
                        : 'Health monitoring is not enabled for this service.'}
                </p>
            )}
        </ServiceSection>
    );
}

export function ServerDetailSection({
    server,
    service,
    permissions,
    controls = false,
    unavailableMessage,
}: {
    server?: SdkServer;
    service?: LaunchpadService;
    permissions?: Record<string, ServicePermissions>;
    controls?: boolean;
    unavailableMessage?: string;
}) {
    if (!server) {
        return (
            <ServiceSection title="Server">
                <p className="nlp:text-sm nlp:text-muted-foreground">
                    {unavailableMessage
                        ?? 'The Pterodactyl server is no longer available to this account.'}
                </p>
            </ServiceSection>
        );
    }

    return (
        <AvailableServerDetail
            server={server}
            service={service}
            permissions={permissions}
            controls={controls}
        />
    );
}

function AvailableServerDetail({
    server,
    service,
    permissions,
    controls,
}: {
    server: SdkServer;
    service?: LaunchpadService;
    permissions?: Record<string, ServicePermissions>;
    controls: boolean;
}) {
    const queryClient = useQueryClient();
    const resources = useServerResources(server.attributes.uuid);
    const state = serverState(server, resources.data);
    const usage = resources.data?.attributes.resources;
    const limits = server.attributes.limits;
    const memoryLimit = limits.memory > 0 ? limits.memory * 1024 * 1024 : null;
    const diskLimit = limits.disk > 0 ? limits.disk * 1024 * 1024 : null;
    const granted = permissions ? permissionsFor(server, permissions) : { start: false, stop: false };
    const uuid = server.attributes.uuid;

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
        <ServiceSection
            title="Server"
            actions={controls && service ? (
                <PowerControls
                    state={state}
                    canStart={canPower(server, granted, 'start')}
                    canStop={canPower(server, granted, 'stop')}
                    isPending={power.isPending}
                    onPower={(signal) => power.mutate(signal)}
                />
            ) : undefined}
        >
            <DetailGrid>
                <Detail term="Name" value={server.attributes.name} />
                <Detail term="Node" value={server.attributes.node || '—'} />
                <Detail term="Identifier" value={server.attributes.identifier} />
                <Detail term="State" value={stateLabel(state)} />
                <Detail term="Memory" value={usage ? formatBytes(usage.memory_bytes) : '—'} />
                <Detail term="Memory limit" value={memoryLimit ? formatBytes(memoryLimit) : 'Unlimited'} />
                <Detail term="Disk" value={usage ? formatBytes(usage.disk_bytes) : '—'} />
                <Detail term="Disk limit" value={diskLimit ? formatBytes(diskLimit) : 'Unlimited'} />
                <Detail term="CPU" value={formatPercent(usage?.cpu_absolute ?? null)} />
                <Detail term="Uptime" value={usage ? formatUptime(usage.uptime) : '—'} />
            </DetailGrid>
            {resources.isLoading && (
                <p className="nlp:mt-3 nlp:text-xs nlp:text-muted-foreground">Reading server resources…</p>
            )}
            {power.error && (
                <Alert type="danger" title="Power action failed">
                    {httpErrorToHuman(power.error)}
                </Alert>
            )}
        </ServiceSection>
    );
}

export function AgentDetailSection({ service }: { service: LaunchpadService }) {
    return (
        <ServiceSection title="Host agent">
            <DetailGrid>
                <Detail term="Agent service" value={service.agent_service_id || 'Not mapped'} />
                <Detail term="Agent state" value={agentStateLabel(service.agent_state)} />
                <Detail
                    term="Allowed actions"
                    value={service.agent_actions?.length ? service.agent_actions.join(', ') : 'Health only'}
                />
                <Detail
                    term="Control"
                    value={service.can_control
                        ? 'Root-admin control available'
                        : agentControlUnavailableLabel(service.control_unavailable_reason)}
                />
            </DetailGrid>
            <div className="nlp:mt-4">
                <AgentControlButtons service={service} />
            </div>
        </ServiceSection>
    );
}
