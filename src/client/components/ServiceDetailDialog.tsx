import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import {
    Badge,
    Button,
    Dialog,
    NamedIcon,
    useCurrentUser,
    useServerResources,
} from '@pterodactyl/sdk';
import { Bot, Globe, RefreshCw, Server as ServerIcon } from 'lucide-react';
import {
    agentControlUnavailableLabel,
    agentStateLabel,
    comfyUiEndpoints,
    formatBytes,
    formatPercent,
    formatUptime,
    litellmEndpoints,
    safeDisplayUrl,
    serverState,
    stateLabel,
    usesCloudflareAccessBasicAuth,
} from '../logic';
import { AccessKeysSection } from './AccessKeysSection';
import { AgentControlButtons } from './AgentControlButtons';
import { ComfyUiAccessKeysSection } from './ComfyUiAccessKeysSection';
import { ExtensionSettingsLink } from './ExtensionSettingsLink';
import { HealthBadge } from './HealthBadge';
import { getAdminLiteLlmModelMap } from '../api';
import type { ApiAuthMode, HealthResult, LaunchpadService, LiteLlmDetailsResponse } from '../types';
import type { SdkServer } from '@pterodactyl/sdk';

export function ServiceDetailDialog({
    service,
    health,
    server,
    apiKeyMasked,
    liteLlm,
    liteLlmLoading,
    liteLlmRefreshing,
    liteLlmError,
    onLiteLlmRefresh,
    showAccessKeys = false,
    onClose,
}: {
    service: LaunchpadService | null;
    health?: HealthResult;
    server?: SdkServer;
    apiKeyMasked?: string | null;
    liteLlm?: LiteLlmDetailsResponse;
    liteLlmLoading?: boolean;
    liteLlmRefreshing?: boolean;
    liteLlmError?: string | null;
    onLiteLlmRefresh?: () => void;
    showAccessKeys?: boolean;
    onClose: () => void;
}) {
    const user = useCurrentUser();
    const contentRef = useRef<HTMLDivElement>(null);

    useEffect(() => {
        if (!service) {
            return;
        }

        const timer = window.setTimeout(() => {
            const dialog = contentRef.current?.closest('[role="dialog"]');
            if (!(dialog instanceof HTMLElement)) {
                return;
            }

            const title = dialog.querySelector<HTMLElement>('[data-part="title"]')
                ?? dialog.querySelector<HTMLElement>('h2')
                ?? dialog;
            if (!title.hasAttribute('tabindex')) {
                title.tabIndex = -1;
            }
            title.focus({ preventScroll: true });

            dialog.scrollTop = 0;
            dialog.scrollLeft = 0;

            for (const element of dialog.querySelectorAll<HTMLElement>('*')) {
                const overflowY = window.getComputedStyle(element).overflowY;
                if (overflowY === 'auto' || overflowY === 'scroll') {
                    element.scrollTop = 0;
                    element.scrollLeft = 0;
                }
            }
        }, 0);

        return () => window.clearTimeout(timer);
    }, [service?.id]);

    if (!service) {
        return null;
    }

    const isComfyUi = service.kind === 'agent' && service.agent_service_id === 'comfyui';
    const endpoints = isComfyUi ? null : litellmEndpoints(service.api_base_url);
    const comfyEndpoints = isComfyUi ? comfyUiEndpoints(service.api_base_url) : null;
    const displayUrl = safeDisplayUrl(service.url);
    const kindLabel = service.kind === 'link'
        ? 'External link'
        : service.kind === 'pterodactyl'
            ? 'Pterodactyl server'
            : 'Host agent service';
    const hasControl = service.kind === 'agent' && Boolean(service.can_control);
    const canManageLiteLlmKeys = Boolean(
        showAccessKeys
        && user.rootAdmin
        && service.kind === 'agent'
        && service.agent_service_id === 'litellm',
    );
    const canManageComfyUiKeys = Boolean(
        showAccessKeys
        && user.rootAdmin
        && service.kind === 'agent'
        && service.agent_service_id === 'comfyui',
    );
    const canManageAccessKeys = canManageLiteLlmKeys || canManageComfyUiKeys;
    const description = hasControl
        ? canManageAccessKeys
            ? 'Service metadata, health, host-agent controls, and access-key management.'
            : 'Service metadata, health, and host-agent controls.'
        : canManageAccessKeys
            ? 'Service metadata, health, and access-key management.'
            : 'Read-only service metadata, health, and agent state.';

    return (
        <Dialog
            open
            onClose={onClose}
            title={`${service.label} details`}
            description={description}
        >
            <div
                ref={contentRef}
                data-testid="service-detail-content"
                className="nlp:grid nlp:grid-cols-1 nlp:w-full nlp:min-w-0 nlp:max-w-full nlp:gap-5"
            >
                <div className="nlp:flex nlp:min-w-0 nlp:max-w-full nlp:flex-wrap nlp:items-start nlp:gap-3">
                    <span className="nlp:flex nlp:size-10 nlp:shrink-0 nlp:items-center nlp:justify-center nlp:rounded-lg nlp:bg-muted nlp:text-muted-foreground">
                        <NamedIcon
                            name={service.icon || (service.kind === 'link' ? 'globe' : service.kind === 'agent' ? 'bot' : 'server')}
                            fallback={service.kind === 'link' ? Globe : service.kind === 'agent' ? Bot : ServerIcon}
                            className="nlp:size-5"
                            aria-hidden
                        />
                    </span>
                    <div className="nlp:min-w-0 nlp:flex-1">
                        <h2 className="nlp:break-words nlp:text-lg nlp:font-semibold">
                            {service.label}
                        </h2>
                        <div className="nlp:mt-0.5 nlp:text-xs nlp:text-muted-foreground">
                            {kindLabel} · {service.group_label || 'Services'}
                        </div>
                    </div>
                    <Badge tone={hasControl || canManageAccessKeys ? 'info' : 'neutral'} variant="soft">
                        {hasControl
                            ? 'Control available'
                            : canManageAccessKeys
                                ? 'Key management'
                                : service.health_enabled
                                    ? 'Health monitored'
                                    : 'Read-only'}
                    </Badge>
                </div>

                <DetailSection title="Overview">
                    <DetailGrid>
                        <Detail term="Type" value={kindLabel} />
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
                        {apiKeyMasked && (
                            <Detail term="API key" value={apiKeyMasked} />
                        )}
                    </DetailGrid>
                </DetailSection>

                {service.kind === 'pterodactyl' && (
                    <ServerDetailSection server={server} />
                )}

                {service.kind === 'agent' && (
                    <AgentDetailSection service={service} />
                )}

                <DetailSection title="Health">
                    <HealthBadge result={health} enabled={service.health_enabled} />
                    {service.health_enabled && health ? (
                        <DetailGrid className="nlp:mt-3">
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
                </DetailSection>

                {(liteLlm || liteLlmLoading || liteLlmError) && (
                    <LiteLlmDetailSection
                        serviceId={service.id}
                        details={liteLlm}
                        loading={Boolean(liteLlmLoading)}
                        refreshing={Boolean(liteLlmRefreshing)}
                        error={liteLlmError ?? null}
                        rootAdmin={Boolean(user.rootAdmin)}
                        onRefresh={onLiteLlmRefresh}
                    />
                )}

                {canManageLiteLlmKeys && (
                    <AccessKeysSection
                        service={service}
                        models={liteLlm?.models ?? []}
                        adminUrl={liteLlm?.admin_url ?? null}
                    />
                )}

                {canManageComfyUiKeys && (
                    <ComfyUiAccessKeysSection service={service} />
                )}

                {comfyEndpoints && (
                    <ComfyUiApiSection
                        endpoints={comfyEndpoints}
                        authMode={service.api_auth_mode ?? 'none'}
                    />
                )}

                {endpoints && (
                    <ApplicationEndpointSection
                        endpoints={endpoints}
                        authMode={service.api_auth_mode ?? 'none'}
                    />
                )}

                {!endpoints && !comfyEndpoints && service.kind === 'agent' && Boolean(user.rootAdmin) && (
                    <p className="nlp:rounded-lg nlp:border nlp:border-dashed nlp:border-border nlp:p-3 nlp:text-sm nlp:text-muted-foreground">
                        {isComfyUi
                            ? 'Add an Application API base URL in Manage links to show copyable ComfyUI endpoints here.'
                            : 'Add an Application API base URL in Manage links to show copyable LiteLLM/OpenAI-compatible endpoints here.'}
                    </p>
                )}
            </div>

            <Dialog.Footer>
                <Button isSecondary onClick={onClose}>
                    Close
                </Button>
            </Dialog.Footer>
        </Dialog>
    );
}

function ServerDetailSection({ server }: { server?: SdkServer }) {
    if (!server) {
        return (
            <DetailSection title="Server">
                <p className="nlp:text-sm nlp:text-muted-foreground">
                    The Pterodactyl server is no longer available to this account.
                </p>
            </DetailSection>
        );
    }

    return <AvailableServerDetail server={server} />;
}

function AvailableServerDetail({ server }: { server: SdkServer }) {
    const resources = useServerResources(server.attributes.uuid);
    const state = serverState(server, resources.data);
    const usage = resources.data?.attributes.resources;
    const limits = server.attributes.limits;
    const memoryLimit = limits.memory > 0 ? limits.memory * 1024 * 1024 : null;
    const diskLimit = limits.disk > 0 ? limits.disk * 1024 * 1024 : null;

    return (
        <DetailSection title="Server">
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
                <p className="nlp:mt-2 nlp:text-xs nlp:text-muted-foreground">Reading server resources…</p>
            )}
        </DetailSection>
    );
}

