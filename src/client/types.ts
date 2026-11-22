import type { SdkServer } from '@pterodactyl/sdk';

export type ServiceKind = 'link' | 'pterodactyl' | 'agent';
export type ApiAuthMode = 'none' | 'cloudflare_access_caddy_basic';
export type AgentServiceState = 'running' | 'starting' | 'stopping' | 'stopped' | 'unknown' | 'error';
export type AgentActionType = 'start' | 'stop';
export type AgentOperationState = 'requested' | 'accepted' | 'succeeded' | 'failed' | 'noop' | 'unknown';
export type AgentControlUnavailableReason =
    | 'root_admin_required'
    | 'control_disabled'
    | 'not_mapped'
    | 'service_not_found'
    | 'agent_unavailable'
    | 'not_launchd'
    | 'service_hidden'
    | 'actions_not_advertised';
export type HealthState = 'up' | 'degraded' | 'down' | 'unknown' | 'unavailable' | 'error';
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
    api_base_url?: string | null;
    api_auth_mode?: ApiAuthMode | null;
    agent_service_id?: string | null;
    server_uuid: string | null;
    icon: string | null;
    group_label: string | null;
    sort_order: number;
    health_enabled: boolean;
    allow_private: boolean;
    agent_state?: AgentServiceState | null;
    agent_actions?: string[];
    can_control?: boolean;
    control_unavailable_reason?: AgentControlUnavailableReason | null;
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

export interface BlockingKeyCounts {
    litellm: number;
    access: number;
}

export interface AdminService extends LaunchpadService {
    is_visible: boolean;
    health_url: string | null;
    health_expected_status: number | null;
    agent_service_id?: string | null;
    api_key_set?: boolean;
    api_key_masked?: string | null;
    blocking_keys?: BlockingKeyCounts;
}

export interface AdminCatalog {
    services: AdminService[];
}

