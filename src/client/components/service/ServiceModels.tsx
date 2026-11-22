import { useEffect, useId, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Alert, Badge, Button, Dialog, Input, httpErrorToHuman, toast } from '@pterodactyl/sdk';
import { Info, SlidersHorizontal } from 'lucide-react';
import {
    estimateAdminLmStudioModel,
    getAgentMetrics,
    getAdminLiteLlmModelMap,
    getAdminLmStudioOperation,
    getAdminLmStudioModels,
    loadAdminLmStudioModel,
    smokeAdminLmStudioModel,
    swapAdminLmStudioModel,
    unloadAdminLmStudioModel,
    upsertAdminLiteLlmModelAlias,
    type LmStudioLoadOptions,
} from '../../api';
import {
    apiErrorMessage,
    formatBytes,
    lmStudioRoutingCoverage,
    modelAliasFromModelId,
    pressureLabel,
} from '../../logic';
import type {
    LmStudioEstimate,
    LmStudioModel,
    LmStudioOperation,
    LmStudioOperationState,
    LmStudioRoutingCoverage,
    LmStudioSmokeResult,
    Tone,
} from '../../types';
import { ServiceSection } from './ServicePrimitives';

type TrackedOperation = { id: string; action: 'load' | 'unload' | 'swap'; model: string };
type LoadRequest = { model: string; override: boolean; options: LmStudioLoadOptions };
type SwapRequest = { model: string; instanceId: string; options: LmStudioLoadOptions };
type LoadDraft = {
    contextLength: string;
    evalBatchSize: string;
    numExperts: string;
    flashAttention: 'default' | 'on' | 'off';
    offloadKvCache: 'default' | 'gpu' | 'cpu';
};
type FitConflict =
    | { kind: 'load'; request: LoadRequest; message: string }
    | { kind: 'swap'; request: SwapRequest; message: string };

const EMPTY_DRAFT: LoadDraft = {
    contextLength: '',
    evalBatchSize: '',
    numExperts: '',
    flashAttention: 'default',
    offloadKvCache: 'default',
};

function optionalInt(value: string): number | null {
    const parsed = Number(value);

    return Number.isInteger(parsed) && parsed > 0 ? parsed : null;
}

function hasDraftOverrides(draft: LoadDraft): boolean {
    return optionalInt(draft.contextLength) !== null
        || optionalInt(draft.evalBatchSize) !== null
        || optionalInt(draft.numExperts) !== null
        || draft.flashAttention !== 'default'
        || draft.offloadKvCache !== 'default';
}

function withoutKey<T>(record: Record<string, T>, key: string): Record<string, T> {
    const next = { ...record };
    delete next[key];

    return next;
}

function isTerminalOperation(state: LmStudioOperationState): boolean {
    return state === 'succeeded' || state === 'failed' || state === 'noop' || state === 'unknown';
}

