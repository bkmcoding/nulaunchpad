import type { ReactNode } from 'react';
import { NamedIcon, PageContentBlock, PageHeading, PanelLink } from '@pterodactyl/sdk';
import { Bot, ChevronRight, Globe, Server as ServerIcon } from 'lucide-react';
import type { LaunchpadService } from '../../types';
import type { PanelDestination } from '@pterodactyl/sdk';
import { serviceKindLabel } from './ServicePrimitives';

export function ServicePageHeader({
    service,
    backTo,
    backLabel,
    badges,
    actions,
}: {
    service: LaunchpadService;
    backTo: PanelDestination;
    backLabel: string;
    badges?: ReactNode;
    actions?: ReactNode;
}) {
    const iconName = service.icon
        || (service.kind === 'link' ? 'globe' : service.kind === 'agent' ? 'bot' : 'server');
    const Fallback = service.kind === 'link' ? Globe : service.kind === 'agent' ? Bot : ServerIcon;

    return (
        <header className="nlp:mb-6 nlp:min-w-0">
            <nav aria-label="Breadcrumb" className="nlp:mb-3 nlp:flex nlp:items-center nlp:gap-1.5 nlp:text-xs nlp:text-muted-foreground">
                <PanelLink
                    destination={backTo}
                    className="nlp:rounded-sm nlp:font-medium nlp:hover:text-foreground nlp:focus-visible:outline-none nlp:focus-visible:ring-2 nlp:focus-visible:ring-ring"
                >
                    {backLabel}
                </PanelLink>
                <ChevronRight className="nlp:size-3.5" aria-hidden />
                <span className="nlp:truncate">{service.label}</span>
            </nav>
            <div className="nlp:flex nlp:min-w-0 nlp:flex-col nlp:gap-4 nlp:sm:flex-row nlp:sm:items-start nlp:sm:justify-between">
                <div className="nlp:flex nlp:min-w-0 nlp:items-start nlp:gap-4">
                    <span className="nlp:flex nlp:size-12 nlp:shrink-0 nlp:items-center nlp:justify-center nlp:rounded-xl nlp:bg-muted nlp:text-muted-foreground">
                        <NamedIcon
                            name={iconName}
                            fallback={Fallback}
                            className="nlp:size-6"
                            aria-hidden
                        />
                    </span>
                    <div className="nlp:min-w-0">
                        <h1 className="nlp:break-words nlp:text-2xl nlp:font-semibold">{service.label}</h1>
                        <p className="nlp:mt-1 nlp:text-sm nlp:text-muted-foreground">
                            {serviceKindLabel(service)} · {service.group_label || 'Services'}
                        </p>
                        {badges && (
                            <div className="nlp:mt-3 nlp:flex nlp:flex-wrap nlp:items-center nlp:gap-2">
                                {badges}
                            </div>
                        )}
                    </div>
                </div>
                {actions && (
                    <div className="nlp:flex nlp:flex-wrap nlp:items-center nlp:gap-2">
                        {actions}
                    </div>
                )}
            </div>
        </header>
    );
}

export function ServiceNotFound({
    backTo,
    backLabel,
    title = 'Service not found',
    message = 'This service may have been removed, hidden, or is no longer available to your account.',
}: {
    backTo: PanelDestination;
    backLabel: string;
    title?: string;
    message?: string;
}) {
    return (
        <PageContentBlock title={title}>
            <PageHeading
                title={title}
                description={message}
                actions={(
                    <PanelLink
                        destination={backTo}
                        className="nlp:inline-flex nlp:items-center nlp:gap-2 nlp:rounded-md nlp:border nlp:border-border nlp:px-3 nlp:py-2 nlp:text-sm nlp:font-medium nlp:hover:bg-accent/10"
                    >
                        Back to {backLabel}
                    </PanelLink>
                )}
            />
        </PageContentBlock>
    );
}

export type ServiceTabId = 'overview' | 'preview' | 'gateway' | 'models' | 'access' | 'connect';

export interface ServiceTab {
    id: ServiceTabId;
    label: string;
}

export function ServiceTabs({
    tabs,
    current,
    serviceId,
}: {
    tabs: ServiceTab[];
    current: ServiceTabId;
    serviceId: number;
}) {
    if (tabs.length < 2) {
        return null;
    }

    return (
        <nav
            aria-label="Service sections"
            className="nlp:mb-6 nlp:flex nlp:gap-1 nlp:overflow-x-auto nlp:border-b nlp:border-border"
        >
            {tabs.map((tab) => {
                const selected = tab.id === current;

                return (
                    <PanelLink
                        key={tab.id}
                        destination={{
                            extension: 'nulaunchpad',
                            screen: 'admin-service',
                            params: { service: String(serviceId) },
                            search: { tab: tab.id },
                        }}
                        aria-current={selected ? 'page' : undefined}
                        className={`nlp:shrink-0 nlp:border-b-2 nlp:px-3 nlp:py-2.5 nlp:text-sm nlp:font-medium nlp:transition-colors nlp:focus-visible:outline-none nlp:focus-visible:ring-2 nlp:focus-visible:ring-ring ${
                            selected
                                ? 'nlp:border-accent nlp:text-foreground'
                                : 'nlp:border-transparent nlp:text-muted-foreground nlp:hover:text-foreground'
                        }`}
                    >
                        {tab.label}
                    </PanelLink>
                );
            })}
        </nav>
    );
}
