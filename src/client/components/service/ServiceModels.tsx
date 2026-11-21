import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Badge } from '@pterodactyl/sdk';
import { getAdminLiteLlmModelMap, getAdminLmStudioModels } from '../../api';
import { lmStudioRoutingCoverage } from '../../logic';
import type { LmStudioRoutingCoverage, Tone } from '../../types';
import { ServiceSection } from './ServicePrimitives';

export function LmStudioModelsSection({ serviceId }: { serviceId: number }) {
    const inventoryQuery = useQuery({
        queryKey: ['nulaunchpad', 'lmstudio-models', serviceId],
        queryFn: () => getAdminLmStudioModels(serviceId),
        staleTime: 60_000,
        retry: false,
    });
    const modelMapQuery = useQuery({
        queryKey: ['nulaunchpad', 'litellm-model-map', serviceId],
        queryFn: () => getAdminLiteLlmModelMap(serviceId),
        staleTime: 60_000,
        retry: false,
    });
    const inventoryModels = inventoryQuery.data?.models ?? [];
    const modelMapEntries = modelMapQuery.data?.models ?? [];
    const inventoryNote = inventoryQuery.isPending
        ? 'Reading LM Studio models…'
        : inventoryQuery.isError || !inventoryQuery.data
            ? 'The LM Studio model list could not be read.'
            : inventoryQuery.data.message
                ?? (inventoryModels.length === 0 ? 'LM Studio reported no downloaded models.' : null);
    const routingCoverage = inventoryQuery.isSuccess
        && modelMapQuery.isSuccess
        && inventoryQuery.data.message === null
        && modelMapQuery.data.message === null
        ? lmStudioRoutingCoverage(inventoryModels, modelMapEntries)
        : null;
    const routingNote = modelMapQuery.isPending
        ? 'Reading LiteLLM routes…'
        : modelMapQuery.isError || !modelMapQuery.data
            ? 'The LiteLLM alias-to-upstream map could not be read, so routing coverage is unavailable.'
            : modelMapQuery.data.message;
    const hasRoutingData = inventoryModels.length > 0 || modelMapEntries.length > 0;

    return (
        <>
            <ServiceSection title="LM Studio models">
                <p className="nlp:text-sm nlp:text-muted-foreground">
                    Downloaded models and whether LM Studio has them in memory. Read-only.
                </p>
                {inventoryNote ? (
                    <p role="status" className="nlp:mt-3 nlp:text-sm nlp:text-muted-foreground">
                        {inventoryNote}
                    </p>
                ) : (
                    <div className="nlp:mt-3 nlp:overflow-hidden nlp:rounded-lg nlp:border nlp:border-border">
                        <table className="nlp:w-full nlp:table-fixed nlp:text-left nlp:text-xs">
                            <thead className="nlp:bg-sunken/40 nlp:text-muted-foreground">
                                <tr>
                                    <th scope="col" className="nlp:w-[46%] nlp:px-3 nlp:py-2 nlp:font-medium">Model</th>
                                    <th scope="col" className="nlp:w-[16%] nlp:px-3 nlp:py-2 nlp:font-medium">State</th>
                                    <th scope="col" className="nlp:px-3 nlp:py-2 nlp:font-medium">Details</th>
                                </tr>
                            </thead>
                            <tbody className="nlp:divide-y nlp:divide-border">
                                {inventoryModels.map((model) => {
                                    const loaded = model.state.toLowerCase() === 'loaded';

                                    return (
                                        <tr key={model.id}>
                                            <td className="nlp:px-3 nlp:py-2 nlp:align-top">
                                                <code className="nlp:break-all">{model.id}</code>
                                            </td>
                                            <td className="nlp:px-3 nlp:py-2 nlp:align-top">
                                                <Badge tone={loaded ? 'success' : 'neutral'} variant="soft">
                                                    {loaded ? 'Loaded' : 'Not loaded'}
                                                </Badge>
                                            </td>
                                            <td className="nlp:px-3 nlp:py-2 nlp:align-top nlp:text-muted-foreground">
                                                {model.type}
                                                {model.quantization ? ` · ${model.quantization}` : ''}
                                            </td>
                                        </tr>
                                    );
                                })}
                            </tbody>
                        </table>
                    </div>
                )}
            </ServiceSection>
            {routingCoverage && hasRoutingData ? (
                <RoutingCoverageSection coverage={routingCoverage} />
            ) : routingNote ? (
                <p role="status" className="nlp:text-sm nlp:text-muted-foreground">
                    {routingNote}
                </p>
            ) : null}
        </>
    );
}