export function LmStudioModelsSection({
    serviceId,
    pollIntervalMs = 2_000,
}: {
    serviceId: number;
    pollIntervalMs?: number;
}) {
    const queryClient = useQueryClient();
    const [tracked, setTracked] = useState<TrackedOperation | null>(null);
    const [conflict, setConflict] = useState<string | null>(null);
    const [fitConflict, setFitConflict] = useState<FitConflict | null>(null);
    const [loadDrafts, setLoadDrafts] = useState<Record<string, LoadDraft>>({});
    const [optionsTarget, setOptionsTarget] = useState<LmStudioModel | null>(null);
    const [optionsDraft, setOptionsDraft] = useState<LoadDraft>(EMPTY_DRAFT);
    const [estimates, setEstimates] = useState<Record<string, LmStudioEstimate>>({});
    const [estimateErrors, setEstimateErrors] = useState<Record<string, string>>({});
    const [checkingModel, setCheckingModel] = useState<string | null>(null);
    const [routeTarget, setRouteTarget] = useState<LmStudioModel | null>(null);
    const [routeAlias, setRouteAlias] = useState('');
    const [routeError, setRouteError] = useState<string | null>(null);
    const [smokeResults, setSmokeResults] = useState<Record<string, LmStudioSmokeResult>>({});
    const [smokeErrors, setSmokeErrors] = useState<Record<string, string>>({});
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
    const metricsQuery = useQuery({
        queryKey: ['nulaunchpad', 'host-metrics'],
        queryFn: getAgentMetrics,
        refetchInterval: 15_000,
        staleTime: 5_000,
        retry: false,
    });
    const memory = metricsQuery.data?.metrics.memory;
    const availableBytes = memory?.available_bytes ?? null;
    const loadMemory = metricsQuery.data?.model_load;
    const reserveBytes = loadMemory?.memory_reserve_bytes ?? 0;
    const usableBytes = loadMemory ? loadMemory.usable_memory_bytes : availableBytes;
    const draftFor = (model: LmStudioModel): LoadDraft => loadDrafts[model.id] ?? EMPTY_DRAFT;
    const openOptions = (model: LmStudioModel) => {
        setOptionsTarget(model);
        setOptionsDraft(loadDrafts[model.id] ?? EMPTY_DRAFT);
    };
    const closeOptions = () => setOptionsTarget(null);
    const resetOptions = () => setOptionsDraft(EMPTY_DRAFT);
    const saveOptions = () => {
        if (!optionsTarget) {
            return;
        }

        const id = optionsTarget.id;
        setLoadDrafts((current) => {
            const next = { ...current };
            if (hasDraftOverrides(optionsDraft)) {
                next[id] = optionsDraft;
            } else {
                delete next[id];
            }

            return next;
        });
        setEstimates((current) => withoutKey(current, id));
        setEstimateErrors((current) => withoutKey(current, id));
        setFitConflict(null);
        setOptionsTarget(null);
    };
    const loadPayload = (model: LmStudioModel, override: boolean): LoadRequest => {
        const draft = draftFor(model);

        return {
            model: model.id,
            override,
            options: {
                // The Panel caps the context length at the model maximum; the
                // input's max is a hint.
                contextLength: optionalInt(draft.contextLength),
                flashAttention: draft.flashAttention === 'default'
                    ? null
                    : draft.flashAttention === 'on',
                evalBatchSize: optionalInt(draft.evalBatchSize),
                numExperts: optionalInt(draft.numExperts),
                offloadKvCacheToGpu: draft.offloadKvCache === 'default'
                    ? null
                    : draft.offloadKvCache === 'gpu',
            },
        };
    };
    const refreshInventory = () => queryClient.invalidateQueries({
        queryKey: ['nulaunchpad', 'lmstudio-models', serviceId],
    });
    const finish = (
        operation: LmStudioOperation,
        action: 'load' | 'unload' | 'swap',
        model: string
    ) => {
        setTracked(null);

        if (operation.state === 'succeeded' || operation.state === 'noop') {
            toast.success(
                action === 'swap'
                    ? `Swapped to ${model}.`
                    : `${model} is ${action === 'load' ? 'loaded' : 'unloaded'}.`
            );
        } else {
            const timeoutMessage = action === 'swap'
                ? 'The swap did not finish before the agent timeout. Check the model list for its current state.'
                : action === 'load'
                    ? 'LM Studio did not answer before the load timeout. The model may still be loading.'
                    : 'LM Studio did not answer before the unload timeout. The model may still be loaded.';
            const failure = action === 'load' ? 'Load' : action === 'unload' ? 'Unload' : 'Swap';
            toast.error(
                operation.message
                || (operation.error_code === 'upstream_timeout'
                    ? timeoutMessage
                    : `${failure} failed.`)
            );
        }

        void refreshInventory();
    };
    const load = useMutation({
        mutationFn: ({ model, override, options }: LoadRequest) =>
            loadAdminLmStudioModel(serviceId, model, override, options),
        onMutate: () => {
            setConflict(null);
            setFitConflict(null);
        },
        onSuccess: (response, request) => {
            const model = request.model;

            if (response.operation) {
                if (isTerminalOperation(response.operation.state)) {
                    finish(response.operation, 'load', model);
                } else {
                    setTracked({ id: response.operation.id, action: 'load', model });
                }

                return;
            }

            if (response.result?.message) {
                toast.error(response.result.message);
            } else {
                toast.success(`${model} is loaded.`);
            }
            void refreshInventory();
        },
        onError: (error, request) => {
            const message = apiErrorMessage(error, httpErrorToHuman(error));

            if (errorCode(error) === 'insufficient_memory') {
                setFitConflict({ kind: 'load', request, message });
            } else {
                setConflict(message);
            }

            toast.error(message);
        },
    });
    const estimateMemory = useMutation({
        mutationFn: ({ model, contextLength }: { model: string; contextLength: number | null }) =>
            estimateAdminLmStudioModel(serviceId, model, contextLength),
        onMutate: (request) => {
            setFitConflict(null);
            setEstimateErrors((current) => withoutKey(current, request.model));
        },
        onSuccess: (response, request) => {
            const estimate = response.estimate;
            setEstimateErrors((current) => withoutKey(current, request.model));

            if (estimate) {
                setEstimates((current) => ({ ...current, [request.model]: estimate }));
            } else {
                setEstimates((current) => withoutKey(current, request.model));
                setEstimateErrors((current) => ({
                    ...current,
                    [request.model]: response.message,
                }));
            }
        },
        onError: (error, request) => {
            setEstimates((current) => withoutKey(current, request.model));
            setEstimateErrors((current) => ({
                ...current,
                [request.model]: apiErrorMessage(error, httpErrorToHuman(error)),
            }));
        },
    });
    const unload = useMutation({
        mutationFn: (instanceId: string) => unloadAdminLmStudioModel(serviceId, instanceId),
        onMutate: () => {
            setConflict(null);
            setFitConflict(null);
        },
        onSuccess: (response, instanceId) => {
            if (response.operation) {
                if (isTerminalOperation(response.operation.state)) {
                    finish(response.operation, 'unload', instanceId);
                } else {
                    setTracked({ id: response.operation.id, action: 'unload', model: instanceId });
                }

                return;
            }

            if (response.result?.message) {
                toast.error(response.result.message);
            } else {
                toast.success(`${instanceId} is unloaded.`);
            }
            void refreshInventory();
        },
        onError: (error) => {
            const message = apiErrorMessage(error, httpErrorToHuman(error));
            setConflict(message);
            toast.error(message);
        },
    });
    const swap = useMutation({
        mutationFn: ({ model, instanceId, options }: SwapRequest) =>
            swapAdminLmStudioModel(serviceId, model, instanceId, options),
        onMutate: () => {
            setConflict(null);
            setFitConflict(null);
        },
        onSuccess: (response, request) => {
            if (response.operation) {
                if (isTerminalOperation(response.operation.state)) {
                    finish(response.operation, 'swap', request.model);
                } else {
                    setTracked({ id: response.operation.id, action: 'swap', model: request.model });
                }

                return;
            }

            if (response.result?.message) {
                toast.error(response.result.message);
            } else {
                toast.success(`Swapped to ${request.model}.`);
            }
            void refreshInventory();
        },
        onError: (error) => {
            const message = apiErrorMessage(error, httpErrorToHuman(error));
            setConflict(message);
            toast.error(message);
        },
    });
    const route = useMutation({
        mutationFn: ({ alias, model }: { alias: string; model: string }) =>
            upsertAdminLiteLlmModelAlias(serviceId, alias, model),
        onSuccess: async (result) => {
            setRouteTarget(null);
            setRouteError(null);

            if (result.action === 'created') {
                toast.success(`Created ${result.alias} for ${result.upstream}.`);
            } else if (result.action === 'updated') {
                toast.success(`Updated ${result.alias} to route to ${result.upstream}.`);
            } else {
                toast.success(`${result.alias} already routes to ${result.upstream}.`);
            }

            await Promise.all([
                queryClient.invalidateQueries({
                    queryKey: ['nulaunchpad', 'litellm-model-map', serviceId],
                }),
                queryClient.invalidateQueries({
                    queryKey: ['nulaunchpad', 'lmstudio-models', serviceId],
                }),
            ]);
        },
        onError: (error) => {
            setRouteError(apiErrorMessage(error, httpErrorToHuman(error)));
        },
    });
    const smoke = useMutation({
        mutationFn: ({ model, alias }: { model: string; alias: string | null }) =>
            smokeAdminLmStudioModel(serviceId, model, alias),
        onMutate: ({ model }) => {
            setSmokeResults((current) => withoutKey(current, model));
            setSmokeErrors((current) => withoutKey(current, model));
        },
        onSuccess: (result, { model }) => {
            setSmokeResults((current) => ({ ...current, [model]: result }));
        },
        onError: (error, { model }) => {
            setSmokeErrors((current) => ({
                ...current,
                [model]: apiErrorMessage(error, httpErrorToHuman(error)),
            }));
        },
    });
    const polling = useQuery({
        queryKey: ['nulaunchpad', 'lmstudio-operation', serviceId, tracked?.id],
        queryFn: () => getAdminLmStudioOperation(serviceId, tracked!.id),
        enabled: tracked !== null,
        refetchInterval: tracked ? pollIntervalMs : false,
        staleTime: 0,
        retry: false,
    });

    useEffect(() => {
        if (!tracked || !polling.data || !isTerminalOperation(polling.data.state)) {
            return;
        }

        finish(polling.data, tracked.action, tracked.model);
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [polling.data]);

    useEffect(() => {
        if (!tracked || !polling.isError) {
            return;
        }

        setTracked(null);
        toast.error(httpErrorToHuman(polling.error));
        void refreshInventory();
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [polling.isError, polling.error]);

    const busy = checkingModel !== null
        || load.isPending
        || unload.isPending
        || swap.isPending
        || estimateMemory.isPending
        || tracked !== null;
    const pendingMessage = (() => {
        if (checkingModel) {
            return `Checking ${checkingModel} against usable memory…`;
        }
        if (load.isPending && load.variables) {
            return `Loading ${load.variables.model}…`;
        }
        if (unload.isPending && unload.variables) {
            return `Unloading ${unload.variables}…`;
        }
        if (swap.isPending && swap.variables) {
            return `Swapping ${swap.variables.model} in…`;
        }
        if (tracked) {
            return tracked.action === 'swap'
                ? `Swapping ${tracked.model} in…`
                : `${tracked.action === 'load' ? 'Loading' : 'Unloading'} ${tracked.model}…`;
        }

        return null;
    })();
    const inventoryModels = inventoryQuery.data?.models ?? [];
    const agentLoadTimeoutMs = inventoryQuery.data?.load_timeout_ms ?? null;
    const modelMapEntries = modelMapQuery.data?.models ?? [];
    const routeAliasValue = routeAlias.trim();
    const routeAliasValid = routeAliasValue.length <= 120
        && /^[A-Za-z0-9][A-Za-z0-9._:/-]*$/.test(routeAliasValue);
    const routeAliasExists = routeAliasValue !== ''
        && modelMapEntries.some((entry) => entry.alias === routeAliasValue);
    const openRoute = (model: LmStudioModel) => {
        setRouteTarget(model);
        setRouteAlias(modelAliasFromModelId(model.id));
        setRouteError(null);
    };
    const closeRoute = () => {
        if (route.isPending) {
            return;
        }

        setRouteTarget(null);
        setRouteError(null);
    };
    const confirmRoute = () => {
        if (!routeTarget || !routeAliasValid) {
            return;
        }

        route.mutate({ alias: routeAliasValue, model: routeTarget.id });
    };
    const inventoryNote = inventoryQuery.isPending
        ? 'Reading LM Studio models…'
        : inventoryQuery.isError || !inventoryQuery.data
            ? `The LM Studio model list could not be read.${
                inventoryQuery.isError
                    ? ` ${apiErrorMessage(inventoryQuery.error, httpErrorToHuman(inventoryQuery.error))}`
                    : ''
            }`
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
    const loadedModels = inventoryModels.filter((model) => model.state.toLowerCase() === 'loaded');
    const swapSource = loadedModels.length === 1 ? loadedModels[0] : null;
    const maximumUsableBytes = memory?.total_bytes != null
        ? Math.max(0, memory.total_bytes - reserveBytes)
        : null;
    const swapCeilingBytes = usableBytes === null
        ? null
        : Math.min(
            maximumUsableBytes ?? Number.MAX_SAFE_INTEGER,
            usableBytes + (swapSource?.size_bytes ?? 0)
        );
    const ensureEstimate = async (
        model: LmStudioModel,
        contextLength: number | null
    ): Promise<LmStudioEstimate | null> => {
        const cached = estimates[model.id] ?? null;
        if (cached) {
            return cached;
        }

        setCheckingModel(model.id);
        try {
            const response = await estimateMemory.mutateAsync({ model: model.id, contextLength });

            return response.estimate;
        } catch {
            return null;
        } finally {
            setCheckingModel(null);
        }
    };
    const startLoad = async (model: LmStudioModel, fileSizeOverride: boolean) => {
        const request = loadPayload(model, fileSizeOverride);
        if (agentLoadTimeoutMs === null) {
            load.mutate(request);
            return;
        }

        setFitConflict(null);
        setConflict(null);

        const estimate = await ensureEstimate(model, request.options.contextLength ?? null);

        if (estimate && usableBytes !== null && estimate.total_memory_bytes > usableBytes) {
            setFitConflict({
                kind: 'load',
                request,
                message: estimateConflictMessage(estimate, usableBytes, reserveBytes),
            });
            return;
        }

        const estimateFits = estimate !== null
            && usableBytes !== null
            && estimate.total_memory_bytes <= usableBytes;
        // The LM Studio estimate supersedes the older file-size check. Passing
        // the override keeps that heuristic from rejecting a load it approved.
        load.mutate({ ...request, override: estimateFits });
    };
    const startSwap = async (model: LmStudioModel, source: LmStudioModel) => {
        const options = loadPayload(model, false).options;
        const request: SwapRequest = { model: model.id, instanceId: source.id, options };
        setFitConflict(null);
        setConflict(null);

        const estimate = await ensureEstimate(model, options.contextLength ?? null);
        if (!estimate) {
            setFitConflict({
                kind: 'swap',
                request,
                message: `LM Studio could not estimate ${model.id} for this context. Swap anyway to unload ${source.id} first and try loading the target.`,
            });
            return;
        }

        if (swapCeilingBytes !== null && estimate.total_memory_bytes > swapCeilingBytes) {
            setFitConflict({
                kind: 'swap',
                request,
                message: swapCeilingConflictMessage(estimate, swapCeilingBytes, reserveBytes),
            });
            return;
        }

        swap.mutate(request);
    };
    const resolveFitConflict = () => {
        if (!fitConflict) {
            return;
        }

        const conflict = fitConflict;
        setFitConflict(null);
        if (conflict.kind === 'swap') {
            swap.mutate(conflict.request);
        } else {
            load.mutate({ ...conflict.request, override: true });
        }
    };

    return (
        <>
            <ServiceSection title="LM Studio models">
                <p className="nlp:text-sm nlp:text-muted-foreground">
                    Downloaded models and whether LM Studio has them in memory. Loading a model
                    needs LM Studio 0.4.0 or newer.
                </p>
                {agentLoadTimeoutMs !== null ? (
                    <p className="nlp:mt-2 nlp:text-xs nlp:text-muted-foreground">
                        Effective agent load timeout: {formatTimeout(agentLoadTimeoutMs)} (set by the
                        host agent&apos;s <code>models.load_timeout_ms</code>).
                    </p>
                ) : null}
                <div className="nlp:mt-3 nlp:flex nlp:flex-wrap nlp:items-baseline nlp:gap-x-3 nlp:gap-y-1 nlp:rounded-lg nlp:border nlp:border-border nlp:bg-sunken/40 nlp:p-3">
                    <span className="nlp:text-xs nlp:font-medium nlp:uppercase nlp:tracking-wide nlp:text-muted-foreground">
                        Available memory
                    </span>
                    {memory ? (
                        <>
                            <span className="nlp:text-lg nlp:font-semibold">{formatBytes(memory.available_bytes)}</span>
                            <span className="nlp:text-xs nlp:text-muted-foreground">
                                of {formatBytes(memory.total_bytes)} · pressure {pressureLabel(memory.pressure)}
                            </span>
                            <span className="nlp:ml-auto nlp:text-xs nlp:text-muted-foreground">
                                {usableBytes === null
                                    ? 'Usable memory is unavailable, so fit checks are disabled.'
                                    : `${reserveBytes > 0 ? `${formatBytes(reserveBytes)} reserved` : 'No reserve'} · ${formatBytes(usableBytes)} usable for a load. Loads are checked against this reading; swaps can use the host maximum after the reserve.`}
                            </span>
                        </>
                    ) : metricsQuery.isPending ? (
                        <span className="nlp:text-xs nlp:text-muted-foreground">Reading host memory…</span>
                    ) : (
                        <span className="nlp:text-xs nlp:text-muted-foreground">
                            Could not be read, so fit checks are disabled.{' '}
                            {apiErrorMessage(metricsQuery.error, httpErrorToHuman(metricsQuery.error))}
                        </span>
                    )}
                </div>
                <p className="nlp:mt-2 nlp:text-xs nlp:text-muted-foreground">
                    The badge compares the model file size with usable memory and ignores the KV cache.
                    With the host agent, clicking Load runs LM Studio&apos;s own estimate for the context
                    from Load settings, or LM Studio&apos;s default when it is blank; an estimate above
                    usable memory asks for Load anyway. Swap estimates the target, unloads the
                    current model first, then loads it as one tracked operation.
                </p>
                {fitConflict ? (
                    <div
                        role="status"
                        className="nlp:mt-3 nlp:flex nlp:flex-wrap nlp:items-center nlp:gap-2 nlp:rounded-lg nlp:border nlp:border-border nlp:bg-sunken/40 nlp:p-3"
                    >
                        <Badge tone="warning" variant="soft">Memory check</Badge>
                        <span className="nlp:min-w-0 nlp:flex-1 nlp:text-sm nlp:text-muted-foreground">
                            {fitConflict.message}
                        </span>
                        <Button
                            isSecondary
                            size="xsmall"
                            type="button"
                            disabled={busy}
                            onClick={resolveFitConflict}
                        >
                            {fitConflict.kind === 'swap' ? 'Swap anyway' : 'Load anyway'}
                        </Button>
                    </div>
                ) : null}
                {conflict ? (
                    <div
                        role="status"
                        className="nlp:mt-3 nlp:flex nlp:flex-wrap nlp:items-center nlp:gap-2 nlp:rounded-lg nlp:border nlp:border-border nlp:bg-sunken/40 nlp:p-3"
                    >
                        <Badge tone="warning" variant="soft">Control in progress</Badge>
                        <span className="nlp:min-w-0 nlp:flex-1 nlp:text-sm nlp:text-muted-foreground">
                            {conflict}
                        </span>
                        <Button
                            isSecondary
                            size="xsmall"
                            type="button"
                            onClick={() => {
                                setConflict(null);
                                void refreshInventory();
                            }}
                        >
                            Refresh
                        </Button>
                    </div>
                ) : null}
                {pendingMessage ? (
                    <p role="status" aria-live="polite" className="nlp:mt-3 nlp:text-sm nlp:text-muted-foreground">
                        {pendingMessage} This can take a minute or more, and the list refreshes when it finishes.
                    </p>
                ) : null}
                {inventoryNote ? (
                    <p role="status" className="nlp:mt-3 nlp:text-sm nlp:text-muted-foreground">
                        {inventoryNote}
                    </p>
                ) : (
                    <div className="nlp:mt-3 nlp:overflow-hidden nlp:rounded-lg nlp:border nlp:border-border">
                        <table className="nlp:w-full nlp:table-fixed nlp:text-left nlp:text-xs">
                            <thead className="nlp:bg-sunken/40 nlp:text-muted-foreground">
                                <tr>
                                    <th scope="col" className="nlp:w-[34%] nlp:px-3 nlp:py-2 nlp:font-medium">Model</th>
                                    <th scope="col" className="nlp:w-[12%] nlp:px-3 nlp:py-2 nlp:font-medium">State</th>
                                    <th scope="col" className="nlp:px-3 nlp:py-2 nlp:font-medium">Details</th>
                                    <th scope="col" className="nlp:w-[28%] nlp:px-3 nlp:py-2 nlp:text-right nlp:font-medium">
                                        Actions
                                    </th>
                                </tr>
                            </thead>
                            <tbody className="nlp:divide-y nlp:divide-border">
                                {inventoryModels.map((model) => {
                                    const loaded = model.state.toLowerCase() === 'loaded';
                                    const isRowLoading = (load.isPending && load.variables?.model === model.id)
                                        || (tracked?.action === 'load' && tracked.model === model.id);
                                    const isRowUnloading = (unload.isPending && unload.variables === model.id)
                                        || (tracked?.action === 'unload' && tracked.model === model.id);
                                    const isRowSwapping = (swap.isPending && swap.variables?.model === model.id)
                                        || (tracked?.action === 'swap' && tracked.model === model.id);
                                    const sizeBytes = typeof model.size_bytes === 'number' && model.size_bytes > 0
                                        ? model.size_bytes
                                        : null;
                                    const context = contextLabel(model);
                                    const draft = draftFor(model);
                                    const customOptions = hasDraftOverrides(draft);
                                    const estimateData = estimates[model.id];
                                    const estimateError = estimateErrors[model.id];
                                    const isRowEstimating = estimateMemory.isPending
                                        && estimateMemory.variables?.model === model.id;
                                    const fits = sizeBytes === null || usableBytes === null
                                        ? null
                                        : sizeBytes <= usableBytes;
                                    const overrideFit = fits === false;
                                    const directOverride = agentLoadTimeoutMs === null && overrideFit;
                                    const isRowChecking = checkingModel === model.id;
                                    const smokeAlias = routingCoverage?.routed
                                        .find((entry) => entry.model.id === model.id)
                                        ?.aliases[0] ?? null;
                                    const smokeResult = smokeResults[model.id] ?? null;
                                    const smokeError = smokeErrors[model.id] ?? null;
                                    const isRowSmoking = smoke.isPending
                                        && smoke.variables?.model === model.id;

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
                                                {sizeBytes !== null ? ` · ${formatBytes(sizeBytes)}` : ''}
                                                {context ? ` · ${context}` : ''}
                                                {!loaded && customOptions ? (
                                                    <div className="nlp:mt-1">
                                                        <Badge tone="neutral" variant="soft">
                                                            Custom load settings
                                                        </Badge>
                                                    </div>
                                                ) : null}
                                                {!loaded && sizeBytes !== null ? (
                                                    <div className="nlp:mt-1">
                                                        <Badge
                                                            tone={fits === false ? 'warning' : fits === true ? 'success' : 'neutral'}
                                                            variant="soft"
                                                        >
                                                            {fits === false
                                                                ? `Won't fit in ${formatBytes(usableBytes)} usable`
                                                                : fits === true
                                                                    ? `Fits in ${formatBytes(usableBytes)} usable`
                                                                    : 'Fit estimate unavailable'}
                                                        </Badge>
                                                        <div className="nlp:mt-1 nlp:text-xs">
                                                            {`${formatBytes(sizeBytes)} model`}
                                                            {reserveBytes > 0 ? ` · ${formatBytes(reserveBytes)} reserve` : ''}
                                                            {availableBytes !== null ? ` · ${formatBytes(availableBytes)} available` : ''}
                                                        </div>
                                                    </div>
                                                ) : null}
                                                {estimateData ? (
                                                    <div className="nlp:mt-2" role="status">
                                                        <div className="nlp:flex nlp:flex-wrap nlp:items-center nlp:gap-2">
                                                            <Badge
                                                                tone={usableBytes === null
                                                                    ? 'neutral'
                                                                    : estimateData.total_memory_bytes <= usableBytes
                                                                        ? 'success'
                                                                        : 'warning'}
                                                                variant="soft"
                                                            >
                                                                LM Studio estimate
                                                            </Badge>
                                                            <span>{formatBytes(estimateData.total_memory_bytes)} total</span>
                                                        </div>
                                                        <div className="nlp:mt-1 nlp:text-xs">
                                                            {estimateFitLabel(estimateData, usableBytes)}
                                                            {estimateData.confidence
                                                                ? ` · ${estimateData.confidence} confidence`
                                                                : null}
                                                        </div>
                                                        {swapSource !== null && swapCeilingBytes !== null ? (
                                                            <div className="nlp:mt-1 nlp:text-xs">
                                                                {`Swap can unload ${swapSource.id} first; up to ${formatBytes(swapCeilingBytes)} is usable after the reserve.`}
                                                            </div>
                                                        ) : null}
                                                        {estimateData.context_length ? (
                                                            <div className="nlp:mt-1 nlp:text-xs">
                                                                at {formatTokens(estimateData.context_length)} context
                                                            </div>
                                                        ) : null}
                                                        {estimateData.gpu_memory_bytes ? (
                                                            <div className="nlp:mt-1 nlp:text-xs">
                                                                GPU {formatBytes(estimateData.gpu_memory_bytes)}
                                                            </div>
                                                        ) : null}
                                                        {estimateData.message ? (
                                                            <div className="nlp:mt-1 nlp:text-xs">
                                                                LM Studio: {estimateData.message}
                                                            </div>
                                                        ) : null}
                                                    </div>
                                                ) : null}
                                                {estimateError ? (
                                                    <p role="status" className="nlp:mt-2 nlp:text-xs nlp:text-muted-foreground">
                                                        {estimateError}
                                                    </p>
                                                ) : null}
                                                {isRowSmoking ? (
                                                    <p role="status" aria-live="polite" className="nlp:mt-2 nlp:text-xs nlp:text-muted-foreground">
                                                        Testing {model.id} through {smokeAlias
                                                            ? `LiteLLM alias ${smokeAlias}`
                                                            : 'LM Studio directly'}…
                                                    </p>
                                                ) : null}
                                                {smokeError ? (
                                                    <p role="alert" className="nlp:mt-2 nlp:text-xs nlp:text-destructive">
                                                        Smoke test failed: {smokeError}
                                                    </p>
                                                ) : null}
                                                {smokeResult ? <SmokeResult result={smokeResult} /> : null}
                                            </td>
                                            <td className="nlp:px-3 nlp:py-2 nlp:text-right nlp:align-top">
                                                {loaded ? (
                                                    <div className="nlp:flex nlp:flex-wrap nlp:items-center nlp:justify-end nlp:gap-2">
                                                        <Button
                                                            isSecondary
                                                            size="xsmall"
                                                            type="button"
                                                            aria-label={`Smoke test ${model.id}`}
                                                            aria-busy={isRowSmoking || undefined}
                                                            disabled={smoke.isPending || isRowUnloading}
                                                            onClick={() => smoke.mutate({
                                                                model: model.id,
                                                                alias: smokeAlias,
                                                            })}
                                                        >
                                                            {isRowSmoking ? 'Testing…' : 'Smoke test'}
                                                        </Button>
                                                        <Button
                                                            isSecondary
                                                            size="xsmall"
                                                            type="button"
                                                            aria-label={`Unload ${model.id}`}
                                                            aria-busy={isRowUnloading || undefined}
                                                            disabled={busy}
                                                            onClick={() => unload.mutate(model.id)}
                                                        >
                                                            {isRowUnloading ? 'Unloading…' : 'Unload'}
                                                        </Button>
                                                    </div>
                                                ) : (
                                                    <div className="nlp:flex nlp:flex-col nlp:items-end nlp:gap-2">
                                                        <div className="nlp:flex nlp:flex-wrap nlp:items-center nlp:justify-end nlp:gap-2">
                                                            <Button
                                                                isSecondary
                                                                size="xsmall"
                                                                type="button"
                                                                aria-label={`Load settings for ${model.id}`}
                                                                title="Load settings"
                                                                aria-haspopup="dialog"
                                                                disabled={busy}
                                                                onClick={() => openOptions(model)}
                                                            >
                                                                <SlidersHorizontal className="nlp:size-3.5" aria-hidden />
                                                            </Button>
                                                            {agentLoadTimeoutMs !== null ? (
                                                                <Button
                                                                    isSecondary
                                                                    size="xsmall"
                                                                    type="button"
                                                                    aria-label={`Estimate memory for ${model.id}`}
                                                                    aria-busy={isRowEstimating || undefined}
                                                                    disabled={busy}
                                                                    onClick={() => estimateMemory.mutate({
                                                                        model: model.id,
                                                                        contextLength: optionalInt(draft.contextLength),
                                                                    })}
                                                                >
                                                                    {isRowEstimating ? 'Estimating…' : 'Estimate'}
                                                                </Button>
                                                            ) : null}
                                                            {agentLoadTimeoutMs !== null && swapSource !== null ? (
                                                                <Button
                                                                    isSecondary
                                                                    size="xsmall"
                                                                    type="button"
                                                                    aria-label={`Swap in ${model.id} for ${swapSource.id}`}
                                                                    aria-busy={isRowSwapping || undefined}
                                                                    disabled={busy}
                                                                    onClick={() => { void startSwap(model, swapSource); }}
                                                                >
                                                                    {isRowSwapping ? 'Swapping…' : 'Swap'}
                                                                </Button>
                                                            ) : null}
                                                            <Button
                                                                size="xsmall"
                                                                type="button"
                                                                isSecondary={directOverride}
                                                                aria-label={directOverride ? `Load ${model.id} anyway` : `Load ${model.id}`}
                                                                aria-busy={isRowLoading || isRowChecking || undefined}
                                                                disabled={busy}
                                                                onClick={() => { void startLoad(model, directOverride); }}
                                                            >
                                                                {isRowChecking
                                                                    ? 'Checking…'
                                                                    : isRowLoading
                                                                        ? 'Loading…'
                                                                        : directOverride
                                                                            ? 'Load anyway'
                                                                            : 'Load'}
                                                            </Button>
                                                        </div>
                                                    </div>
                                                )}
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
                <RoutingCoverageSection
                    coverage={routingCoverage}
                    onRoute={openRoute}
                    routePending={route.isPending}
                />
            ) : routingNote ? (
                <p role="status" className="nlp:text-sm nlp:text-muted-foreground">
                    {routingNote}
                </p>
            ) : null}
            <Dialog
                open={optionsTarget !== null}
                onClose={closeOptions}
                title="Load settings"
                description={optionsTarget
                    ? `Optional overrides for ${optionsTarget.id}. Blank fields and Default choices use LM Studio's own values.`
                    : undefined}
            >
                <div className="nlp:grid nlp:gap-4">
                    <p className="nlp:text-xs nlp:text-muted-foreground">
                        NuLaunchpad sends only the values you change. Leave everything on its default
                        to let LM Studio choose the context, memory, and batching settings. Saved
                        settings apply to this model&apos;s next Load or Swap.
                    </p>
                    <div className="nlp:grid nlp:gap-1.5">
                        <div className="nlp:relative nlp:flex nlp:items-center nlp:gap-1.5">
                            <label htmlFor="nlp-load-context" className="nlp:text-sm nlp:font-medium">
                                Context length
                            </label>
                            <InfoHint label="About context length">
                                Tokens of conversation the model can hold. Leave blank for LM Studio&apos;s
                                default; a larger context uses more memory.
                            </InfoHint>
                        </div>
                        <Input
                            id="nlp-load-context"
                            type="number"
                            min={1}
                            max={optionsTarget?.max_context_length ?? undefined}
                            step={1}
                            value={optionsDraft.contextLength}
                            placeholder="LM Studio default"
                            onChange={(event) => setOptionsDraft((current) => ({
                                ...current,
                                contextLength: event.target.value,
                            }))}
                        />
                        {optionsTarget?.max_context_length ? (
                            <p className="nlp:text-xs nlp:text-muted-foreground">
                                Model maximum: {formatTokens(optionsTarget.max_context_length)} tokens.
                            </p>
                        ) : null}
                    </div>
                    <div className="nlp:grid nlp:gap-4 nlp:sm:grid-cols-2">
                        <div className="nlp:grid nlp:gap-1.5">
                            <div className="nlp:relative nlp:flex nlp:items-center nlp:gap-1.5">
                                <label htmlFor="nlp-load-flash" className="nlp:text-sm nlp:font-medium">
                                    Flash attention
                                </label>
                                <InfoHint label="About flash attention">
                                    Default lets LM Studio decide. On can reduce memory use and speed up
                                    supported models; Off is useful if you see rendering artifacts.
                                </InfoHint>
                            </div>
                            <select
                                id="nlp-load-flash"
                                value={optionsDraft.flashAttention}
                                className="nlp:h-9 nlp:rounded-md nlp:border nlp:border-border nlp:bg-background nlp:px-2 nlp:text-sm"
                                onChange={(event) => setOptionsDraft((current) => ({
                                    ...current,
                                    flashAttention: event.target.value as LoadDraft['flashAttention'],
                                }))}
                            >
                                <option value="default">LM Studio default</option>
                                <option value="on">On</option>
                                <option value="off">Off</option>
                            </select>
                        </div>
                        <div className="nlp:grid nlp:gap-1.5">
                            <div className="nlp:relative nlp:flex nlp:items-center nlp:gap-1.5">
                                <label htmlFor="nlp-load-kv" className="nlp:text-sm nlp:font-medium">
                                    KV cache
                                </label>
                                <InfoHint label="About KV cache placement" align="end">
                                    Default lets LM Studio decide. GPU keeps the cache in VRAM for speed;
                                    RAM frees VRAM but can be slower.
                                </InfoHint>
                            </div>
                            <select
                                id="nlp-load-kv"
                                value={optionsDraft.offloadKvCache}
                                className="nlp:h-9 nlp:rounded-md nlp:border nlp:border-border nlp:bg-background nlp:px-2 nlp:text-sm"
                                onChange={(event) => setOptionsDraft((current) => ({
                                    ...current,
                                    offloadKvCache: event.target.value as LoadDraft['offloadKvCache'],
                                }))}
                            >
                                <option value="default">LM Studio default</option>
                                <option value="gpu">GPU</option>
                                <option value="cpu">RAM</option>
                            </select>
                        </div>
                    </div>
                    <div className="nlp:grid nlp:gap-4 nlp:sm:grid-cols-2">
                        <div className="nlp:grid nlp:gap-1.5">
                            <div className="nlp:relative nlp:flex nlp:items-center nlp:gap-1.5">
                                <label htmlFor="nlp-load-eval-batch" className="nlp:text-sm nlp:font-medium">
                                    Eval batch size
                                </label>
                                <InfoHint label="About eval batch size">
                                    Prompt tokens processed per batch. Leave blank for LM Studio&apos;s
                                    default; lower it if a large prompt runs out of memory.
                                </InfoHint>
                            </div>
                            <Input
                                id="nlp-load-eval-batch"
                                type="number"
                                min={1}
                                step={1}
                                value={optionsDraft.evalBatchSize}
                                placeholder="LM Studio default"
                                onChange={(event) => setOptionsDraft((current) => ({
                                    ...current,
                                    evalBatchSize: event.target.value,
                                }))}
                            />
                        </div>
                        <div className="nlp:grid nlp:gap-1.5">
                            <div className="nlp:relative nlp:flex nlp:items-center nlp:gap-1.5">
                                <label htmlFor="nlp-load-experts" className="nlp:text-sm nlp:font-medium">
                                    Expert count
                                </label>
                                <InfoHint label="About expert count" align="end">
                                    Only for Mixture-of-Experts models. Leave blank for LM Studio&apos;s
                                    default; fewer experts use less memory.
                                </InfoHint>
                            </div>
                            <Input
                                id="nlp-load-experts"
                                type="number"
                                min={1}
                                step={1}
                                value={optionsDraft.numExperts}
                                placeholder="LM Studio default"
                                onChange={(event) => setOptionsDraft((current) => ({
                                    ...current,
                                    numExperts: event.target.value,
                                }))}
                            />
                        </div>
                    </div>
                </div>
                <Dialog.Footer>
                    <div className="nlp:flex nlp:w-full nlp:flex-wrap nlp:justify-end nlp:gap-2">
                        <Button
                            isSecondary
                            type="button"
                            className="nlp:whitespace-nowrap"
                            disabled={!hasDraftOverrides(optionsDraft)}
                            onClick={resetOptions}
                        >
                            Reset to defaults
                        </Button>
                        <Button isSecondary type="button" className="nlp:whitespace-nowrap" onClick={closeOptions}>
                            Cancel
                        </Button>
                        <Button type="button" className="nlp:whitespace-nowrap" onClick={saveOptions}>
                            Save settings
                        </Button>
                    </div>
                </Dialog.Footer>
            </Dialog>
            <Dialog
                open={routeTarget !== null}
                onClose={closeRoute}
                title={routeAliasExists ? 'Fix LiteLLM alias' : 'Create LiteLLM alias'}
                description={routeTarget
                    ? `Point a LiteLLM model alias at ${routeTarget.id}.`
                    : undefined}
            >
                <div className="nlp:grid nlp:gap-4">
                    {routeError && (
                        <Alert type="danger" title="Alias update failed">
                            {routeError}
                        </Alert>
                    )}
                    {routeTarget && (
                        <>
                            <div className="nlp:grid nlp:gap-1.5">
                                <label htmlFor="nlp-model-alias" className="nlp:text-sm nlp:font-medium">
                                    Model alias
                                </label>
                                <Input
                                    id="nlp-model-alias"
                                    value={routeAlias}
                                    maxLength={120}
                                    disabled={route.isPending}
                                    onChange={(event) => {
                                        setRouteAlias(event.target.value);
                                        setRouteError(null);
                                    }}
                                />
                                <p className="nlp:text-xs nlp:text-muted-foreground">
                                    Prefilled from the downloaded model ID. This is the name clients
                                    send to LiteLLM; edit it if you want a shorter alias.
                                </p>
                            </div>
                            <div className="nlp:rounded-lg nlp:border nlp:border-border nlp:bg-sunken/40 nlp:p-3 nlp:text-sm">
                                <div className="nlp:text-xs nlp:font-medium nlp:uppercase nlp:tracking-wide nlp:text-muted-foreground">
                                    Upstream
                                </div>
                                <code className="nlp:mt-1 nlp:block nlp:break-all nlp:text-xs">
                                    {`openai/${routeTarget.id}`}
                                </code>
                                <p className="nlp:mt-2 nlp:text-xs nlp:text-muted-foreground">
                                    {routeAliasExists
                                        ? `LiteLLM already has ${routeAliasValue}. Its single deployment will be pointed at this model.`
                                        : 'NuLaunchpad will add a new LiteLLM model route using the API base already used by the local routes.'}
                                </p>
                            </div>
                            {!routeAliasValid && (
                                <p role="alert" className="nlp:text-sm nlp:text-destructive">
                                    Start with a letter or number and use only letters, numbers, dots,
                                    colons, slashes, hyphens, or underscores.
                                </p>
                            )}
                        </>
                    )}
                </div>
                <Dialog.Footer>
                    <Button
                        isSecondary
                        type="button"
                        disabled={route.isPending}
                        onClick={closeRoute}
                    >
                        Cancel
                    </Button>
                    <Button
                        type="button"
                        isLoading={route.isPending}
                        disabled={route.isPending || !routeAliasValid}
                        onClick={confirmRoute}
                    >
                        {routeAliasExists ? 'Fix alias' : 'Create alias'}
                    </Button>
                </Dialog.Footer>
            </Dialog>
        </>
    );
}

function errorCode(error: unknown): string | null {
    if (typeof error !== 'object' || error === null) {
        return null;
    }

    const candidate = error as {
        response?: { data?: { error?: { code?: unknown } } };
    };
    const code = candidate.response?.data?.error?.code;

    return typeof code === 'string' ? code : null;
}

function estimateConflictMessage(
    estimate: LmStudioEstimate,
    usableBytes: number,
    reserveBytes: number
): string {
    const context = estimate.context_length
        ? ` at ${formatTokens(estimate.context_length)} context`
        : '';
    const reserve = reserveBytes > 0
        ? ` after the ${formatBytes(reserveBytes)} memory reserve`
        : '';

    return `LM Studio estimates ${formatBytes(estimate.total_memory_bytes)}${context}, but only ${formatBytes(usableBytes)} is usable${reserve}. Load it anyway to override the fit check, or unload a model or free memory.`;
}

function swapCeilingConflictMessage(
    estimate: LmStudioEstimate,
    ceilingBytes: number,
    reserveBytes: number
): string {
    const context = estimate.context_length
        ? ` at ${formatTokens(estimate.context_length)} context`
        : '';
    const reserve = reserveBytes > 0
        ? ` after the ${formatBytes(reserveBytes)} memory reserve`
        : '';

    return `LM Studio estimates ${formatBytes(estimate.total_memory_bytes)}${context}, but unloading the current model would leave at most ${formatBytes(ceilingBytes)} usable${reserve}. Swap anyway to try, or reduce the context or free memory.`;
}

function estimateFitLabel(estimate: LmStudioEstimate, usableBytes: number | null): string {
    if (usableBytes === null) {
        return 'usable memory unavailable';
    }

    return estimate.total_memory_bytes <= usableBytes
        ? `fits in ${formatBytes(usableBytes)} usable`
        : `won't fit in ${formatBytes(usableBytes)} usable`;
}

function InfoHint({
    label,
    children,
    align = 'start',
}: {
    label: string;
    children: ReactNode;
    align?: 'start' | 'end';
}) {
    const tooltipId = useId();

    return (
        <span
            role="img"
            aria-label={label}
            aria-describedby={tooltipId}
            tabIndex={0}
            className="nlp:group nlp:inline-flex nlp:cursor-help nlp:align-middle"
        >
            <Info className="nlp:size-3.5 nlp:text-muted-foreground" aria-hidden />
            <span
                id={tooltipId}
                role="tooltip"
                className={`nlp:pointer-events-none nlp:absolute nlp:bottom-full nlp:z-30 nlp:mb-2 nlp:hidden nlp:w-64 nlp:rounded-lg nlp:border nlp:border-border nlp:bg-card nlp:p-2 nlp:text-xs nlp:font-normal nlp:normal-case nlp:leading-snug nlp:tracking-normal nlp:text-card-foreground nlp:shadow-lg nlp:group-hover:block nlp:group-focus:block ${
                    align === 'end'
                        ? 'nlp:left-0 nlp:sm:left-auto nlp:sm:right-0'
                        : 'nlp:left-0'
                }`}
            >
                {children}
            </span>
        </span>
    );
}

function SmokeResult({ result }: { result: LmStudioSmokeResult }) {
    const routeLabel = result.route === 'litellm'
        ? `LiteLLM alias ${result.alias ?? 'unknown'}`
        : 'LM Studio direct';

    return (
        <div
            role="status"
            className="nlp:mt-2 nlp:rounded-md nlp:border nlp:border-border nlp:bg-sunken/40 nlp:p-2"
        >
            <div className="nlp:flex nlp:flex-wrap nlp:items-center nlp:gap-x-2 nlp:gap-y-1">
                <Badge tone={result.ok ? 'success' : 'danger'} variant="soft">
                    {result.ok ? 'Smoke test passed' : 'Smoke test failed'}
                </Badge>
                <span className="nlp:text-xs">{routeLabel}</span>
                <span className="nlp:text-xs nlp:text-muted-foreground">
                    {result.latency_ms === null ? 'Latency unavailable' : `${result.latency_ms} ms`}
                </span>
                {result.http_status !== null ? (
                    <span className="nlp:text-xs nlp:text-muted-foreground">
                        HTTP {result.http_status}
                    </span>
                ) : null}
            </div>
            {result.response ? (
                <p className="nlp:mt-1 nlp:break-words nlp:text-xs">
                    <span className="nlp:font-medium">Reply:</span> {result.response}
                </p>
            ) : null}
            {result.error ? (
                <p className="nlp:mt-1 nlp:break-words nlp:text-xs nlp:text-destructive">
                    {result.error}
                </p>
            ) : null}
        </div>
    );
}

function contextLabel(model: LmStudioModel): string | null {
    const max = typeof model.max_context_length === 'number' && model.max_context_length > 0
        ? model.max_context_length
        : null;
    const loaded = typeof model.context_length === 'number' && model.context_length > 0
        ? model.context_length
        : null;

    if (loaded !== null && max !== null) {
        return `${formatTokens(loaded)} of ${formatTokens(max)} context`;
    }
    if (loaded !== null) {
        return `${formatTokens(loaded)} context`;
    }
    if (max !== null) {
        return `${formatTokens(max)} max context`;
    }

    return null;
}

function formatTokens(tokens: number): string {
    return tokens.toLocaleString('en-US');
}

function formatTimeout(ms: number): string {
    if (ms % 60_000 === 0) {
        const minutes = ms / 60_000;

        return `${minutes} ${minutes === 1 ? 'minute' : 'minutes'}`;
    }

    const seconds = Math.round(ms / 1000);

    return `${seconds} ${seconds === 1 ? 'second' : 'seconds'}`;
}

function RoutingCoverageSection({
    coverage,
    onRoute,
    routePending,
}: {
    coverage: LmStudioRoutingCoverage;
    onRoute: (model: LmStudioModel) => void;
    routePending: boolean;
}) {
    return (
        <ServiceSection title="Routing coverage">
            <p className="nlp:text-sm nlp:text-muted-foreground">
                Downloaded LM Studio models compared with LiteLLM&apos;s alias-to-upstream map.
                Provider prefixes such as <code>openai/</code> are ignored when matching.
                Use <strong>Route</strong> to create or repair a LiteLLM alias for an unrouted model.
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
                        <div
                            key={model.id}
                            className="nlp:flex nlp:min-w-0 nlp:max-w-full nlp:flex-wrap nlp:items-center nlp:justify-between nlp:gap-2"
                        >
                            <code className="nlp:min-w-0 nlp:break-all nlp:text-xs">{model.id}</code>
                            <Button
                                isSecondary
                                size="xsmall"
                                type="button"
                                aria-label={`Add LiteLLM route for ${model.id}`}
                                disabled={routePending}
                                onClick={() => onRoute(model)}
                            >
                                Route
                            </Button>
                        </div>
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