function AgentDetailSection({ service }: { service: LaunchpadService }) {
    return (
        <DetailSection title="Host agent">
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
        </DetailSection>
    );
}

function LiteLlmDetailSection({
    serviceId,
    details,
    loading,
    refreshing,
    error,
    rootAdmin,
    onRefresh,
}: {
    serviceId: number;
    details?: LiteLlmDetailsResponse;
    loading: boolean;
    refreshing: boolean;
    error: string | null;
    rootAdmin: boolean;
    onRefresh?: () => void;
}) {
    const modelMapQuery = useQuery({
        queryKey: ['nulaunchpad', 'litellm-model-map', serviceId],
        queryFn: () => getAdminLiteLlmModelMap(serviceId),
        enabled: details !== undefined,
        staleTime: 60_000,
        retry: false,
    });
    const modelMap = modelMapQuery.data ?? null;
    const modelMapEntries = modelMap?.models ?? [];
    const modelMapNote = modelMapQuery.isLoading
        ? 'Reading model aliases…'
        : modelMapQuery.isError
            ? 'The LiteLLM model map could not be read.'
            : modelMap?.message ?? 'LiteLLM returned an empty model map.';

    return (
        <DetailSection
            title="LiteLLM gateway"
            actions={onRefresh ? (
                <Button
                    isSecondary
                    size="xsmall"
                    type="button"
                    isLoading={refreshing}
                    disabled={refreshing}
                    aria-label="Recheck LiteLLM gateway"
                    onClick={onRefresh}
                >
                    <RefreshCw className="nlp:size-3.5" aria-hidden />
                    Refresh
                </Button>
            ) : undefined}
        >
            {error && (
                <p
                    role="status"
                    className={`nlp:text-sm nlp:text-muted-foreground${details ? ' nlp:mb-3' : ''}`}
                >
                    {details
                        ? `Recheck failed: ${error} · showing the previous result from ${formatTimestamp(details.checked_at)}.`
                        : (
                            <>
                                LiteLLM gateway details are unavailable: {error}
                                {' '}Open <ExtensionSettingsLink /> to review the LiteLLM settings.
                            </>
                        )}
                </p>
            )}
            {loading && !details ? (
                <p className="nlp:text-sm nlp:text-muted-foreground">Reading LiteLLM gateway…</p>
            ) : details ? (
                <>
                    <HealthBadge
                        result={{
                            state: details.gateway.state,
                            http_status: details.gateway.http_status,
                            latency_ms: details.gateway.latency_ms,
                            checked_at: details.checked_at,
                            message: null,
                        }}
                        enabled
                    />
                    {details.gateway.message && (
                        <p className="nlp:mt-2 nlp:text-sm nlp:text-muted-foreground">
                            {details.gateway.message}
                            {' '}Open <ExtensionSettingsLink /> to review the LiteLLM settings.
                        </p>
                    )}
                    {modelMapEntries.length > 0 ? (
                        <div className="nlp:mt-4">
                            <div className="nlp:text-xs nlp:font-medium nlp:uppercase nlp:tracking-wide nlp:text-muted-foreground">
                                Alias to upstream map
                            </div>
                            <div className="nlp:mt-2 nlp:grid nlp:min-w-0 nlp:gap-1.5">
                                {modelMapEntries.map((entry, index) => (
                                    <div
                                        key={`${entry.alias}-${index}`}
                                        className="nlp:flex nlp:min-w-0 nlp:max-w-full nlp:flex-wrap nlp:items-baseline nlp:gap-2 nlp:rounded-md nlp:border nlp:border-border nlp:bg-sunken/40 nlp:px-2 nlp:py-1.5"
                                    >
                                        <code className="nlp:min-w-0 nlp:break-all nlp:text-xs">
                                            {entry.alias}
                                        </code>
                                        <span aria-hidden className="nlp:text-xs nlp:text-muted-foreground">
                                            →
                                        </span>
                                        <code className="nlp:min-w-0 nlp:break-all nlp:text-xs nlp:text-muted-foreground">
                                            {entry.upstream ?? 'No upstream model'}
                                        </code>
                                    </div>
                                ))}
                            </div>
                        </div>
                    ) : (
                        <>
                            {details.models.length > 0 && (
                                <div className="nlp:mt-4">
                                    <div className="nlp:text-xs nlp:font-medium nlp:uppercase nlp:tracking-wide nlp:text-muted-foreground">
                                        Model aliases
                                    </div>
                                    <div className="nlp:mt-2 nlp:flex nlp:flex-wrap nlp:gap-1.5">
                                        {details.models.map((model) => (
                                            <code
                                                key={model}
                                                className="nlp:min-w-0 nlp:max-w-full nlp:break-all nlp:rounded-md nlp:border nlp:border-border nlp:bg-sunken/40 nlp:px-2 nlp:py-1 nlp:text-xs"
                                            >
                                                {model}
                                            </code>
                                        ))}
                                    </div>
                                </div>
                            )}
                            <div className="nlp:mt-4">
                                <div className="nlp:text-xs nlp:font-medium nlp:uppercase nlp:tracking-wide nlp:text-muted-foreground">
                                    Alias to upstream map
                                </div>
                                <p className="nlp:mt-2 nlp:text-sm nlp:text-muted-foreground">
                                    {modelMapNote}
                                </p>
                            </div>
                        </>
                    )}
                    {rootAdmin && details.admin_url && (
                        <a
                            href={details.admin_url}
                            target="_blank"
                            rel="noreferrer"
                            className="nlp:mt-4 nlp:inline-flex nlp:text-sm nlp:font-medium nlp:text-accent-foreground nlp:underline nlp:underline-offset-4"
                        >
                            Open LiteLLM Admin UI
                        </a>
                    )}
                </>
            ) : null}
        </DetailSection>
    );
}

