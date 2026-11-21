import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
    Alert,
    Badge,
    Button,
    Dialog,
    PanelLink,
    PageContentBlock,
    Spinner,
    httpErrorToHuman,
    toast,
    usePanelNavigate,
} from '@pterodactyl/sdk';
import { ExternalLink, Eye, Pencil, Trash2 } from 'lucide-react';
import {
    deleteAdminService,
    getAdminLiteLlmDetails,
    getAdminServices,
    getAgentRuntime,
    getServers,
    refreshAdminServiceHealth,
} from '../api';
import { AccessKeysSection } from '../components/AccessKeysSection';
import { ComfyUiAccessKeysSection } from '../components/ComfyUiAccessKeysSection';
import { ServiceKeyConflicts } from '../components/ServiceKeyConflicts';
import {
    AgentDetailSection,
    ServerDetailSection,
    ServiceHealthSection,
    ServiceMetadataSection,
} from '../components/service/ServiceOverview';
import { ServiceConnectSection } from '../components/service/ServiceConnect';
import { LiteLlmGatewaySection } from '../components/service/ServiceGateway';
import { HostMetricsSection } from '../components/service/ServiceHostMetrics';
import { LmStudioModelsSection } from '../components/service/ServiceModels';
import {
    ServiceNotFound,
    ServicePageHeader,
    ServiceTabs,
    type ServiceTab,
    type ServiceTabId,
} from '../components/service/ServicePageHeader';
import {
    agentStateLabel,
    agentStateTone,
    completeHealthResults,
    safeDisplayUrl,
} from '../logic';
import { serviceIdFromData, tabFromData, tabParamFromData, type ExtensionScreenData } from '../routing';
import type { AdminService } from '../types';

const listDestination = { extension: 'nulaunchpad', screen: 'admin-links' };

