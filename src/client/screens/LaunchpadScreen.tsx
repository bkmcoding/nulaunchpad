import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
    Alert,
    Button,
    Card,
    PageContentBlock,
    PageHeading,
    PanelLink,
    Spinner,
    httpErrorToHuman,
    useCurrentUser,
} from '@pterodactyl/sdk';
import { RefreshCw, Server as ServerIcon, ShieldCheck } from 'lucide-react';
import { getCatalog, getServers, refreshHealth } from '../api';
import { AgentServiceCard } from '../components/AgentServiceCard';
import { ServiceDetailDialog } from '../components/ServiceDetailDialog';
import { ServiceLinkCard } from '../components/ServiceLinkCard';
import { ServerServiceCard } from '../components/ServerServiceCard';
import {
    completeHealthResults,
    groupServices,
    healthSummary,
    mergeVisibleServices,
    serverById,
} from '../logic';
import type { HealthResult, LaunchpadCatalog, LaunchpadService, ServicePermissions } from '../types';
import type { SdkServer } from '@pterodactyl/sdk';

export default function LaunchpadScreen() {
    const user = useCurrentUser();
    const queryClient = useQueryClient();
    const [detailId, setDetailId] = useState<number | null>(null);

    const catalog = useQuery({
        queryKey: ['nulaunchpad', 'catalog'],
        queryFn: getCatalog,
        staleTime: 30_000,
    });

    const servers = useQuery({
        queryKey: ['nulaunchpad', 'servers', Boolean(user.rootAdmin)],
        queryFn: () => getServers(Boolean(user.rootAdmin)),
        staleTime: 15_000,
    });

    const visible = useMemo(
        () => mergeVisibleServices(catalog.data?.services ?? [], servers.data?.data ?? []),
        [catalog.data?.services, servers.data?.data]
    );

    const serversByUuid = useMemo(
        () => serverById(servers.data?.data ?? []),
        [servers.data?.data]
    );

    const healthIds = visible
        .filter((service) => service.health_enabled
            && (service.kind === 'link' || service.kind === 'agent'))
        .map((service) => service.id)
        .sort((left, right) => left - right);

    const refreshSeconds = Math.max(10, catalog.data?.config.refresh_seconds ?? 30);

    const health = useQuery({
        queryKey: ['nulaunchpad', 'health', healthIds.join(',')],
        queryFn: refreshHealth,
        enabled: healthIds.length > 0,
        staleTime: 10_000,
        refetchInterval: refreshSeconds * 1000,
        refetchOnWindowFocus: true,
    });

    const groups = useMemo(() => groupServices(visible), [visible]);
    const healthById = completeHealthResults(
        health.data?.health ?? {},
        healthIds,
        {
            loading: health.isLoading,
            error: health.isError,
            checkedAt: health.data?.checked_at ?? new Date().toISOString(),
        }
    );
    const summary = healthSummary(Object.values(healthById));
    const serverCount = visible.filter((service) => service.kind === 'pterodactyl').length;
    const detailService = detailId === null
        ? null
        : visible.find((service) => service.id === detailId) ?? null;
    const detailServer = detailService?.server_uuid
        ? serversByUuid.get(detailService.server_uuid)
        : undefined;

    const refresh = () => {
        void queryClient.invalidateQueries({ queryKey: ['nulaunchpad', 'catalog'] });
        void queryClient.invalidateQueries({ queryKey: ['nulaunchpad', 'servers'] });
        if (healthIds.length > 0) {
            void health.refetch();
        }
    };

    return (
        <PageContentBlock title="Launchpad">
            <PageHeading
                title="Launchpad"
                description="Home-lab links, service health, Pterodactyl power controls, and allowlisted LaunchAgent controls."
                actions={
                    <div className="nlp:flex nlp:items-center nlp:gap-2">
                        <Button isSecondary onClick={refresh} disabled={catalog.isFetching || servers.isFetching}>
                            <RefreshCw className="nlp:size-4" aria-hidden />
                            Refresh
                        </Button>
                        {user.rootAdmin && (
                            <PanelLink
                                destination={{ extension: 'nulaunchpad', screen: 'admin-links' }}
                                className="nlp:inline-flex nlp:items-center nlp:gap-2 nlp:rounded-md nlp:border nlp:border-border nlp:px-3 nlp:py-2 nlp:text-sm nlp:font-medium nlp:hover:bg-accent/10"
                            >
                                <ShieldCheck className="nlp:size-4" aria-hidden />
                                Manage links
                            </PanelLink>
                        )}
                    </div>
                }
            />

            {catalog.error && (
                <Alert type="danger" title="The launchpad catalog could not be loaded.">
                    {httpErrorToHuman(catalog.error)}
                </Alert>
            )}

            {servers.error && (
                <Alert type="warning" title="Pterodactyl servers could not be loaded.">
                    {httpErrorToHuman(servers.error)} Links remain available.
                </Alert>
            )}

            {health.error && (
                <Alert type="warning" title="Health checks could not be refreshed.">
                    {httpErrorToHuman(health.error)}
                </Alert>
            )}

            {(catalog.isLoading || servers.isLoading) && visible.length === 0 ? (
                <Spinner centered size="large" />
            ) : visible.length === 0 ? (
                <Card>
                    <div className="nlp:flex nlp:flex-col nlp:items-center nlp:gap-2 nlp:py-10 nlp:text-center">
                        <ServerIcon className="nlp:size-8 nlp:text-muted-foreground" aria-hidden />
                        <h2 className="nlp:text-lg nlp:font-semibold">No services configured</h2>
                        <p className="nlp:max-w-md nlp:text-sm nlp:text-muted-foreground">
                            An administrator can add links and Pterodactyl servers from the Launchpad links screen.
                        </p>
                    </div>
                </Card>
            ) : (
                <>
                    <div className="nlp:grid nlp:gap-3 nlp:sm:grid-cols-2 nlp:xl:grid-cols-5">
                        <SummaryTile label="Services" value={String(visible.length)} detail={`${serverCount} Pterodactyl`} />
                        <SummaryTile label="Up" value={String(summary.up)} detail="Health checks" tone="nlp:text-success" />
                        <SummaryTile label="Degraded" value={String(summary.degraded)} detail="Needs attention" tone="nlp:text-warning" />
                        <SummaryTile label="Down" value={String(summary.down)} detail="Confirmed failures" tone="nlp:text-destructive" />
                        <SummaryTile label="Unknown" value={String(summary.unknown)} detail="Could not check" tone="nlp:text-muted-foreground" />
                    </div>

                    {groups.map(([group, services]) => (
                        <section key={group} className="nlp:mt-8">
                            <div className="nlp:mb-3 nlp:flex nlp:items-baseline nlp:justify-between nlp:gap-3">
                                <h2 className="nlp:text-base nlp:font-semibold">{group}</h2>
                                <span className="nlp:text-xs nlp:text-muted-foreground">
                                    {services.length} {services.length === 1 ? 'service' : 'services'}
                                </span>
                            </div>
                            <div className="nlp:grid nlp:gap-4 nlp:sm:grid-cols-2 nlp:xl:grid-cols-3">
                                {services.map((service) => (
                                    <LaunchpadEntry
                                        key={service.id}
                                        service={service}
                                        server={service.server_uuid ? serversByUuid.get(service.server_uuid) : undefined}
                                        permissions={catalog.data?.permissions ?? {}}
                                        health={healthById[String(service.id)]}
                                        onDetails={() => setDetailId(service.id)}
                                    />
                                ))}
                            </div>
                        </section>
                    ))}

                    {healthIds.length > 0 && (
                        <p className="nlp:mt-6 nlp:text-xs nlp:text-muted-foreground">
                            Health checks refresh every {refreshSeconds} seconds.
                            {health.data?.checked_at && ` Last checked ${new Date(health.data.checked_at).toLocaleTimeString()}.`}
                        </p>
                    )}

                    <ServiceDetailDialog
                        service={detailService}
                        server={detailServer}
                        health={detailService ? healthById[String(detailService.id)] : undefined}
                        onClose={() => setDetailId(null)}
                    />
                </>
            )}
        </PageContentBlock>
    );
}

