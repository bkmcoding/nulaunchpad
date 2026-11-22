import { http } from '@pterodactyl/sdk';
import type { SdkServer } from '@pterodactyl/sdk';
import type {
    AccessKeysResponse,
    AdminCatalog,
    AdminService,
    AdminServicePayload,
    CreateAccessKeyPayload,
    CreateAccessKeyResponse,
    AgentActionType,
    AgentOperation,
    AgentDiscoveryResponse,
    AgentRuntimeResponse,
    HealthResponse,
    HostMetricsResponse,
    LaunchpadCatalog,
    LiteLlmCreateKeyPayload,
    LiteLlmCreateKeyResponse,
    LiteLlmDetailsResponse,
    LiteLlmKeysResponse,
    LiteLlmModelAliasResult,
    LiteLlmModelMap,
    LmStudioControlResponse,
    LmStudioEstimateResponse,
    LmStudioInventory,
    LmStudioOperation,
    LmStudioSmokeResult,
    ServerListResponse,
} from './types';

const base = '/api/client/extensions/nulaunchpad';

export async function getCatalog(): Promise<LaunchpadCatalog> {
    const { data } = await http.get<LaunchpadCatalog>(`${base}/services`);

    return data;
}

export async function refreshHealth(): Promise<HealthResponse> {
    const { data } = await http.post<HealthResponse>(`${base}/health/refresh`, {});

    return data;
}

export async function refreshAdminServiceHealth(id: number): Promise<HealthResponse> {
    const { data } = await http.post<HealthResponse>(
        `/api/admin/extensions/nulaunchpad/services/${id}/health`,
        {}
    );

    return data;
}

const SERVER_PAGE_SIZE = 100;

/**
 * Pterodactyl paginates the client server index. Read every page so a
 * Pterodactyl Launchpad entry is never hidden just because its server falls
 * beyond the first page.
 */
export async function getServers(includeAdminServers: boolean): Promise<SdkServer[]> {
    const params = (page: number) => ({
        page,
        per_page: SERVER_PAGE_SIZE,
        ...(includeAdminServers ? { type: 'admin-all' } : {}),
    });
    const first = await http.get<ServerListResponse>('/api/client', { params: params(1) });
    const firstPage = first.data;
    const pagination = firstPage.meta?.pagination;
    const totalPages = pagination?.total_pages;

    if (typeof totalPages !== 'number'
        || !Number.isSafeInteger(totalPages)
        || totalPages <= 1) {
        return firstPage.data;
    }

    const pages = [firstPage.data];
    for (let page = 2; page <= totalPages; page += 1) {
        const { data } = await http.get<ServerListResponse>('/api/client', {
            params: params(page),
        });
        pages.push(data.data);
    }

    // A server list can change between page requests; keep the first occurrence
    // of each UUID so the merged list cannot render a duplicate entry.
    const seen = new Set<string>();

    return pages.flat().filter((server) => {
        const uuid = server.attributes.uuid;
        if (seen.has(uuid)) {
            return false;
        }
        seen.add(uuid);
        return true;
    });
}

export async function sendPower(serverUuid: string, signal: 'start' | 'stop'): Promise<void> {
    await http.post(`/api/client/servers/${serverUuid}/power`, { signal });
}

export async function getAdminServices(): Promise<AdminCatalog> {
    const { data } = await http.get<AdminCatalog>('/api/admin/extensions/nulaunchpad/services');

    return data;
}

export async function createAdminService(payload: AdminServicePayload): Promise<AdminService> {
    const { data } = await http.post<{ service: AdminService }>(
        '/api/admin/extensions/nulaunchpad/services',
        payload
    );

    return data.service;
}

export async function updateAdminService(id: number, payload: AdminServicePayload): Promise<AdminService> {
    const { data } = await http.put<{ service: AdminService }>(
        `/api/admin/extensions/nulaunchpad/services/${id}`,
        payload
    );

    return data.service;
}

export async function deleteAdminService(id: number): Promise<void> {
    await http.delete(`/api/admin/extensions/nulaunchpad/services/${id}`);
}