function ApplicationEndpointSection({
    endpoints,
    authMode,
}: {
    endpoints: NonNullable<ReturnType<typeof litellmEndpoints>>;
    authMode: ApiAuthMode;
}) {
    const securedGateway = usesCloudflareAccessBasicAuth(authMode);
    const envSnippet = securedGateway
        ? [
            `OPENAI_BASE_URL="${endpoints.base}"`,
            '',
            '# Cloudflare Access service token',
            'CF_ACCESS_CLIENT_ID="<Access service token ID>"',
            'CF_ACCESS_CLIENT_SECRET="<Access service token secret>"',
            '',
            '# Caddy Basic auth',
            'GATEWAY_CLIENT_ID="<Caddy Basic client ID>"',
            'GATEWAY_CLIENT_KEY="<Caddy Basic client key>"',
        ].join('\n')
        : `OPENAI_BASE_URL="${endpoints.base}"\n# Add the authentication required by this endpoint.`;
    const authSnippet = [
        'CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID',
        'CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET',
        'Authorization: Basic <base64(Caddy client ID:Caddy client key)>',
    ].join('\n');
    const curlSnippet = `curl "${endpoints.models}" \\\n  -H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" \\\n  -H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET" \\\n  -u "$GATEWAY_CLIENT_ID:$GATEWAY_CLIENT_KEY"`;
    const chatSnippet = `curl "${endpoints.chatCompletions}" \\\n  -H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" \\\n  -H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET" \\\n  -u "$GATEWAY_CLIENT_ID:$GATEWAY_CLIENT_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model":"<model-name>","messages":[{"role":"user","content":"Hello"}]}'`;

    return (
        <DetailSection title="Use with your app">
            <p className="nlp:text-sm nlp:text-muted-foreground">
                {securedGateway
                    ? 'This public endpoint uses Cloudflare Access and Caddy Basic auth. Send both the CF-Access-* headers and Basic credentials. NuLaunchpad never stores or displays either credential.'
                    : 'Use these endpoints with the authentication required by your deployment. NuLaunchpad never stores or displays credentials.'}
            </p>
            <div className="nlp:mt-3 nlp:grid nlp:min-w-0 nlp:gap-2">
                <CopyRow label="OPENAI_BASE_URL" value={endpoints.base} />
                <CopyRow label="Models endpoint" value={endpoints.models} />
                <CopyRow label="Chat completions endpoint" value={endpoints.chatCompletions} />
            </div>
            <div className="nlp:mt-4 nlp:grid nlp:min-w-0 nlp:gap-3">
                {securedGateway ? (
                    <>
                        <CodeBlock label="Authentication headers" value={authSnippet} />
                        <CodeBlock label="Environment" value={envSnippet} />
                        <CodeBlock label="List models" value={curlSnippet} />
                        <CodeBlock label="Chat request" value={chatSnippet} />
                    </>
                ) : (
                    <CodeBlock label="Environment" value={envSnippet} />
                )}
            </div>
        </DetailSection>
    );
}

