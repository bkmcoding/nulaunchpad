import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
    Alert,
    Badge,
    Button,
    Card,
    Dialog,
    PageContentBlock,
    PageHeading,
    Spinner,
    useCurrentUser,
    httpErrorToHuman,
    toast,
} from '@pterodactyl/sdk';
import { Bot, Info, Link2, Pencil, Server as ServerIcon, Trash2 } from 'lucide-react';
import {
    createAdminService,
    deleteAdminService,
    getAdminLiteLlmDetails,
    getAdminServices,
    getAgentDiscovery,
    getAgentRuntime,
    getServers,
    refreshAdminServiceHealth,
    updateAdminService,
} from '../api';
import { ServiceDetailDialog } from '../components/ServiceDetailDialog';
import { ExtensionSettingsLink } from '../components/ExtensionSettingsLink';
import { HealthBadge } from '../components/HealthBadge';
import { ServiceForm } from '../components/ServiceForm';
import {
    activeAccessKeysMessage,
    agentOperationBadgeLabel,
    agentOperationTone,
    agentStateLabel,
    agentStateTone,
    completeHealthResults,
    emptyServiceInput,
    safeDisplayUrl,
    serviceInput,
    toAdminPayload,
    validateServiceInput,
} from '../logic';
import type { AdminService, ServiceInput } from '../types';

