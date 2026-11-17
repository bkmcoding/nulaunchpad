import { http } from '@pterodactyl/sdk';
import type {
    AdminCatalog,
    AdminServicePayload,
    AgentActionType,
    AgentOperation,
    AgentDiscoveryResponse,
    AgentRuntimeResponse,
    HealthResponse,
    LaunchpadCatalog,
    LiteLlmDetailsResponse,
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

export async function getServers(includeAdminServers: boolean): Promise<ServerListResponse> {
    const { data } = await http.get<ServerListResponse>('/api/client', {
        params: {
            per_page: 100,
            ...(includeAdminServers ? { type: 'admin-all' } : {}),
        },
    });

    return data;
}

export async function sendPower(serverUuid: string, signal: 'start' | 'stop'): Promise<void> {
    await http.post(`/api/client/servers/${serverUuid}/power`, { signal });
}

export async function getAdminServices(): Promise<AdminCatalog> {
    const { data } = await http.get<AdminCatalog>('/api/admin/extensions/nulaunchpad/services');

    return data;
}

export async function createAdminService(payload: AdminServicePayload): Promise<void> {
    await http.post('/api/admin/extensions/nulaunchpad/services', payload);
}

export async function updateAdminService(id: number, payload: AdminServicePayload): Promise<void> {
    await http.put(`/api/admin/extensions/nulaunchpad/services/${id}`, payload);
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