export async function getAgentDiscovery(): Promise<AgentDiscoveryResponse> {
    const { data } = await http.post<AgentDiscoveryResponse>(
        '/api/admin/extensions/nulaunchpad/agent/discover',
        {}
    );

    return data;
}

export async function getAgentRuntime(): Promise<AgentRuntimeResponse> {
    const { data } = await http.get<AgentRuntimeResponse>(
        '/api/admin/extensions/nulaunchpad/agent/runtime'
    );

    return data;
}

export async function getAdminLiteLlmDetails(serviceId: number): Promise<LiteLlmDetailsResponse> {
    const { data } = await http.get<LiteLlmDetailsResponse>(
        `/api/admin/extensions/nulaunchpad/services/${serviceId}/litellm`
    );

    return data;
}

export async function getAdminLiteLlmModelMap(serviceId: number): Promise<LiteLlmModelMap> {
    const { data } = await http.get<LiteLlmModelMap>(
        `/api/admin/extensions/nulaunchpad/services/${serviceId}/model-map`
    );

    return data;
}

export async function upsertAdminLiteLlmModelAlias(
    serviceId: number,
    alias: string,
    model: string
): Promise<LiteLlmModelAliasResult> {
    const { data } = await http.post<LiteLlmModelAliasResult>(
        `/api/admin/extensions/nulaunchpad/services/${serviceId}/model-map`,
        { alias, model }
    );

    return data;
}

export async function getAdminLmStudioModels(serviceId: number): Promise<LmStudioInventory> {
    const { data } = await http.get<LmStudioInventory>(
        `/api/admin/extensions/nulaunchpad/services/${serviceId}/lmstudio-models`
    );

    return data;
}

export type LmStudioLoadOptions = {
    contextLength?: number | null;
    flashAttention?: boolean | null;
    evalBatchSize?: number | null;
    numExperts?: number | null;
    offloadKvCacheToGpu?: boolean | null;
};

function lmStudioLoadOptionBody(options: LmStudioLoadOptions): Record<string, number | boolean> {
    const {
        contextLength = null,
        flashAttention = null,
        evalBatchSize = null,
        numExperts = null,
        offloadKvCacheToGpu = null,
    } = options;

    return {
        ...(contextLength === null ? {} : { context_length: contextLength }),
        ...(flashAttention === null ? {} : { flash_attention: flashAttention }),
        ...(evalBatchSize === null ? {} : { eval_batch_size: evalBatchSize }),
        ...(numExperts === null ? {} : { num_experts: numExperts }),
        ...(offloadKvCacheToGpu === null ? {} : { offload_kv_cache_to_gpu: offloadKvCacheToGpu }),
    };
}

export async function loadAdminLmStudioModel(
    serviceId: number,
    model: string,
    override = false,
    options: LmStudioLoadOptions = {}
): Promise<LmStudioControlResponse> {
    const { data } = await http.post<LmStudioControlResponse>(
        `/api/admin/extensions/nulaunchpad/services/${serviceId}/lmstudio-models/load`,
        {
            model,
            override,
            ...lmStudioLoadOptionBody(options),
        }
    );

    return data;
}

export async function estimateAdminLmStudioModel(
    serviceId: number,
    model: string,
    contextLength: number | null = null
): Promise<LmStudioEstimateResponse> {
    const { data } = await http.post<LmStudioEstimateResponse>(
        `/api/admin/extensions/nulaunchpad/services/${serviceId}/lmstudio-models/estimate`,
        {
            model,
            ...(contextLength === null ? {} : { context_length: contextLength }),
        }
    );

    return data;
}

export async function unloadAdminLmStudioModel(
    serviceId: number,
    instanceId: string
): Promise<LmStudioControlResponse> {
    const { data } = await http.post<LmStudioControlResponse>(
        `/api/admin/extensions/nulaunchpad/services/${serviceId}/lmstudio-models/unload`,
        { instance_id: instanceId }
    );

    return data;
}

