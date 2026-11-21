import { useQuery } from '@tanstack/react-query';
import {
    Card,
    NamedIcon,
    PanelLink,
    Spinner,
    useCurrentUser,
} from '@pterodactyl/sdk';
import { ArrowRight, Globe, Rocket, Server as ServerIcon } from 'lucide-react';
import { getCatalog, getServers } from '../api';
import { mergeVisibleServices, safeDisplayUrl, serverById } from '../logic';
import type { LaunchpadService } from '../types';
import type { SdkServer } from '@pterodactyl/sdk';

const MAX_QUICK_LINKS = 4;

export default function DashboardLaunchpad() {
    const user = useCurrentUser();

    const catalog = useQuery({
        queryKey: ['nulaunchpad', 'catalog'],
        queryFn: getCatalog,
        staleTime: 30_000,
    });

    const servers = useQuery({
        queryKey: ['nulaunchpad', 'servers', Boolean(user.rootAdmin)],
        queryFn: () => getServers(Boolean(user.rootAdmin)),
        staleTime: 30_000,
    });

    const visible = mergeVisibleServices(
        catalog.data?.services ?? [],
        servers.data ?? []
    );
    const byUuid = serverById(servers.data ?? []);
    const quickLinks = visible.slice(0, MAX_QUICK_LINKS);
    const loading = catalog.isPending || servers.isPending;

    return (
        <Card
            title="Launchpad"
            icon={Rocket}
            actions={
                <div className="nlp:flex nlp:items-center nlp:gap-3">
                    {user.rootAdmin && (
                        <PanelLink
                            destination={{ extension: 'nulaunchpad', screen: 'admin-links' }}
                            className="nlp:text-xs nlp:font-medium nlp:text-muted-foreground nlp:hover:text-foreground"
                        >
                            Manage
                        </PanelLink>
                    )}
                    <PanelLink
                        destination={{ extension: 'nulaunchpad', screen: 'launchpad' }}
                        className="nlp:inline-flex nlp:items-center nlp:gap-1 nlp:text-sm nlp:font-medium nlp:text-foreground"
                    >
                        Open Launchpad
                        <ArrowRight className="nlp:size-4" aria-hidden />
                    </PanelLink>
                </div>
            }
        >
            <p className="nlp:mb-3 nlp:text-xs nlp:text-muted-foreground">
                Your home-lab links and server shortcuts, without leaving the dashboard.
            </p>

            {loading && quickLinks.length === 0 ? (
                <Spinner size="small" />
            ) : quickLinks.length > 0 ? (
                <>
                    <div className="nlp:grid nlp:gap-2 nlp:sm:grid-cols-2 nlp:xl:grid-cols-4">
                        {quickLinks.map((service) => (
                            <QuickLink
                                key={service.id}
                                service={service}
                                server={service.server_uuid ? byUuid.get(service.server_uuid) : undefined}
                            />
                        ))}
                    </div>
                    {visible.length > MAX_QUICK_LINKS && (
                        <p className="nlp:mt-3 nlp:text-xs nlp:text-muted-foreground">
                            +{visible.length - MAX_QUICK_LINKS} more on the Launchpad.
                        </p>
                    )}
                </>
            ) : (
                <div className="nlp:flex nlp:items-center nlp:justify-between nlp:gap-3 nlp:rounded-lg nlp:border nlp:border-dashed nlp:border-border nlp:px-3 nlp:py-2.5">
                    <span className="nlp:text-sm nlp:text-muted-foreground">
                        No Launchpad services yet.
                    </span>
                    <PanelLink
                        destination={{ extension: 'nulaunchpad', screen: 'launchpad' }}
                        className="nlp:text-sm nlp:font-medium nlp:text-foreground"
                    >
                        View Launchpad
                    </PanelLink>
                </div>
            )}
        </Card>
    );
}

function QuickLink({
    service,
    server,
}: {
    service: LaunchpadService;
    server?: SdkServer;
}) {
    const link = service.kind === 'link';
    const agent = service.kind === 'agent';
    const iconName = service.icon || (link ? 'globe' : agent ? 'bot' : 'server');
    const subtitle = service.group_label || (link ? 'Link' : agent ? 'Host agent' : server?.attributes.name || 'Server');
    const commonClassName =
        'nlp:flex nlp:min-w-0 nlp:items-center nlp:gap-2.5 nlp:rounded-lg nlp:border nlp:border-border nlp:bg-sunken/40 nlp:px-3 nlp:py-2 nlp:text-sm nlp:transition-colors nlp:hover:border-accent nlp:hover:bg-accent/5';

    const content = (
        <>
            <span className="nlp:flex nlp:size-8 nlp:shrink-0 nlp:items-center nlp:justify-center nlp:rounded-md nlp:bg-muted nlp:text-muted-foreground">
                <NamedIcon
                    name={iconName}
                    fallback={link ? Globe : ServerIcon}
                    className="nlp:size-4"
                    aria-hidden
                />
            </span>
            <span className="nlp:min-w-0">
                <span className="nlp:block nlp:truncate nlp:font-medium">{service.label}</span>
                <span className="nlp:block nlp:truncate nlp:text-xs nlp:text-muted-foreground">
                    {subtitle}
                </span>
            </span>
        </>
    );

    if (link && service.url) {
        return (
            <a
                href={service.url}
                target="_blank"
                rel="noreferrer"
                className={commonClassName}
                title={safeDisplayUrl(service.url) ?? undefined}
            >
                {content}
            </a>
        );
    }

    if (agent) {
        return (
            <PanelLink
                destination={{
                    extension: 'nulaunchpad',
                    screen: 'launchpad-service',
                    params: { service: String(service.id) },
                }}
                className={commonClassName}
            >
                {content}
            </PanelLink>
        );
    }

    if (server) {
        return (
            <PanelLink
                destination={{ to: '/server/$id', params: { id: server.attributes.identifier } }}
                className={commonClassName}
            >
                {content}
            </PanelLink>
        );
    }

    return null;
}