function ComfyUiApiSection({
    endpoints,
    authMode,
}: {
    endpoints: NonNullable<ReturnType<typeof comfyUiEndpoints>>;
    authMode: ApiAuthMode;
}) {
    const securedEndpoint = usesCloudflareAccessBasicAuth(authMode);
    const authSnippet = [
        'CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID',
        'CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET',
        'Authorization: Basic <base64(Caddy client ID:Caddy client key)>',
    ].join('\n');
    const envSnippet = securedEndpoint
        ? [
            `COMFYUI_URL="${endpoints.base}"`,
            `COMFYUI_WS_URL="${endpoints.websocket}"`,
            '',
            '# Cloudflare Access service token',
            'CF_ACCESS_CLIENT_ID="<Access service token ID>"',
            'CF_ACCESS_CLIENT_SECRET="<Access service token secret>"',
            '',
            '# Caddy Basic auth',
            'GATEWAY_CLIENT_ID="<Caddy Basic client ID>"',
            'GATEWAY_CLIENT_KEY="<Caddy Basic client key>"',
        ].join('\n')
        : `COMFYUI_URL="${endpoints.base}"\nCOMFYUI_WS_URL="${endpoints.websocket}"\n# Add the authentication required by this endpoint.`;

    return (
        <DetailSection title="ComfyUI API access">
            <p className="nlp:text-sm nlp:text-muted-foreground">
                {securedEndpoint
                    ? 'The credential values below are placeholders. Create a Cloudflare Access service token in Access keys above, then send its client ID and secret as CF-Access-* headers. NuLaunchpad shows the Cloudflare Access client secret only once at creation and never stores it; the Caddy Basic credential is not stored or displayed here; it remains a separate origin secret.'
                    : 'The credential values below are placeholders. Use the authentication your deployment requires. NuLaunchpad shows a Cloudflare Access client secret only once at creation and never stores it.'}
            </p>
            <div className="nlp:mt-3 nlp:grid nlp:min-w-0 nlp:gap-2">
                <CopyRow label="Base URL" value={endpoints.base} />
                <CopyRow label="Upload endpoint" value={endpoints.upload} />
                <CopyRow label="Prompt endpoint" value={endpoints.prompt} />
                <CopyRow label="WebSocket endpoint" value={endpoints.websocket} />
            </div>
            <p className="nlp:mt-2 nlp:text-xs nlp:text-muted-foreground">
                On the bundled public gateway, uploads to <code>/upload/image</code> and
                {' '}<code>/upload/mask</code> are capped at 32 MB; prompt JSON is capped at
                {' '}4 MB and other ComfyUI requests at 8 MB. The gateway also accepts
                {' '}<code>/comfy/ws</code> as a WebSocket alias for <code>/ws</code>.
            </p>
            <div className="nlp:mt-4 nlp:grid nlp:min-w-0 nlp:gap-3">
                {securedEndpoint && (
                    <CodeBlock label="Authentication headers" value={authSnippet} />
                )}
                <CodeBlock label="Environment" value={envSnippet} />
            </div>
        </DetailSection>
    );
}