function LaunchpadEntry({
    service,
    server,
    permissions,
    health,
    onDetails,
}: {
    service: LaunchpadService;
    server?: SdkServer;
    permissions: LaunchpadCatalog['permissions'];
    health: HealthResult | undefined;
    onDetails: () => void;
}) {
    if (service.kind === 'pterodactyl' && server) {
        return <ServerServiceCard service={service} server={server} permissions={permissions} onDetails={onDetails} />;
    }

    if (service.kind === 'agent') {
        return <AgentServiceCard service={service} health={health} onDetails={onDetails} />;
    }

    return <ServiceLinkCard service={service} health={health} onDetails={onDetails} />;
}

function SummaryTile({
    label,
    value,
    detail,
    tone,
}: {
    label: string;
    value: string;
    detail: string;
    tone?: string;
}) {
    return (
        <Card className="nlp:py-4">
            <div className="nlp:text-xs nlp:font-medium nlp:uppercase nlp:tracking-wide nlp:text-muted-foreground">
                {label}
            </div>
            <div className={`nlp:mt-1 nlp:text-2xl nlp:font-semibold nlp:tabular-nums ${tone ?? ''}`}>{value}</div>
            <div className="nlp:mt-0.5 nlp:text-xs nlp:text-muted-foreground">{detail}</div>
        </Card>
    );
}
