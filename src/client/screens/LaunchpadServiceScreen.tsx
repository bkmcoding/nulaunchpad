import { useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
    Alert,
    Button,
    PageContentBlock,
    PanelLink,
    Spinner,
    httpErrorToHuman,
    useCurrentUser,
    type PanelDestination,
    type SdkServer,
} from '@pterodactyl/sdk';
import { ExternalLink, RefreshCw } from 'lucide-react';
import { getCatalog, getServers, refreshHealth } from '../api';
import { ServiceNotFound, ServicePageHeader } from '../components/service/ServicePageHeader';
import {
    AgentDetailSection,
    ServerDetailSection,
    ServiceHealthSection,
    ServiceMetadataSection,
} from '../components/service/ServiceOverview';
import { ServiceConnectSection } from '../components/service/ServiceConnect';
import { completeHealthResults, mergeVisibleServices, safeDisplayUrl, serverById } from '../logic';
import { serviceIdFromData, type ExtensionScreenData } from '../routing';
import type { HealthResult, LaunchpadService } from '../types';

const launchpadDestination: PanelDestination = {
    extension: 'nulaunchpad',
    screen: 'launchpad',
};

export default function LaunchpadServiceScreen({ data }: { data?: ExtensionScreenData }) {
    const serviceId = serviceIdFromData(data);
    const user = useCurrentUser();
    const queryClient = useQueryClient();

    const catalog = useQuery({
        queryKey: ['nulaunchpad', 'catalog'],
        queryFn: getCatalog,
        staleTime: 30_000,
    });
    const requestedService = serviceId === null
        ? null
        : catalog.data?.services.find((candidate) => candidate.id === serviceId) ?? null;
    // The server list only matters for Pterodactyl entries; links and agents can
    // render without it.
    const servers = useQuery({
        queryKey: ['nulaunchpad', 'servers', Boolean(user.rootAdmin)],
        queryFn: () => getServers(Boolean(user.rootAdmin)),
        enabled: requestedService?.kind === 'pterodactyl',
        staleTime: 15_000,
    });
    const visible = useMemo(
        () => mergeVisibleServices(catalog.data?.services ?? [], servers.data ?? []),
        [catalog.data?.services, servers.data]
    );
    const healthIds = visible
        .filter((service) => service.health_enabled
            && (service.kind === 'link' || service.kind === 'agent'))
        .map((service) => service.id)
        .sort((left, right) => left - right);
    const health = useQuery({
        queryKey: ['nulaunchpad', 'health', healthIds.join(',')],
        queryFn: refreshHealth,
        enabled: healthIds.length > 0,
        staleTime: 10_000,
        refetchInterval: Math.max(10, catalog.data?.config.refresh_seconds ?? 30) * 1000,
        refetchOnWindowFocus: true,
    });
    const service = requestedService
        ? visible.find((candidate) => candidate.id === requestedService.id) ?? null
        : null;
    const serversByUuid = serverById(servers.data ?? []);
    const server: SdkServer | undefined = service?.server_uuid
        ? serversByUuid.get(service.server_uuid)
        : undefined;
    const healthById = completeHealthResults(
        health.data?.health ?? {},
        healthIds,
        {
            loading: health.isLoading,
            error: health.isError,
            checkedAt: health.data?.checked_at ?? new Date().toISOString(),
        }
    );
    const serviceHealth: HealthResult | undefined = service
        ? healthById[String(service.id)]
        : undefined;

    if (serviceId === null) {
        return <ServiceNotFound backTo={launchpadDestination} backLabel="Launchpad" />;
    }

    // A Pterodactyl entry only appears in `visible` once its server is present in
    // the server list, so wait for that list before deciding the service is gone.
    const waitingForCatalog = catalog.isPending && !catalog.data;
    const waitingForServers = requestedService?.kind === 'pterodactyl'
        && servers.isPending
        && !servers.data;

    if (waitingForCatalog || waitingForServers) {
        return (
            <div className="nlp:py-12">
                <Spinner centered size="large" />
            </div>
        );
    }

    if (!service) {
        const serverListFailed = requestedService?.kind === 'pterodactyl' && servers.isError;

        return (
            <ServiceNotFound
                backTo={launchpadDestination}
                backLabel="Launchpad"
                title={catalog.error
                    ? 'Launchpad unavailable'
                    : serverListFailed ? 'Server list unavailable' : 'Service not found'}
                message={catalog.error
                    ? httpErrorToHuman(catalog.error)
                    : serverListFailed
                        ? `${httpErrorToHuman(servers.error)} The service is in the catalog, but its Pterodactyl server could not be confirmed.`
                        : 'This service may have been removed, hidden, or belongs to a Pterodactyl server you cannot access.'}
            />
        );
    }

    const refresh = () => {
        void queryClient.invalidateQueries({ queryKey: ['nulaunchpad', 'catalog'] });
        if (requestedService?.kind === 'pterodactyl') {
            void queryClient.invalidateQueries({ queryKey: ['nulaunchpad', 'servers'] });
        }
        if (healthIds.length > 0) {
            void health.refetch();
        }
    };

    const openDestination = service.kind === 'pterodactyl' && server
        ? {
            to: '/server/$id',
            params: { id: server.attributes.identifier },
        } as const
        : null;

    return (
        <PageContentBlock title={service.label}>
            <ServicePageHeader
                service={service}
                backTo={launchpadDestination}
                backLabel="Launchpad"
                actions={(
                    <>
                        {service.kind === 'link' && service.url && (
                            <a
                                href={service.url}
                                target="_blank"
                                rel="noreferrer"
                                className="nlp:inline-flex nlp:items-center nlp:gap-2 nlp:rounded-md nlp:bg-primary nlp:px-3 nlp:py-2 nlp:text-sm nlp:font-medium nlp:text-primary-foreground nlp:hover:bg-primary/90"
                            >
                                <ExternalLink className="nlp:size-4" aria-hidden />
                                Open site
                            </a>
                        )}
                        {openDestination && (
                            <PanelLink
                                destination={openDestination}
                                className="nlp:inline-flex nlp:items-center nlp:gap-2 nlp:rounded-md nlp:bg-primary nlp:px-3 nlp:py-2 nlp:text-sm nlp:font-medium nlp:text-primary-foreground nlp:hover:bg-primary/90"
                            >
                                Open console
                            </PanelLink>
                        )}
                        <Button isSecondary onClick={refresh} disabled={catalog.isFetching || servers.isFetching}>
                            <RefreshCw className="nlp:size-4" aria-hidden />
                            Refresh
                        </Button>
                    </>
                )}
            />

            {catalog.error && (
                <Alert type="danger" title="The launchpad catalog could not be loaded.">
                    {httpErrorToHuman(catalog.error)}
                </Alert>
            )}
            {servers.error && (
                <Alert type="warning" title="Pterodactyl servers could not be loaded.">
                    {httpErrorToHuman(servers.error)} Server details and console access may be unavailable until it can be reached.
                </Alert>
            )}
            {health.error && (
                <Alert type="warning" title="Health checks could not be refreshed.">
                    {httpErrorToHuman(health.error)}
                </Alert>
            )}

            <div className="nlp:grid nlp:gap-4">
                <ServiceMetadataSection service={service} />
                <ServiceHealthSection service={service} health={serviceHealth} />
                {service.kind === 'pterodactyl' && (
                    <ServerDetailSection
                        server={server}
                        service={service}
                        permissions={catalog.data?.permissions}
                        unavailableMessage={servers.isError
                            ? `The Pterodactyl server list could not be loaded: ${httpErrorToHuman(servers.error)}`
                            : undefined}
                        controls
                    />
                )}
                {service.kind === 'agent' && <AgentDetailSection service={service} />}
                {service.api_base_url && <ServiceConnectSection service={service} />}
                {service.kind === 'link' && service.url && (
                    <p className="nlp:text-xs nlp:text-muted-foreground">
                        Opens {safeDisplayUrl(service.url) || 'the configured URL'} in a new tab.
                    </p>
                )}
            </div>
        </PageContentBlock>
    );
}