function DetailSection({
    title,
    children,
    actions,
}: {
    title: string;
    children: ReactNode;
    actions?: ReactNode;
}) {
    return (
        <section className="nlp:min-w-0 nlp:max-w-full nlp:rounded-lg nlp:border nlp:border-border nlp:p-4">
            <div className="nlp:flex nlp:flex-wrap nlp:items-center nlp:justify-between nlp:gap-3">
                <h3 className="nlp:text-sm nlp:font-semibold">{title}</h3>
                {actions}
            </div>
            <div className="nlp:mt-3 nlp:min-w-0">{children}</div>
        </section>
    );
}

function DetailGrid({ children, className = '' }: { children: ReactNode; className?: string }) {
    return <dl className={`nlp:grid nlp:min-w-0 nlp:gap-2 nlp:sm:grid-cols-2 ${className}`}>{children}</dl>;
}

function Detail({ term, value }: { term: string; value: string }) {
    return (
        <div className="nlp:min-w-0">
            <dt className="nlp:text-xs nlp:font-medium nlp:uppercase nlp:tracking-wide nlp:text-muted-foreground">
                {term}
            </dt>
            <dd className="nlp:mt-0.5 nlp:break-words nlp:text-sm">{value}</dd>
        </div>
    );
}

function CopyRow({ label, value }: { label: string; value: string }) {
    return (
        <div className="nlp:flex nlp:min-w-0 nlp:max-w-full nlp:flex-wrap nlp:items-center nlp:justify-between nlp:gap-3 nlp:rounded-md nlp:border nlp:border-border nlp:bg-sunken/40 nlp:px-3 nlp:py-2">
            <div className="nlp:min-w-0">
                <div className="nlp:text-xs nlp:font-medium nlp:text-muted-foreground">{label}</div>
                <code className="nlp:mt-0.5 nlp:block nlp:break-all nlp:text-sm">{value}</code>
            </div>
            <CopyButton value={value} label={`Copy ${label}`} />
        </div>
    );
}

