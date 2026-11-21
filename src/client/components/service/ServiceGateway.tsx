import { useQuery } from '@tanstack/react-query';
import { Button } from '@pterodactyl/sdk';
import { RefreshCw } from 'lucide-react';
import { getAdminLiteLlmModelMap } from '../../api';
import { formatTimestamp } from '../../logic';
import type { LiteLlmDetailsResponse, LiteLlmModelMapEntry } from '../../types';
import { ExtensionSettingsLink } from '../ExtensionSettingsLink';
import { HealthBadge } from '../HealthBadge';
import { ServiceSection } from './ServicePrimitives';

export function LiteLlmGatewaySection({
    serviceId,
    details,
    loading,
    refreshing,
    error,
    onRefresh,
}: {
    serviceId: number;
    details?: LiteLlmDetailsResponse;
    loading: boolean;
    refreshing: boolean;
    error: string | null;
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
    const modelMapNote = modelMapQuery.isPending
        ? 'Reading model aliases…'
        : modelMapQuery.isError || !modelMap
            ? 'The LiteLLM model map could not be read.'
            : modelMap.message ?? 'LiteLLM returned an empty model map.';

    return (
        <ServiceSection
            title="LiteLLM gateway"
            actions={onRefresh ? (
                <Button
                    isSecondary
                    size="small"
                    type="button"
                    isLoading={refreshing}
                    disabled={refreshing}
                    aria-label="Recheck LiteLLM gateway"
                    onClick={onRefresh}
                >
                    <RefreshCw className="nlp:size-4" aria-hidden />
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
                        <ModelMapTable entries={modelMapEntries} />
                    ) : (
                        <>
                            {details.models.length > 0 && (
                                <div className="nlp:mt-4">
                                    <h3 className="nlp:text-xs nlp:font-medium nlp:uppercase nlp:tracking-wide nlp:text-muted-foreground">
                                        Model aliases
                                    </h3>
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
                                <h3 className="nlp:text-xs nlp:font-medium nlp:uppercase nlp:tracking-wide nlp:text-muted-foreground">
                                    Alias to upstream map
                                </h3>
                                <p className="nlp:mt-2 nlp:text-sm nlp:text-muted-foreground">
                                    {modelMapNote}
                                </p>
                            </div>
                        </>
                    )}
                    {details.admin_url && (
                        <a
                            href={details.admin_url}
                            target="_blank"
                            rel="noreferrer"
                            className="nlp:mt-4 nlp:inline-flex nlp:text-sm nlp:font-medium nlp:text-foreground nlp:underline nlp:underline-offset-4"
                        >
                            Open LiteLLM Admin UI
                        </a>
                    )}
                </>
            ) : null}
        </ServiceSection>
    );
}

function ModelMapTable({ entries }: { entries: LiteLlmModelMapEntry[] }) {
    return (
        <div className="nlp:mt-4">
            <h3 className="nlp:text-xs nlp:font-medium nlp:uppercase nlp:tracking-wide nlp:text-muted-foreground">
                Alias to upstream map
            </h3>
            <div className="nlp:mt-2 nlp:overflow-hidden nlp:rounded-lg nlp:border nlp:border-border">
                <table className="nlp:w-full nlp:table-fixed nlp:text-left nlp:text-xs">
                    <thead className="nlp:bg-sunken/40 nlp:text-muted-foreground">
                        <tr>
                            <th scope="col" className="nlp:w-2/5 nlp:px-3 nlp:py-2 nlp:font-medium">Alias</th>
                            <th scope="col" className="nlp:px-3 nlp:py-2 nlp:font-medium">Upstream</th>
                        </tr>
                    </thead>
                    <tbody className="nlp:divide-y nlp:divide-border">
                        {entries.map((entry, index) => (
                            <tr key={`${entry.alias}-${index}`}>
                                <td className="nlp:px-3 nlp:py-2 nlp:align-top">
                                    <code className="nlp:break-all">{entry.alias}</code>
                                </td>
                                <td className="nlp:px-3 nlp:py-2 nlp:align-top">
                                    <code className="nlp:break-all nlp:text-muted-foreground">
                                        {entry.upstream ?? 'No upstream model'}
                                    </code>
                                </td>
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        </div>
    );
}