export async function swapAdminLmStudioModel(
    serviceId: number,
    model: string,
    instanceId: string,
    options: LmStudioLoadOptions = {}
): Promise<LmStudioControlResponse> {
    const { data } = await http.post<LmStudioControlResponse>(
        `/api/admin/extensions/nulaunchpad/services/${serviceId}/lmstudio-models/swap`,
        {
            model,
            instance_id: instanceId,
            ...lmStudioLoadOptionBody(options),
        }
    );

    return data;
}

export async function smokeAdminLmStudioModel(
    serviceId: number,
    model: string,
    alias: string | null = null
): Promise<LmStudioSmokeResult> {
    const { data } = await http.post<LmStudioSmokeResult>(
        `/api/admin/extensions/nulaunchpad/services/${serviceId}/lmstudio-models/smoke`,
        {
            model,
            ...(alias === null ? {} : { alias }),
        }
    );

    return data;
}

export async function getAdminLmStudioOperation(
    serviceId: number,
    operationId: string
): Promise<LmStudioOperation> {
    const { data } = await http.get<{ operation: LmStudioOperation }>(
        `/api/admin/extensions/nulaunchpad/services/${serviceId}/lmstudio-models/operations/${operationId}`
    );

    return data.operation;
}

export async function getAgentMetrics(): Promise<HostMetricsResponse> {
    const { data } = await http.get<HostMetricsResponse>(
        '/api/admin/extensions/nulaunchpad/agent/metrics'
    );

    return data;
}

export async function getAdminLiteLlmKeys(serviceId: number): Promise<LiteLlmKeysResponse> {
    const { data } = await http.get<LiteLlmKeysResponse>(
        `/api/admin/extensions/nulaunchpad/services/${serviceId}/keys`
    );

    return data;
}

export async function createAdminLiteLlmKey(
    serviceId: number,
    payload: LiteLlmCreateKeyPayload
): Promise<LiteLlmCreateKeyResponse> {
    const { data } = await http.post<LiteLlmCreateKeyResponse>(
        `/api/admin/extensions/nulaunchpad/services/${serviceId}/keys`,
        payload
    );

    return data;
}

export async function revokeAdminLiteLlmKey(
    serviceId: number,
    alias: string
): Promise<void> {
    await http.delete(
        `/api/admin/extensions/nulaunchpad/services/${serviceId}/keys/${encodeURIComponent(alias)}`
    );
}

export async function getAdminAccessKeys(serviceId: number): Promise<AccessKeysResponse> {
    const { data } = await http.get<AccessKeysResponse>(
        `/api/admin/extensions/nulaunchpad/services/${serviceId}/access-keys`
    );

    return data;
}

export async function createAdminAccessKey(
    serviceId: number,
    payload: CreateAccessKeyPayload
): Promise<CreateAccessKeyResponse> {
    const { data } = await http.post<CreateAccessKeyResponse>(
        `/api/admin/extensions/nulaunchpad/services/${serviceId}/access-keys`,
        payload
    );

    return data;
}

export async function revokeAdminAccessKey(
    serviceId: number,
    keyId: number
): Promise<void> {
    await http.delete(
        `/api/admin/extensions/nulaunchpad/services/${serviceId}/access-keys/${keyId}`
    );
}

export async function sendAgentAction(
    serviceId: number,
    action: AgentActionType
): Promise<AgentOperation> {
    const { data } = await http.post<{ operation: AgentOperation }>(
        `${base}/services/${serviceId}/action`,
        { action }
    );

    return data.operation;
}

export async function getAgentOperation(publicId: string): Promise<AgentOperation> {
    const { data } = await http.get<{ operation: AgentOperation }>(`${base}/operations/${publicId}`);

    return data.operation;
}

export async function acknowledgeAgentOperation(publicId: string): Promise<AgentOperation> {
    const { data } = await http.post<{ operation: AgentOperation }>(
        `/api/admin/extensions/nulaunchpad/operations/${publicId}/acknowledge`,
        {}
    );

    return data.operation;
}