export default function AdminLinksScreen() {
    const queryClient = useQueryClient();
    const user = useCurrentUser();
    const [editingId, setEditingId] = useState<number | null>(null);
    const [input, setInput] = useState<ServiceInput>(emptyServiceInput);
    const [errors, setErrors] = useState<string[]>([]);
    const [errorTitle, setErrorTitle] = useState('Check these fields');
    const [deleteTarget, setDeleteTarget] = useState<AdminService | null>(null);
    const [detailId, setDetailId] = useState<number | null>(null);

    const catalog = useQuery({
        queryKey: ['nulaunchpad', 'admin-services'],
        queryFn: getAdminServices,
        staleTime: 15_000,
    });

    const servers = useQuery({
        queryKey: ['nulaunchpad', 'admin-servers'],
        queryFn: () => getServers(true),
        staleTime: 30_000,
    });

    const detailService = detailId === null
        ? null
        : catalog.data?.services.find((service) => service.id === detailId) ?? null;
    const editingService = editingId === null
        ? null
        : catalog.data?.services.find((service) => service.id === editingId) ?? null;
    const detailServer = detailService?.server_uuid
        ? servers.data?.data.find((server) => server.attributes.uuid === detailService.server_uuid)
        : undefined;
    const detailNeedsHealth = detailService !== null
        && (detailService.kind === 'agent'
            || (detailService.kind === 'link' && detailService.health_enabled));

    const agentDiscovery = useQuery({
        queryKey: ['nulaunchpad', 'agent-discovery'],
        queryFn: getAgentDiscovery,
        enabled: input.kind === 'agent',
        retry: false,
        staleTime: 10_000,
    });

    const agentRuntime = useQuery({
        queryKey: ['nulaunchpad', 'agent-runtime'],
        queryFn: getAgentRuntime,
        enabled: Boolean(catalog.data?.services.some((service) => service.kind === 'agent')),
        retry: false,
        staleTime: 10_000,
        refetchInterval: 15_000,
        refetchOnWindowFocus: true,
    });

    const runtimeById = new Map(
        (agentRuntime.data?.services ?? []).map((runtime) => [runtime.id, runtime])
    );

    const health = useQuery({
        queryKey: ['nulaunchpad', 'health', 'admin', detailService?.id ?? 'none'],
        queryFn: () => refreshAdminServiceHealth(detailService?.id ?? 0),
        enabled: detailNeedsHealth,
        staleTime: 10_000,
        refetchOnWindowFocus: true,
        retry: false,
    });

    const detailIsLiteLlm = detailService?.kind === 'agent'
        && detailService.agent_service_id === 'litellm';
    const liteLlm = useQuery({
        queryKey: ['nulaunchpad', 'admin-litellm', detailService?.id ?? 'none'],
        queryFn: () => getAdminLiteLlmDetails(detailService?.id ?? 0),
        enabled: Boolean(user.rootAdmin) && detailIsLiteLlm,
        retry: false,
    });

    const detailRuntime = detailService?.kind === 'agent'
        ? runtimeById.get(detailService.id)
        : undefined;
    const detailHealth = (() => {
        if (!detailService) {
            return undefined;
        }

        if (detailNeedsHealth) {
            const result = completeHealthResults(
                health.isError ? {} : health.data?.health ?? {},
                [detailService.id],
                {
                    loading: health.isLoading,
                    error: health.isError,
                    checkedAt: health.data?.checked_at ?? new Date().toISOString(),
                    errorMessage: `Health check unavailable: ${httpErrorToHuman(health.error)}`,
                    missingMessage: 'Health check unavailable: no result was returned for this service.',
                    errorState: 'error',
                    missingState: 'unavailable',
                }
            )[String(detailService.id)];

            if (result) {
                return result;
            }
        }

        return detailRuntime?.last_health ?? undefined;
    })();
    const detailRuntimeService: AdminService | null = detailService
        ? {
            ...detailService,
            health_enabled: detailService.kind === 'agent'
                ? detailRuntime?.health_enabled ?? true
                : detailService.health_enabled,
            agent_state: detailService.kind === 'agent' ? detailRuntime?.agent_state ?? 'unknown' : null,
            agent_actions: detailService.kind === 'agent' ? detailRuntime?.agent_actions ?? [] : [],
            can_control: detailService.kind === 'agent' ? detailRuntime?.can_control ?? false : false,
            control_unavailable_reason: detailService.kind === 'agent'
                ? detailRuntime?.control_unavailable_reason
                    ?? (agentRuntime.isLoading ? null : 'agent_unavailable')
                : null,
            agent_operation: detailRuntime?.agent_operation ?? null,
        }
        : null;

    const save = useMutation({
        mutationFn: async () => {
            const payload = toAdminPayload(input);

            if (editingId === null) {
                await createAdminService(payload);
            } else {
                await updateAdminService(editingId, payload);
            }
        },
        onSuccess: () => {
            toast.success(editingId === null ? 'Service added.' : 'Service updated.');
            setInput(emptyServiceInput());
            setEditingId(null);
            setErrors([]);
            setErrorTitle('Check these fields');
            void queryClient.invalidateQueries({ queryKey: ['nulaunchpad', 'admin-services'] });
            void queryClient.invalidateQueries({ queryKey: ['nulaunchpad', 'catalog'] });
            void queryClient.invalidateQueries({ queryKey: ['nulaunchpad', 'health'] });
            void queryClient.invalidateQueries({ queryKey: ['nulaunchpad', 'agent-runtime'] });
        },
        onError: (error) => {
            const conflict = activeAccessKeysMessage(error);
            const message = conflict ?? httpErrorToHuman(error);

            setErrorTitle(conflict ? 'Revoke access keys first' : 'Unable to save service');
            setErrors([message]);
            toast.error(message);
        },
    });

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

    const submit = () => {
        const nextErrors = validateServiceInput(input);

        if (nextErrors.length > 0) {
            setErrorTitle('Check these fields');
            setErrors(nextErrors);
            return;
        }

        setErrors([]);
        setErrorTitle('Check these fields');
        save.mutate();
    };

    const edit = (service: AdminService) => {
        setEditingId(service.id);
        setInput(serviceInput(service));
        setErrors([]);
        setErrorTitle('Check these fields');
        window.scrollTo({ top: 0, behavior: 'smooth' });
    };

    const cancel = () => {
        setEditingId(null);
        setInput(emptyServiceInput());
        setErrors([]);
        setErrorTitle('Check these fields');
    };

    return (
        <PageContentBlock title="Launchpad links">
            <PageHeading
                title="Launchpad links"
                description="Curate links, Pterodactyl servers, and host agent services. Agent health and, for root administrators with control enabled, allowlisted LaunchAgent start/stop are handled through the private macOS agent."
            />

            {catalog.error && (
                <Alert type="danger" title="The catalog could not be loaded.">
                    {httpErrorToHuman(catalog.error)}
                </Alert>
            )}

            {servers.error && (
                <Alert type="warning" title="The server list could not be loaded.">
                    {httpErrorToHuman(servers.error)} Existing Pterodactyl entries can still be edited.
                </Alert>
            )}

            {agentRuntime.isError && (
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

            <div className="nlp:grid nlp:gap-6 nlp:xl:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)]">
                <ServiceForm
                    value={input}
                    servers={servers.data?.data ?? []}
                    agentServices={agentDiscovery.data?.services ?? []}
                    agentDiscoveryError={agentDiscovery.isError
                        ? (
                            <>
                                Host agent discovery is unavailable. Saved mappings are preserved. Enable
                                {' '}the host agent in <ExtensionSettingsLink />, then retry.
                            </>
                        )
                        : undefined}
                    agentDiscoveryLoading={agentDiscovery.isLoading}
                    onRetryAgentDiscovery={() => void agentDiscovery.refetch()}
                    apiKeyMasked={editingService?.api_key_masked}
                    errors={errors}
                    errorTitle={errorTitle}
                    pending={save.isPending}
                    editing={editingId !== null}
                    onChange={setInput}
                    onSubmit={submit}
                    onCancel={cancel}
                />

                <Card title="Configured services">
                    {catalog.isLoading ? (
                        <Spinner centered />
                    ) : catalog.data?.services.length ? (
                        <div className="nlp:grid nlp:gap-3">
                            {catalog.data.services.map((service) => (
                                <div
                                    key={service.id}
                                    className="nlp:flex nlp:items-start nlp:justify-between nlp:gap-3 nlp:rounded-lg nlp:border nlp:border-border nlp:p-3"
                                >
                                    <div className="nlp:flex nlp:min-w-0 nlp:items-start nlp:gap-3">
                                        <span className="nlp:mt-0.5 nlp:text-muted-foreground">
                                            {service.kind === 'link' ? (
                                                <Link2 className="nlp:size-4" aria-hidden />
                                            ) : service.kind === 'agent' ? (
                                                <Bot className="nlp:size-4" aria-hidden />
                                            ) : (
                                                <ServerIcon className="nlp:size-4" aria-hidden />
                                            )}
                                        </span>
                                        <div className="nlp:min-w-0">
                                            <div className="nlp:truncate nlp:text-sm nlp:font-medium">
                                                {service.label}
                                                {!service.is_visible && (
                                                    <span className="nlp:ml-2 nlp:text-xs nlp:font-normal nlp:text-muted-foreground">
                                                        hidden
                                                    </span>
                                                )}
                                            </div>
                                            <div className="nlp:mt-0.5 nlp:truncate nlp:text-xs nlp:text-muted-foreground">
                                                {service.kind === 'link'
                                                    ? safeDisplayUrl(service.url) || 'Configured link'
                                                    : service.kind === 'agent'
                                                        ? `Host agent · ${service.agent_service_id || 'not mapped'}`
                                                        : servers.data?.data.find(
                                                            (server) => server.attributes.uuid === service.server_uuid
                                                        )?.attributes.name || service.server_uuid}
                                            </div>
                                            <div className="nlp:mt-1 nlp:text-xs nlp:text-muted-foreground">
                                                {service.group_label || 'Services'} · sort {service.sort_order}
                                                {service.health_url ? ' · health monitored' : ''}
                                                {service.kind === 'agent' ? ' · host agent' : ''}
                                                {service.api_base_url
                                                    ? ` · API ${safeDisplayUrl(service.api_base_url) || 'configured'}`
                                                    : ''}
                                            </div>
                                    {service.kind === 'agent' && (() => {
                                        const runtime = runtimeById.get(service.id);
                                        const operation = runtime?.agent_operation;
                                        const operationLabel = agentOperationBadgeLabel(
                                            operation,
                                            runtime?.agent_state
                                        );

                                        return (
                                            <div className="nlp:mt-2 nlp:flex nlp:flex-wrap nlp:items-center nlp:gap-2">
                                                <Badge tone={agentStateTone(runtime?.agent_state)} variant="soft">
                                                    {agentStateLabel(runtime?.agent_state)}
                                                </Badge>
                                                <HealthBadge
                                                    result={runtime?.last_health ?? undefined}
                                                    enabled={runtime?.health_enabled ?? true}
                                                />
                                                {operationLabel && (
                                                    <Badge tone={agentOperationTone(operation)} variant="soft">
                                                        {operationLabel}
                                                    </Badge>
                                                )}
                                            </div>
                                        );
                                    })()}
                                        </div>
                                    </div>
                                    <div className="nlp:flex nlp:shrink-0 nlp:flex-wrap nlp:items-center nlp:justify-end nlp:gap-1">
                                        <Button
                                            isSecondary
                                            size="xsmall"
                                            onClick={() => setDetailId(service.id)}
                                            aria-label={service.kind === 'agent'
                                                ? `Manage ${service.label}`
                                                : `View details for ${service.label}`}
                                        >
                                            <Info className="nlp:size-3.5" aria-hidden />
                                            {service.kind === 'agent' ? 'Manage' : 'Details'}
                                        </Button>
                                        <Button
                                            isSecondary
                                            size="xsmall"
                                            onClick={() => edit(service)}
                                            aria-label={`Edit ${service.label}`}
                                        >
                                            <Pencil className="nlp:size-3.5" aria-hidden />
                                        </Button>
                                        <Button
                                            isSecondary
                                            size="xsmall"
                                            onClick={() => setDeleteTarget(service)}
                                            aria-label={`Delete ${service.label}`}
                                        >
                                            <Trash2 className="nlp:size-3.5" aria-hidden />
                                        </Button>
                                    </div>
                                </div>
                            ))}
                        </div>
                    ) : (
                        <p className="nlp:py-8 nlp:text-center nlp:text-sm nlp:text-muted-foreground">
                            No services yet. Add a link, Pterodactyl server, or host agent service on the left.
                        </p>
                    )}
                </Card>
            </div>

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
                {deleteTarget?.label} will be removed from the Launchpad. This does not change the
                {deleteTarget?.kind === 'pterodactyl'
                    ? ' Pterodactyl server'
                    : deleteTarget?.kind === 'agent'
                        ? ' host agent service'
                        : ' linked service'} itself.
            </Dialog.Confirm>

            <ServiceDetailDialog
                service={detailRuntimeService}
                health={detailHealth}
                server={detailServer}
                apiKeyMasked={detailService?.api_key_masked}
                liteLlm={liteLlm.data}
                liteLlmLoading={detailIsLiteLlm && liteLlm.isLoading}
                liteLlmRefreshing={liteLlm.isFetching}
                liteLlmError={liteLlm.isError ? httpErrorToHuman(liteLlm.error) : null}
                onLiteLlmRefresh={() => void liteLlm.refetch()}
                showAccessKeys
                onClose={() => setDetailId(null)}
            />
        </PageContentBlock>
    );
}