export default function AdminServiceScreen({ data }: { data?: ExtensionScreenData }) {
    const serviceId = serviceIdFromData(data);
    const requestedTab = tabFromData(data);
    const requestedTabParam = tabParamFromData(data);
    const navigate = usePanelNavigate();
    const queryClient = useQueryClient();
    const [deleteOpen, setDeleteOpen] = useState(false);

    const catalog = useQuery({
        queryKey: ['nulaunchpad', 'admin-services'],
        queryFn: getAdminServices,
        staleTime: 15_000,
    });
    const service = serviceId === null
        ? null
        : catalog.data?.services.find((candidate) => candidate.id === serviceId) ?? null;
    const servers = useQuery({
        queryKey: ['nulaunchpad', 'admin-servers'],
        queryFn: () => getServers(true),
        enabled: service?.kind === 'pterodactyl',
        staleTime: 30_000,
    });
    const isLitellm = service?.kind === 'agent' && service.agent_service_id === 'litellm';
    const isComfyUi = service?.kind === 'agent' && service.agent_service_id === 'comfyui';

    const agentRuntime = useQuery({
        queryKey: ['nulaunchpad', 'agent-runtime'],
        queryFn: getAgentRuntime,
        enabled: service?.kind === 'agent',
        retry: false,
        staleTime: 10_000,
        refetchInterval: 15_000,
        refetchOnWindowFocus: true,
    });
    const runtime = service?.kind === 'agent'
        ? (agentRuntime.data?.services ?? []).find((candidate) => candidate.id === service.id)
        : undefined;

    const tabs: ServiceTab[] = [{ id: 'overview', label: 'Overview' }];
    if (service && !service.is_visible) {
        tabs.push({ id: 'preview', label: 'Preview' });
    }
    if (isLitellm) {
        tabs.push({ id: 'gateway', label: 'Gateway' });
        tabs.push({ id: 'models', label: 'Models' });
    }
    if (isLitellm || isComfyUi) {
        tabs.push({ id: 'access', label: 'Access' });
    }
    if (service?.api_base_url) {
        tabs.push({ id: 'connect', label: 'Connect' });
    }
    const activeTab: ServiceTabId = tabs.some((tab) => tab.id === requestedTab)
        ? requestedTab!
        : 'overview';
    const resolvedServiceId = service?.id ?? null;

    // Keep the URL in step with the tab that actually renders. A tab can be
    // unavailable for this service kind, or the URL can name an unknown tab.
    useEffect(() => {
        if (resolvedServiceId === null
            || requestedTabParam === null
            || requestedTabParam === activeTab) {
            return;
        }

        void navigate({
            extension: 'nulaunchpad',
            screen: 'admin-service',
            params: { service: String(resolvedServiceId) },
            search: { tab: activeTab },
            replace: true,
        });
    }, [activeTab, navigate, requestedTabParam, resolvedServiceId]);

    const detailNeedsHealth = service !== null
        && (service.kind === 'agent'
            || (service.kind === 'link' && service.health_enabled));
    const health = useQuery({
        queryKey: ['nulaunchpad', 'health', 'admin', service?.id ?? 'none'],
        queryFn: () => refreshAdminServiceHealth(service?.id ?? 0),
        enabled: (activeTab === 'overview' || activeTab === 'preview') && detailNeedsHealth,
        staleTime: 10_000,
        refetchOnWindowFocus: true,
        retry: false,
    });
    const liteLlm = useQuery({
        queryKey: ['nulaunchpad', 'admin-litellm', service?.id ?? 'none'],
        queryFn: () => getAdminLiteLlmDetails(service?.id ?? 0),
        enabled: Boolean(isLitellm) && (activeTab === 'gateway' || activeTab === 'access'),
        retry: false,
    });

    const detailHealth = (() => {
        if (!service) {
            return undefined;
        }

        if (detailNeedsHealth) {
            const result = completeHealthResults(
                health.isError ? {} : health.data?.health ?? {},
                [service.id],
                {
                    loading: health.isLoading,
                    error: health.isError,
                    checkedAt: health.data?.checked_at ?? new Date().toISOString(),
                    // A failed or partial targeted probe is an inability to tell,
                    // not a confirmed failure; the contract requires Unknown.
                    errorMessage: `Could not check: ${httpErrorToHuman(health.error)}`,
                    missingMessage: 'Could not check: no health result was returned for this service.',
                }
            )[String(service.id)];

            if (result) {
                return result;
            }
        }

        return runtime?.last_health ?? undefined;
    })();

    const runtimeService: AdminService | null = service
        ? {
            ...service,
            health_enabled: service.kind === 'agent'
                ? runtime?.health_enabled ?? true
                : service.health_enabled,
            agent_state: service.kind === 'agent' ? runtime?.agent_state ?? 'unknown' : null,
            agent_actions: service.kind === 'agent' ? runtime?.agent_actions ?? [] : [],
            can_control: service.kind === 'agent' ? runtime?.can_control ?? false : false,
            control_unavailable_reason: service.kind === 'agent'
                ? runtime?.control_unavailable_reason
                    ?? (agentRuntime.isPending ? null : 'agent_unavailable')
                : null,
            agent_operation: runtime?.agent_operation ?? null,
        }
        : null;

    const server = service?.server_uuid
        ? servers.data?.find((candidate) => candidate.attributes.uuid === service.server_uuid)
        : undefined;
    const serverUnavailableMessage = servers.isError
        ? 'The Pterodactyl server list could not be loaded, so this server could not be confirmed.'
        : undefined;

    const remove = useMutation({
        mutationFn: (id: number) => deleteAdminService(id),
        onSuccess: () => {
            toast.success('Service removed.');
            setDeleteOpen(false);
            void queryClient.invalidateQueries({ queryKey: ['nulaunchpad', 'admin-services'] });
            void queryClient.invalidateQueries({ queryKey: ['nulaunchpad', 'catalog'] });
            void queryClient.invalidateQueries({ queryKey: ['nulaunchpad', 'health'] });
            void queryClient.invalidateQueries({ queryKey: ['nulaunchpad', 'agent-runtime'] });
            void navigate(listDestination);
        },
        onError: (error) => toast.error(httpErrorToHuman(error)),
    });

    if (serviceId === null) {
        return (
            <ServiceNotFound
                backTo={listDestination}
                backLabel="Launchpad services"
                title="Invalid service link"
            />
        );
    }

    if (catalog.isPending && !catalog.data) {
        return (
            <div className="nlp:py-12">
                <Spinner centered size="large" />
            </div>
        );
    }

    if (!service || !runtimeService) {
        return (
            <ServiceNotFound
                backTo={listDestination}
                backLabel="Launchpad services"
                title={catalog.error ? 'Service catalog unavailable' : 'Service not found'}
                message={catalog.error
                    ? httpErrorToHuman(catalog.error)
                    : 'This service may have been removed after the catalog was loaded.'}
            />
        );
    }

    // Defer the page until the server list resolves so a Pterodactyl entry does
    // not briefly render as if its server were unavailable.
    if (service.kind === 'pterodactyl' && servers.isPending && !servers.data) {
        return (
            <div className="nlp:py-12">
                <Spinner centered size="large" />
            </div>
        );
    }

    const previewAction = !service.is_visible && activeTab !== 'preview' ? (
        <PanelLink
            destination={{
                extension: 'nulaunchpad',
                screen: 'admin-service',
                params: { service: String(service.id) },
                search: { tab: 'preview' },
            }}
            className="nlp:inline-flex nlp:items-center nlp:gap-2 nlp:rounded-md nlp:border nlp:border-border nlp:px-3 nlp:py-2 nlp:text-sm nlp:font-medium nlp:hover:bg-accent/10"
        >
            <Eye className="nlp:size-4" aria-hidden />
            Preview
        </PanelLink>
    ) : null;

    const openAction = service.kind === 'link' && service.url ? (
        <a
            href={service.url}
            target="_blank"
            rel="noreferrer"
            className="nlp:inline-flex nlp:items-center nlp:gap-2 nlp:rounded-md nlp:bg-primary nlp:px-3 nlp:py-2 nlp:text-sm nlp:font-medium nlp:text-primary-foreground nlp:hover:bg-primary/90"
        >
            <ExternalLink className="nlp:size-4" aria-hidden />
            Open site
        </a>
    ) : service.kind === 'pterodactyl' && server ? (
        <PanelLink
            destination={{ to: '/server/$id', params: { id: server.attributes.identifier } }}
            className="nlp:inline-flex nlp:items-center nlp:gap-2 nlp:rounded-md nlp:bg-primary nlp:px-3 nlp:py-2 nlp:text-sm nlp:font-medium nlp:text-primary-foreground nlp:hover:bg-primary/90"
        >
            Open console
        </PanelLink>
    ) : service.kind === 'agent' && service.is_visible ? (
        // The viewer page only includes visible services, so a hidden agent entry
        // would land on "Service not found" there.
        <PanelLink
            destination={{
                extension: 'nulaunchpad',
                screen: 'launchpad-service',
                params: { service: String(service.id) },
            }}
            className="nlp:inline-flex nlp:items-center nlp:gap-2 nlp:rounded-md nlp:bg-primary nlp:px-3 nlp:py-2 nlp:text-sm nlp:font-medium nlp:text-primary-foreground nlp:hover:bg-primary/90"
        >
            Open service
        </PanelLink>
    ) : null;

    return (
        <PageContentBlock title={service.label}>
            <ServicePageHeader
                service={service}
                backTo={listDestination}
                backLabel="Launchpad services"
                badges={(
                    <>
                        {!service.is_visible && <Badge tone="neutral" variant="soft">Hidden</Badge>}
                        {service.kind === 'agent' && (
                            <Badge tone={agentStateTone(runtimeService.agent_state)} variant="soft">
                                {agentStateLabel(runtimeService.agent_state)}
                            </Badge>
                        )}
                        {safeDisplayUrl(service.api_base_url) && (
                            <Badge tone="info" variant="soft">API endpoint</Badge>
                        )}
                    </>
                )}
                actions={(
                    <>
                        {openAction}
                        {previewAction}
                        <PanelLink
                            destination={{
                                extension: 'nulaunchpad',
                                screen: 'admin-service-editor',
                                params: { service: String(service.id) },
                            }}
                            className="nlp:inline-flex nlp:items-center nlp:gap-2 nlp:rounded-md nlp:border nlp:border-border nlp:px-3 nlp:py-2 nlp:text-sm nlp:font-medium nlp:hover:bg-accent/10"
                        >
                            <Pencil className="nlp:size-4" aria-hidden />
                            Edit
                        </PanelLink>
                        <Button
                            isSecondary
                            type="button"
                            aria-label={`Delete ${service.label}`}
                            onClick={() => setDeleteOpen(true)}
                        >
                            <Trash2 className="nlp:size-4" aria-hidden />
                        </Button>
                    </>
                )}
            />

            {catalog.error && (
                <Alert type="danger" title="The catalog could not be loaded.">
                    {httpErrorToHuman(catalog.error)}
                </Alert>
            )}
            {servers.error && service.kind === 'pterodactyl' && (
                <Alert type="warning" title="The server list could not be loaded.">
                    {httpErrorToHuman(servers.error)}
                </Alert>
            )}
            {agentRuntime.isError && service.kind === 'agent' && (
                <Alert type="warning" title="Host agent runtime could not be loaded.">
                    {httpErrorToHuman(agentRuntime.error)} Health and control state may be stale.
                </Alert>
            )}

            <ServiceTabs tabs={tabs} current={activeTab} serviceId={service.id} />

            <div className="nlp:grid nlp:gap-4">
                {(activeTab === 'overview' || activeTab === 'preview') && (
                    <>
                        {activeTab === 'preview' && (
                            <Alert type="warning" title="Admin preview">
                                This service is hidden from the Launchpad. It is not visible to
                                signed-in users; only root administrators can preview it here.
                            </Alert>
                        )}
                        <ServiceMetadataSection
                            service={service}
                            apiKeyMasked={activeTab === 'overview' ? service.api_key_masked : undefined}
                            showApiKeyStatus={activeTab === 'overview'}
                        />
                        <ServiceHealthSection service={runtimeService} health={detailHealth} />
                        {service.kind === 'pterodactyl' && (
                            <ServerDetailSection
                                server={server}
                                unavailableMessage={serverUnavailableMessage}
                            />
                        )}
                        {service.kind === 'agent' && <HostMetricsSection />}
                        {service.kind === 'agent' && <AgentDetailSection service={runtimeService} />}
                        {activeTab === 'overview' && service.kind === 'agent' && !service.api_base_url && (
                            <p className="nlp:rounded-lg nlp:border nlp:border-dashed nlp:border-border nlp:p-3 nlp:text-sm nlp:text-muted-foreground">
                                Add an Application API base URL in Edit service to show a Connect tab
                                with copyable endpoint examples.
                            </p>
                        )}
                        {activeTab === 'preview' && service.api_base_url && (
                            <ServiceConnectSection service={service} />
                        )}
                        {activeTab === 'preview' && service.kind === 'link' && service.url && (
                            <p className="nlp:text-xs nlp:text-muted-foreground">
                                Opens {safeDisplayUrl(service.url) || 'the configured URL'} in a new tab.
                            </p>
                        )}
                    </>
                )}

                {activeTab === 'gateway' && isLitellm && (
                    <LiteLlmGatewaySection
                        serviceId={service.id}
                        details={liteLlm.data}
                        loading={liteLlm.isPending}
                        refreshing={liteLlm.isFetching}
                        error={liteLlm.isError ? httpErrorToHuman(liteLlm.error) : null}
                        onRefresh={() => {
                            void liteLlm.refetch();
                            void queryClient.invalidateQueries({
                                queryKey: ['nulaunchpad', 'litellm-model-map', service.id],
                            });
                            void queryClient.invalidateQueries({
                                queryKey: ['nulaunchpad', 'lmstudio-models', service.id],
                            });
                        }}
                    />
                )}

                {activeTab === 'models' && isLitellm && (
                    <LmStudioModelsSection serviceId={service.id} />
                )}

                {activeTab === 'access' && isLitellm && (
                    <AccessKeysSection
                        service={runtimeService}
                        models={liteLlm.data?.models ?? []}
                        modelsLoading={liteLlm.isPending}
                        modelsError={liteLlm.isError}
                        adminUrl={liteLlm.data?.admin_url ?? null}
                    />
                )}
                {activeTab === 'access' && isComfyUi && (
                    <ComfyUiAccessKeysSection service={runtimeService} />
                )}

                {activeTab === 'connect' && <ServiceConnectSection service={service} />}
            </div>

            <Dialog.Confirm
                open={deleteOpen}
                onClose={() => setDeleteOpen(false)}
                title="Remove this service?"
                confirm="Remove"
                pending={remove.isPending}
                onConfirmed={() => remove.mutate(service.id)}
            >
                <div className="nlp:grid nlp:gap-3">
                    <ServiceKeyConflicts service={service} action="delete" />
                    <p>
                        {service.label} will be removed from the Launchpad. This does not change the
                        {service.kind === 'pterodactyl'
                            ? ' Pterodactyl server'
                            : service.kind === 'agent'
                                ? ' host agent service'
                                : ' linked service'} itself.
                    </p>
                </div>
            </Dialog.Confirm>
        </PageContentBlock>
    );
}