function CodeBlock({ label, value }: { label: string; value: string }) {
    return (
        <div className="nlp:min-w-0 nlp:max-w-full nlp:overflow-hidden nlp:rounded-lg nlp:border nlp:border-border">
            <div className="nlp:flex nlp:flex-wrap nlp:items-center nlp:justify-between nlp:gap-2 nlp:border-b nlp:border-border nlp:bg-muted/40 nlp:px-3 nlp:py-2">
                <span className="nlp:text-xs nlp:font-medium">{label}</span>
                <CopyButton value={value} label={`Copy ${label} snippet`} />
            </div>
            <pre className="nlp:min-w-0 nlp:max-w-full nlp:overflow-x-auto nlp:bg-sunken/30 nlp:p-3 nlp:text-xs">
                <code>{value}</code>
            </pre>
        </div>
    );
}

function CopyButton({ value, label }: { value: string; label: string }) {
    const [result, setResult] = useState<'idle' | 'copied' | 'error'>('idle');
    const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

    useEffect(() => () => {
        if (timer.current !== null) {
            clearTimeout(timer.current);
        }
    }, []);

    const copy = async () => {
        try {
            await copyText(value);
            setResult('copied');
        } catch {
            setResult('error');
        }

        if (timer.current !== null) {
            clearTimeout(timer.current);
        }

        timer.current = setTimeout(() => setResult('idle'), 2_000);
    };

    return (
        <Button
            isSecondary
            size="xsmall"
            type="button"
            aria-label={label}
            onClick={() => void copy()}
        >
            {result === 'copied' ? 'Copied' : result === 'error' ? 'Copy failed' : 'Copy'}
        </Button>
    );
}

async function copyText(value: string): Promise<void> {
    if (navigator.clipboard?.writeText) {
        try {
            await navigator.clipboard.writeText(value);
            return;
        } catch {
            // Fall through to the selection-based fallback when the browser
            // exposes the API but refuses it (insecure origin or permissions).
        }
    }

    if (typeof document.execCommand !== 'function') {
        throw new Error('Clipboard access is unavailable.');
    }

    const area = document.createElement('textarea');
    area.value = value;
    area.setAttribute('readonly', '');
    area.style.position = 'fixed';
    area.style.opacity = '0';
    document.body.appendChild(area);

    try {
        area.select();
        if (!document.execCommand('copy')) {
            throw new Error('Clipboard access is unavailable.');
        }
    } finally {
        document.body.removeChild(area);
    }
}

function formatTimestamp(value: string): string {
    const date = new Date(value);

    return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}