export interface ServiceInput {
    label: string;
    kind: ServiceKind;
    url: string;
    api_base_url: string;
    api_auth_mode: ApiAuthMode;
    api_key: string;
    clear_api_key: boolean;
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
    api_base_url: string | null;
    api_auth_mode: ApiAuthMode;
    api_key: string | null;
    clear_api_key: boolean;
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

export interface AgentRuntimeService {
    id: number;
    health_enabled: boolean;
    last_health: HealthResult | null;
    agent_state: AgentServiceState;
    agent_actions: string[];
    can_control: boolean;
    control_unavailable_reason: AgentControlUnavailableReason | null;
    agent_operation: AgentOperation | null;
}

export interface AgentRuntimeResponse {
    host: {
        available: boolean;
        enabled: boolean;
        api_version: string | null;
        agent_version: string | null;
        hostname: string | null;
        message: string | null;
        checked_at: string;
    };
    services: AgentRuntimeService[];
}

export type LiteLlmGatewayState = 'up' | 'degraded' | 'down' | 'unknown';

export interface LiteLlmModelMapEntry {
    alias: string;
    upstream: string | null;
}

export interface LiteLlmModelMap {
    message: string | null;
    models: LiteLlmModelMapEntry[];
}

export interface LiteLlmModelAliasResult {
    alias: string;
    upstream: string;
    action: 'created' | 'updated' | 'unchanged';
}

export interface LmStudioModel {
    id: string;
    type: string;
    state: string;
    quantization: string | null;
    size_bytes: number | null;
    max_context_length?: number | null;
    context_length?: number | null;
}

export interface LmStudioInventory {
    message: string | null;
    models: LmStudioModel[];
    load_timeout_ms?: number | null;
}

export interface LmStudioModelControl {
    message: string | null;
    model: string | null;
    status: string | null;
    instance_id: string | null;
    load_time_seconds: number | null;
}

export type LmStudioOperationState =
    | 'queued'
    | 'running'
    | 'succeeded'
    | 'failed'
    | 'noop'
    | 'unknown';

export interface LmStudioOperation {
    id: string;
    service_id: string;
    action: 'load' | 'unload' | 'swap';
    state: LmStudioOperationState;
    accepted_at: string;
    started_at: string | null;
    finished_at: string | null;
    error_code: string | null;
    message: string | null;
}

export interface LmStudioControlResponse {
    operation: LmStudioOperation | null;
    result: LmStudioModelControl | null;
}

export interface LmStudioSmokeResult {
    ok: boolean;
    route: 'litellm' | 'lmstudio';
    model: string;
    alias: string | null;
    prompt: string;
    response: string | null;
    latency_ms: number | null;
    http_status: number | null;
    error_code: string | null;
    error: string | null;
}

export interface LmStudioEstimate {
    model: string;
    context_length?: number | null;
    gpu_memory_bytes?: number | null;
    total_memory_bytes: number;
    confidence?: string | null;
    message?: string | null;
}

export type LmStudioEstimateResponse =
    | { estimate: LmStudioEstimate; message: null }
    | { estimate: null; message: string };

export interface HostMetrics {
    cpu: {
        usage_percent: number | null;
        load_average?: number[];
    };
    memory: {
        total_bytes: number | null;
        available_bytes: number | null;
        swap_used_bytes: number | null;
        pressure?: 'normal' | 'warning' | 'critical' | null;
    };
    gpu: {
        model?: string;
        utilization_percent: number | null;
        memory_used_bytes: number | null;
    };
}

export interface HostMetricsResponse {
    metrics: HostMetrics;
    model_load: {
        memory_reserve_bytes: number;
        usable_memory_bytes: number | null;
    };
}

export interface LmStudioRoutedModel {
    model: LmStudioModel;
    aliases: string[];
}

export interface LmStudioMissingRoute {
    upstream: string;
    aliases: string[];
}

export interface LmStudioRoutingCoverage {
    routed: LmStudioRoutedModel[];
    unrouted: LmStudioModel[];
    unroutedEmbeddings: LmStudioModel[];
    missing: LmStudioMissingRoute[];
    unmappedRoutes: number;
}

export interface LiteLlmDetailsResponse {
    checked_at: string;
    gateway: {
        state: LiteLlmGatewayState;
        http_status: number | null;
        latency_ms: number | null;
        message: string | null;
    };
    models: string[];
    admin_url: string | null;
}

export interface LiteLlmAccessKey {
    id: number;
    alias: string;
    label: string;
    models: string[];
    max_budget: number | null;
    duration: string | null;
    expires_at: string | null;
    created_at: string | null;
    created_by: number | null;
    revoked_at: string | null;
    status: 'active' | 'revoked';
}

export interface LiteLlmKeyManagementStatus {
    configured: boolean;
    ready: boolean;
    message: string | null;
}

export interface LiteLlmKeysResponse {
    keys: LiteLlmAccessKey[];
    management: LiteLlmKeyManagementStatus;
}

export interface LiteLlmCreateKeyResponse {
    key: string;
    access_key: LiteLlmAccessKey;
}

export interface LiteLlmCreateKeyPayload {
    label: string;
    models: string[];
    duration: string | null;
    max_budget: number | null;
}

export interface AccessKey {
    id: number;
    provider: string;
    label: string;
    client_id: string | null;
    expires_at: string | null;
    created_at: string | null;
    created_by: number | null;
    revoked_at: string | null;
    status: 'active' | 'expired' | 'revoked';
}

export interface AccessKeyProviderStatus {
    id: string;
    configured: boolean;
    ready: boolean;
    message: string | null;
}

export interface AccessKeysResponse {
    keys: AccessKey[];
    provider: AccessKeyProviderStatus;
}

export interface AccessKeyCredentials {
    client_id: string;
    client_secret: string;
}

export interface CreateAccessKeyResponse {
    credentials: AccessKeyCredentials;
    access_key: AccessKey;
}

export interface CreateAccessKeyPayload {
    label: string;
    duration: string | null;
}
