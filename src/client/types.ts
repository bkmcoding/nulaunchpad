import type { SdkServer, SdkServerResources } from '@pterodactyl/sdk';

export type ServiceKind = 'link' | 'pterodactyl' | 'agent';
export type AgentServiceState = 'running' | 'starting' | 'stopping' | 'stopped' | 'unknown' | 'error';
export type AgentActionType = 'start' | 'stop';
export type AgentOperationState = 'requested' | 'accepted' | 'succeeded' | 'failed' | 'noop' | 'unknown';
export type HealthState = 'up' | 'degraded' | 'down' | 'unknown';
export type ServerState =
    | 'running'
    | 'starting'
    | 'stopping'
    | 'stopped'
    | 'offline'
    | 'suspended'
    | 'installing'
    | 'transferring'
    | 'restoring'
    | 'unknown';
export type PowerSignal = 'start' | 'stop';
export type Tone = 'neutral' | 'success' | 'warning' | 'danger' | 'info' | 'accent';

export interface LaunchpadService {
    id: number;
    label: string;
    kind: ServiceKind;
    url: string | null;
    server_uuid: string | null;
    icon: string | null;
    group_label: string | null;
    sort_order: number;
    health_enabled: boolean;
    allow_private: boolean;
    agent_state?: AgentServiceState | null;
    agent_actions?: string[];
    can_control?: boolean;
    agent_operation?: AgentOperation | null;
}

export interface AgentOperation {
    id: string;
    service_id: number | null;
    action: AgentActionType;
    state: AgentOperationState;
    error_code: string | null;
    message: string | null;
    created_at: string | null;
    finished_at: string | null;
    acknowledged_at: string | null;
    can_acknowledge: boolean;
}

export interface ServicePermissions {
    start: boolean;
    stop: boolean;
}

export interface LaunchpadCatalog {
    services: LaunchpadService[];
    permissions: Record<string, ServicePermissions>;
    config: {
        refresh_seconds: number;
    };
}

export interface HealthResult {
    state: HealthState;
    http_status: number | null;
    latency_ms: number | null;
    checked_at: string;
    message: string | null;
}

export interface HealthResponse {
    health: Record<string, HealthResult>;
    checked_at: string;
}

export interface ServerListResponse {
    data: SdkServer[];
    meta?: {
        pagination?: {
            total: number;
            count: number;
            per_page: number;
            current_page: number;
            total_pages: number;
        };
    };
}

export interface AdminService extends LaunchpadService {
    is_visible: boolean;
    health_url: string | null;
    health_expected_status: number | null;
    agent_service_id?: string | null;
}

export interface AdminCatalog {
    services: AdminService[];
}

export interface ServiceInput {
    label: string;
    kind: ServiceKind;
    url: string;
    server_uuid: string;
    icon: string;
    group_label: string;
    sort_order: string;
    is_visible: boolean;
    health_url: string;
    health_expected_status: string;
    allow_private: boolean;
    agent_service_id: string;
}

export interface AdminServicePayload {
    label: string;
    kind: ServiceKind;
    url: string | null;
    server_uuid: string | null;
    icon: string | null;
    group_label: string | null;
    sort_order: number;
    is_visible: boolean;
    health_url: string | null;
    health_expected_status: number | null;
    allow_private: boolean;
    agent_service_id: string | null;
}

export interface AgentDiscoveredService {
    id: string;
    name: string;
    kind: 'http' | 'launchd';
    actions: string[];
    state: AgentServiceState;
    last_health: HealthResult | null;
}

export interface AgentDiscoveryResponse {
    host: {
        api_version: string;
        signing_revision: number;
        agent_version: string;
        hostname: string;
        started_at: string;
        capabilities: string[];
    };
    services: AgentDiscoveredService[];
}

export type ResourcesByUuid = Record<string, SdkServerResources | undefined>;