function RoutingCoverageSection({ coverage }: { coverage: LmStudioRoutingCoverage }) {
    return (
        <ServiceSection title="Routing coverage">
            <p className="nlp:text-sm nlp:text-muted-foreground">
                Downloaded LM Studio models compared with LiteLLM&apos;s alias-to-upstream map.
                Provider prefixes such as <code>openai/</code> are ignored when matching.
            </p>
            <div className="nlp:mt-4 nlp:grid nlp:min-w-0 nlp:gap-2">
                <RoutingCoverageGroup
                    testId="routing-downloaded-routed"
                    tone="success"
                    label="Downloaded and routed"
                    count={coverage.routed.length}
                    unit="model"
                    empty="No downloaded model is routed through LiteLLM."
                >
                    {coverage.routed.map(({ model, aliases }) => (
                        <div
                            key={model.id}
                            className="nlp:flex nlp:min-w-0 nlp:max-w-full nlp:flex-wrap nlp:items-baseline nlp:gap-2"
                        >
                            <code className="nlp:min-w-0 nlp:break-all nlp:text-xs">{model.id}</code>
                            <span className="nlp:text-xs nlp:text-muted-foreground">
                                via {aliases.join(', ')}
                            </span>
                        </div>
                    ))}
                </RoutingCoverageGroup>
                <RoutingCoverageGroup
                    testId="routing-downloaded-unrouted"
                    tone="warning"
                    label="Downloaded but not routed"
                    count={coverage.unrouted.length}
                    unit="model"
                    empty="Every downloaded model has a LiteLLM route."
                >
                    {coverage.unrouted.map((model) => (
                        <code
                            key={model.id}
                            className="nlp:min-w-0 nlp:break-all nlp:text-xs"
                        >
                            {model.id}
                        </code>
                    ))}
                </RoutingCoverageGroup>
                <RoutingCoverageGroup
                    testId="routing-routed-missing"
                    tone="neutral"
                    label="Routed without a download"
                    count={coverage.missing.length}
                    unit="route"
                    empty="Every LiteLLM route points at a downloaded model."
                >
                    {coverage.missing.map((route) => (
                        <div
                            key={route.upstream}
                            className="nlp:flex nlp:min-w-0 nlp:max-w-full nlp:flex-wrap nlp:items-baseline nlp:gap-2"
                        >
                            <code className="nlp:min-w-0 nlp:break-all nlp:text-xs">{route.upstream}</code>
                            <span className="nlp:text-xs nlp:text-muted-foreground">
                                via {route.aliases.join(', ')}
                            </span>
                        </div>
                    ))}
                </RoutingCoverageGroup>
            </div>
            {coverage.missing.length > 0 && (
                <p className="nlp:mt-3 nlp:text-xs nlp:text-muted-foreground">
                    LiteLLM can also route to models outside LM Studio, such as TTS or cloud
                    providers, so a route without a local download is not always a problem.
                </p>
            )}
            {coverage.unroutedEmbeddings.length > 0 && (
                <p className="nlp:mt-3 nlp:text-xs nlp:text-muted-foreground">
                    {`${coverage.unroutedEmbeddings.length} downloaded embedding `}
                    {`${coverage.unroutedEmbeddings.length === 1 ? 'model is' : 'models are'}`}
                    {' '}not counted as a routing gap; embeddings are often used directly by local apps.
                </p>
            )}
            {coverage.unmappedRoutes > 0 && (
                <p className="nlp:mt-3 nlp:text-xs nlp:text-muted-foreground">
                    {coverage.unmappedRoutes} LiteLLM route{coverage.unmappedRoutes === 1 ? '' : 's'}
                    {' '}{coverage.unmappedRoutes === 1 ? 'has' : 'have'} no upstream model and
                    cannot be compared with the inventory.
                </p>
            )}
        </ServiceSection>
    );
}

function RoutingCoverageGroup({
    testId,
    tone,
    label,
    count,
    unit,
    empty,
    children,
}: {
    testId: string;
    tone: Tone;
    label: string;
    count: number;
    unit: 'model' | 'route';
    empty: string;
    children: ReactNode;
}) {
    return (
        <div
            data-testid={testId}
            className="nlp:min-w-0 nlp:max-w-full nlp:rounded-lg nlp:border nlp:border-border nlp:bg-sunken/40 nlp:p-3"
        >
            <div className="nlp:flex nlp:flex-wrap nlp:items-center nlp:justify-between nlp:gap-2">
                <Badge tone={tone} variant="soft">{label}</Badge>
                <span className="nlp:text-xs nlp:font-medium nlp:text-muted-foreground">
                    {count} {unit}{count === 1 ? '' : 's'}
                </span>
            </div>
            {count === 0 ? (
                <p className="nlp:mt-2 nlp:text-sm nlp:text-muted-foreground">{empty}</p>
            ) : (
                <div className="nlp:mt-2 nlp:grid nlp:min-w-0 nlp:gap-1.5">{children}</div>
            )}
        </div>
    );
}
