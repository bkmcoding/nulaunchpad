import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
    Alert,
    Badge,
    Button,
    Dialog,
    NamedIcon,
    PanelLink,
    PageContentBlock,
    PageHeading,
    Spinner,
    httpErrorToHuman,
    toast,
} from '@pterodactyl/sdk';
import { Bot, Link2, Pencil, Plus, Server as ServerIcon, Trash2 } from 'lucide-react';
import {
    deleteAdminService,
    getAdminServices,
    getAgentRuntime,
    getServers,
    refreshHealth,
} from '../api';
import { ExtensionSettingsLink } from '../components/ExtensionSettingsLink';
import { HealthBadge } from '../components/HealthBadge';
import { ServiceKeyConflicts } from '../components/ServiceKeyConflicts';
import {
    agentOperationBadgeLabel,
    agentOperationTone,
    agentStateLabel,
    agentStateTone,
    completeHealthResults,
    formatRelativeAge,
    safeDisplayUrl,
} from '../logic';
import type { AdminService, AgentRuntimeService, HealthResult } from '../types';

const addDestination = {
    extension: 'nulaunchpad',
    screen: 'admin-service-editor',
    params: { service: 'new' },
};

export default function AdminLinksScreen() {
    const queryClient = useQueryClient();
    const [deleteTarget, setDeleteTarget] = useState<AdminService | null>(null);

    const catalog = useQuery({
        queryKey: ['nulaunchpad', 'admin-services'],
        queryFn: getAdminServices,
        staleTime: 15_000,
    });
    const linkHealthIds = (catalog.data?.services ?? [])
        .filter((service) => service.kind === 'link'
            && service.is_visible
            && service.health_enabled)
        .map((service) => service.id)
        .sort((left, right) => left - right);
    const linkHealth = useQuery({
        queryKey: ['nulaunchpad', 'health', linkHealthIds.join(',')],
        queryFn: refreshHealth,
        enabled: linkHealthIds.length > 0,
        staleTime: 10_000,
        refetchInterval: 30_000,
        refetchOnWindowFocus: true,
    });
    const linkHealthById = completeHealthResults(
        linkHealth.isError ? {} : linkHealth.data?.health ?? {},
        linkHealthIds,
        {
            loading: linkHealth.isPending,
            error: linkHealth.isError,
            checkedAt: linkHealth.data?.checked_at ?? new Date().toISOString(),
            errorMessage: `Could not check: ${httpErrorToHuman(linkHealth.error)}`,
            missingMessage: 'Could not check: no health result was returned for this link.',
        }
    );
    const servers = useQuery({
        queryKey: ['nulaunchpad', 'admin-servers'],
        queryFn: () => getServers(true),
        staleTime: 30_000,
    });
    const hasAgents = Boolean(catalog.data?.services.some((service) => service.kind === 'agent'));
    const agentRuntime = useQuery({
        queryKey: ['nulaunchpad', 'agent-runtime'],
        queryFn: getAgentRuntime,
        enabled: hasAgents,
        retry: false,
        staleTime: 10_000,
        refetchInterval: 15_000,
        refetchOnWindowFocus: true,
    });
    const runtimeById = new Map(
        (agentRuntime.data?.services ?? []).map((runtime) => [runtime.id, runtime])
    );
    const host = agentRuntime.data?.host;
    const serverById = new Map(
        (servers.data ?? []).map((server) => [server.attributes.uuid, server])
    );

    const remove = useMutation({
        mutationFn: (id: number) => deleteAdminService(id),
        onSuccess: () => {
            toast.success('Service removed.');
            setDeleteTarget(null);
            void queryClient.invalidateQueries({ queryKey: ['nulaunchpad', 'admin-services'] });
            void queryClient.invalidateQueries({ queryKey: ['nulaunchpad', 'catalog'] });
            void queryClient.invalidateQueries({ queryKey: ['nulaunchpad', 'health'] });
            void queryClient.invalidateQueries({ queryKey: ['nulaunchpad', 'agent-runtime'] });
        },
        onError: (error) => toast.error(httpErrorToHuman(error)),
    });

    return (
        <PageContentBlock title="Launchpad services">
            <PageHeading
                title="Launchpad services"
                description="Curate links, Pterodactyl servers, and host agent services. Open a service to inspect health, gateway state, models, access keys, and connection details."
                actions={(
                    <div className="nlp:flex nlp:flex-wrap nlp:items-center nlp:gap-2">
                        <PanelLink
                            destination={{ extension: 'nulaunchpad', screen: 'launchpad' }}
                            className="nlp:inline-flex nlp:items-center nlp:rounded-md nlp:border nlp:border-border nlp:px-3 nlp:py-2 nlp:text-sm nlp:font-medium nlp:hover:bg-accent/10"
                        >
                            Open Launchpad
                        </PanelLink>
                        <PanelLink
                            destination={addDestination}
                            className="nlp:inline-flex nlp:items-center nlp:gap-2 nlp:rounded-md nlp:bg-primary nlp:px-3 nlp:py-2 nlp:text-sm nlp:font-medium nlp:text-primary-foreground nlp:hover:bg-primary/90"
                        >
                            <Plus className="nlp:size-4" aria-hidden />
                            Add service
                        </PanelLink>
                        <ExtensionSettingsLink className="nlp:text-xs" />
                    </div>
                )}
            />

            {catalog.error && (
                <Alert type="danger" title="The catalog could not be loaded.">
                    {httpErrorToHuman(catalog.error)}
                </Alert>
            )}
            {servers.error && (
                <Alert type="warning" title="The server list could not be loaded.">
                    {httpErrorToHuman(servers.error)} Pterodactyl entries still show their saved UUID.
                </Alert>
            )}
            {agentRuntime.isError && hasAgents && (
                <Alert type="warning" title="Host agent runtime could not be loaded.">
                    {httpErrorToHuman(agentRuntime.error)} The catalog remains available and can still be edited.
                </Alert>
            )}
            {agentRuntime.data && !agentRuntime.data.host.available && (
                agentRuntime.data.host.enabled ? (
                    <Alert type="warning" title="Host agent unavailable">
                        {agentRuntime.data.host.message || 'The host agent is not reporting runtime state.'}
                        {' '}Agent entries cannot be started or stopped until it is reachable. Open
                        {' '}<ExtensionSettingsLink /> to review the host agent settings.
                    </Alert>
                ) : (
                    <p className="nlp:rounded-lg nlp:border nlp:border-dashed nlp:border-border nlp:p-3 nlp:text-sm nlp:text-muted-foreground">
                        Host agent is disabled. Agent entries stay read-only and report no live
                        health until it is enabled. Open <ExtensionSettingsLink />.
                    </p>
                )
            )}

            <section className="nlp:mt-6 nlp:min-w-0 nlp:overflow-hidden nlp:rounded-xl nlp:border nlp:border-border nlp:bg-card">
                {catalog.isPending ? (
                    <div className="nlp:p-8">
                        <Spinner centered />
                    </div>
                ) : catalog.data?.services.length ? (
                    <div className="nlp:divide-y nlp:divide-border">
                        {catalog.data.services.map((service) => {
                            const runtime = runtimeById.get(service.id);
                            const operation = runtime?.agent_operation;
                            const operationLabel = agentOperationBadgeLabel(operation, runtime?.agent_state);
                            const server = service.server_uuid
                                ? serverById.get(service.server_uuid)
                                : undefined;
                            const linkResult = linkHealth.isError
                                ? undefined
                                : linkHealth.data?.health?.[String(service.id)];
                            const rowHealth = service.kind === 'agent'
                                ? listAgentHealth(runtime, {
                                    pending: agentRuntime.isPending,
                                    error: agentRuntime.isError
                                        ? httpErrorToHuman(agentRuntime.error)
                                        : null,
                                    hostUnavailable: host?.available === false,
                                    hostMessage: host?.message ?? null,
                                    checkedAt: host?.checked_at ?? new Date().toISOString(),
                                })
                                : service.kind === 'link'
                                    ? listLinkHealth(
                                        service,
                                        linkHealthById[String(service.id)],
                                        Boolean(linkResult)
                                    )
                                    : null;

                            return (
                                <article
                                    key={service.id}
                                    className="nlp:p-4 nlp:sm:flex nlp:sm:items-start nlp:sm:justify-between nlp:sm:gap-4"
                                >
                                    <div className="nlp:flex nlp:min-w-0 nlp:items-start nlp:gap-3">
                                        <span className="nlp:mt-0.5 nlp:flex nlp:size-9 nlp:shrink-0 nlp:items-center nlp:justify-center nlp:rounded-lg nlp:bg-muted nlp:text-muted-foreground">
                                            <NamedIcon
                                                name={service.icon
                                                    || (service.kind === 'link'
                                                        ? 'link-2'
                                                        : service.kind === 'agent' ? 'bot' : 'server')}
                                                fallback={service.kind === 'agent' ? Bot : service.kind === 'link' ? Link2 : ServerIcon}
                                                className="nlp:size-4"
                                                aria-hidden
                                            />
                                        </span>
                                        <div className="nlp:min-w-0">
                                            <div className="nlp:flex nlp:flex-wrap nlp:items-center nlp:gap-2">
                                                <PanelLink
                                                    destination={{
                                                        extension: 'nulaunchpad',
                                                        screen: 'admin-service',
                                                        params: { service: String(service.id) },
                                                    }}
                                                    className="nlp:truncate nlp:text-sm nlp:font-semibold nlp:text-foreground nlp:underline nlp:underline-offset-4"
                                                >
                                                    {service.label}
                                                </PanelLink>
                                                {!service.is_visible && (
                                                    <Badge tone="neutral" variant="soft">Hidden</Badge>
                                                )}
                                                <span className="nlp:text-xs nlp:text-muted-foreground">
                                                    {service.kind === 'link'
                                                        ? 'External link'
                                                        : service.kind === 'agent'
                                                            ? 'Host agent'
                                                            : 'Pterodactyl server'}
                                                </span>
                                            </div>
                                            <div className="nlp:mt-1 nlp:truncate nlp:text-xs nlp:text-muted-foreground">
                                                {service.kind === 'link'
                                                    ? safeDisplayUrl(service.url) || 'Configured link'
                                                    : service.kind === 'agent'
                                                        ? service.agent_service_id || 'Not mapped'
                                                        : server?.attributes.name || service.server_uuid}
                                            </div>
                                            <div className="nlp:mt-1 nlp:truncate nlp:text-xs nlp:text-muted-foreground">
                                                {service.group_label || 'Services'} · sort {service.sort_order}
                                                {service.api_base_url
                                                    ? ` · API ${safeDisplayUrl(service.api_base_url) || 'configured'}`
                                                    : ''}
                                            </div>
                                            <div className="nlp:mt-2 nlp:flex nlp:flex-wrap nlp:items-center nlp:gap-2">
                                                {service.kind === 'agent' ? (
                                                    <>
                                                        <Badge tone={agentStateTone(runtime?.agent_state)} variant="soft">
                                                            {agentStateLabel(runtime?.agent_state)}
                                                        </Badge>
                                                        <HealthBadge
                                                            result={rowHealth?.result}
                                                            enabled={rowHealth?.enabled ?? false}
                                                        />
                                                        {operationLabel && (
                                                            <Badge tone={agentOperationTone(operation)} variant="soft">
                                                                {operationLabel}
                                                            </Badge>
                                                        )}
                                                    </>
                                                ) : service.kind === 'link' ? (
                                                    <HealthBadge
                                                        result={rowHealth?.result}
                                                        enabled={rowHealth?.enabled ?? false}
                                                    />
                                                ) : (
                                                    <Badge tone="neutral" variant="soft">
                                                        {server
                                                            ? server.attributes.node || 'Server assigned'
                                                            : servers.isPending
                                                                ? 'Reading servers…'
                                                                : servers.isError
                                                                    ? 'Server list unavailable'
                                                                    : 'Server unavailable'}
                                                    </Badge>
                                                )}
                                            </div>
                                            {rowHealth?.result && rowHealth.source && (
                                                <p className="nlp:mt-1 nlp:text-xs nlp:text-muted-foreground">
                                                    Last checked {formatRelativeAge(rowHealth.result.checked_at)} ·{' '}
                                                    {rowHealth.source === 'nuLaunchpad'
                                                        ? 'NuLaunchpad'
                                                        : 'Host agent last report'}
                                                </p>
                                            )}
                                        </div>
                                    </div>
                                    <div className="nlp:mt-3 nlp:flex nlp:shrink-0 nlp:flex-wrap nlp:items-center nlp:gap-1 nlp:sm:mt-0">
                                        <PanelLink
                                            destination={{
                                                extension: 'nulaunchpad',
                                                screen: 'admin-service',
                                                params: { service: String(service.id) },
                                            }}
                                            className="nlp:inline-flex nlp:items-center nlp:rounded-md nlp:border nlp:border-border nlp:px-2.5 nlp:py-1.5 nlp:text-xs nlp:font-medium nlp:hover:bg-accent/10"
                                        >
                                            Open
                                        </PanelLink>
                                        <PanelLink
                                            destination={{
                                                extension: 'nulaunchpad',
                                                screen: 'admin-service-editor',
                                                params: { service: String(service.id) },
                                            }}
                                            aria-label={`Edit ${service.label}`}
                                            className="nlp:inline-flex nlp:items-center nlp:gap-1.5 nlp:rounded-md nlp:border nlp:border-border nlp:px-2.5 nlp:py-1.5 nlp:text-xs nlp:font-medium nlp:hover:bg-accent/10"
                                        >
                                            <Pencil className="nlp:size-3.5" aria-hidden />
                                            Edit
                                        </PanelLink>
                                        <Button
                                            isSecondary
                                            size="xsmall"
                                            type="button"
                                            aria-label={`Delete ${service.label}`}
                                            onClick={() => setDeleteTarget(service)}
                                        >
                                            <Trash2 className="nlp:size-3.5" aria-hidden />
                                        </Button>
                                    </div>
                                </article>
                            );
                        })}
                    </div>
                ) : catalog.data ? (
                    <div className="nlp:flex nlp:flex-col nlp:items-center nlp:gap-3 nlp:p-10 nlp:text-center">
                        <p className="nlp:text-sm nlp:text-muted-foreground">
                            No services yet. Add a link, Pterodactyl server, or host agent service.
                        </p>
                        <PanelLink
                            destination={addDestination}
                            className="nlp:text-sm nlp:font-medium nlp:text-foreground nlp:underline nlp:underline-offset-4"
                        >
                            Add the first service
                        </PanelLink>
                    </div>
                ) : null}
            </section>

            <Dialog.Confirm
                open={deleteTarget !== null}
                onClose={() => setDeleteTarget(null)}
                title="Remove this service?"
                confirm="Remove"
                pending={remove.isPending}
                onConfirmed={() => {
                    if (deleteTarget) {
                        remove.mutate(deleteTarget.id);
                    }
                }}
            >
                {deleteTarget && (
                    <div className="nlp:grid nlp:gap-3">
                        <ServiceKeyConflicts service={deleteTarget} action="delete" />
                        <p>
                            {deleteTarget.label} will be removed from the Launchpad. This does not
                            change the
                            {deleteTarget.kind === 'pterodactyl'
                                ? ' Pterodactyl server'
                                : deleteTarget.kind === 'agent'
                                    ? ' host agent service'
                                    : ' linked service'} itself.
                        </p>
                    </div>
                )}
            </Dialog.Confirm>
        </PageContentBlock>
    );
}

type HealthSource = 'nuLaunchpad' | 'host-agent';

interface HealthDisplay {
    result: HealthResult | undefined;
    enabled: boolean;
    source: HealthSource | null;
}

function listLinkHealth(
    service: AdminService,
    result: HealthResult | undefined,
    hasResult: boolean
): HealthDisplay {
    const enabled = service.is_visible && service.health_enabled;

    return {
        result: enabled ? result : undefined,
        enabled,
        source: enabled && hasResult ? 'nuLaunchpad' : null,
    };
}

function listAgentHealth(
    runtime: AgentRuntimeService | undefined,
    options: {
        pending: boolean;
        error: string | null;
        hostUnavailable: boolean;
        hostMessage: string | null;
        checkedAt: string;
    }
): HealthDisplay {
    if (runtime?.last_health) {
        return { result: runtime.last_health, enabled: true, source: 'host-agent' };
    }

    if (options.pending && !runtime) {
        return { result: undefined, enabled: true, source: null };
    }

    if (runtime && !runtime.health_enabled && !options.hostUnavailable) {
        return { result: undefined, enabled: false, source: null };
    }

    return {
        result: {
            state: 'unknown',
            http_status: null,
            latency_ms: null,
            checked_at: options.checkedAt,
            message: options.error
                ?? (options.hostUnavailable
                    ? options.hostMessage || 'Could not check'
                    : runtime
                        ? 'The host agent has not reported a health result yet.'
                        : 'Could not check'),
        },
        enabled: true,
        source: null,
    };
}
