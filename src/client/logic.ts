import type { SdkServer, SdkServerResources } from '@pterodactyl/sdk';
import type {
    AdminService,
    AdminServicePayload,
    ApiAuthMode,
    HealthResult,
    HealthState,
    LaunchpadService,
    LiteLlmModelMapEntry,
    LmStudioModel,
    LmStudioRoutingCoverage,
    ServerState,
    ServiceInput,
    AgentControlUnavailableReason,
    AgentServiceState,
    AgentActionType,
    AgentOperation,
    AgentOperationState,
    ServicePermissions,
    ServiceKind,
    Tone,
} from './types';

export function formatBytes(bytes: number | null | undefined): string {
    if (bytes === null || bytes === undefined || !Number.isFinite(bytes) || bytes < 0) {
        return '—';
    }

    if (bytes < 1024) {
        return `${Math.round(bytes)} B`;
    }

    const units = ['KiB', 'MiB', 'GiB', 'TiB'];
    let value = bytes / 1024;
    let unit = units[0];

    for (let index = 1; index < units.length && value >= 1024; index += 1) {
        value /= 1024;
        unit = units[index];
    }

    return `${value.toFixed(value >= 100 ? 0 : value >= 10 ? 1 : 2)} ${unit}`;
}

export function formatPercent(value: number | null | undefined): string {
    return value === null || value === undefined || !Number.isFinite(value)
        ? '—'
        : `${value.toFixed(1)}%`;
}

export function pressureLabel(
    pressure: 'normal' | 'warning' | 'critical' | null | undefined
): string {
    switch (pressure) {
        case 'normal':
            return 'Normal';
        case 'warning':
            return 'Warning';
        case 'critical':
            return 'Critical';
        default:
            return 'Unknown';
    }
}

export function formatUptime(milliseconds: number | null | undefined): string {
    if (milliseconds === null || milliseconds === undefined || milliseconds <= 0) {
        return '—';
    }

    const totalMinutes = Math.floor(milliseconds / 60000);

    if (totalMinutes < 1) {
        return '< 1m';
    }

    const days = Math.floor(totalMinutes / 1440);
    const hours = Math.floor((totalMinutes % 1440) / 60);
    const minutes = totalMinutes % 60;

    if (days > 0) {
        return `${days}d ${hours}h`;
    }

    if (hours > 0) {
        return `${hours}h ${minutes}m`;
    }

    return `${minutes}m`;
}

export function formatTimestamp(value: string): string {
    const date = new Date(value);

    return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

export function formatRelativeAge(value: string, now = Date.now()): string {
    const timestamp = new Date(value).getTime();

    if (Number.isNaN(timestamp)) {
        return 'at an unknown time';
    }

    const seconds = Math.max(0, Math.floor((now - timestamp) / 1000));

    if (seconds < 10) {
        return 'just now';
    }

    if (seconds < 60) {
        return `${seconds}s ago`;
    }

    const minutes = Math.floor(seconds / 60);
    if (minutes < 60) {
        return `${minutes}m ago`;
    }

    const hours = Math.floor(minutes / 60);
    if (hours < 24) {
        return `${hours}h ago`;
    }

    return `${Math.floor(hours / 24)}d ago`;
}

export function serverState(server: SdkServer, resources?: SdkServerResources): ServerState {
    if (server.attributes.is_suspended || server.attributes.status === 'suspended') {
        return 'suspended';
    }

    if (server.attributes.is_installing || server.attributes.status === 'installing') {
        return 'installing';
    }

    if (server.attributes.is_transferring) {
        return 'transferring';
    }

    if (server.attributes.status === 'restoring_backup') {
        return 'restoring';
    }

    const current = resources?.attributes.current_state;

    if (current === 'running' || current === 'starting' || current === 'stopping') {
        return current;
    }

    if (current === 'stopped' || current === 'offline') {
        return current;
    }

    return 'unknown';
}

export function stateLabel(state: ServerState): string {
    return {
        running: 'Running',
        starting: 'Starting',
        stopping: 'Stopping',
        stopped: 'Stopped',
        offline: 'Offline',
        suspended: 'Suspended',
        installing: 'Installing',
        transferring: 'Transferring',
        restoring: 'Restoring',
        unknown: 'Unknown',
    }[state];
}

export function stateTone(state: ServerState): Tone {
    if (state === 'running') return 'success';
    if (state === 'starting' || state === 'stopping' || state === 'restoring') return 'warning';
    if (state === 'suspended' || state === 'unknown') return 'danger';
    if (state === 'installing' || state === 'transferring') return 'info';
    return 'neutral';
}

export function healthLabel(state: HealthState): string {
    return {
        up: 'Up',
        degraded: 'Degraded',
        down: 'Down',
        unknown: 'Unknown',
        unavailable: 'Unavailable',
        error: 'Error',
    }[state];
}

export function healthTone(state: HealthState): Tone {
    const tones: Record<HealthState, Tone> = {
        up: 'success',
        degraded: 'warning',
        down: 'danger',
        unknown: 'neutral',
        unavailable: 'neutral',
        error: 'danger',
    };

    return tones[state];
}

export function healthSummary(health: HealthResult[]): {
    up: number;
    degraded: number;
    down: number;
    unknown: number;
} {
    return health.reduce(
        (summary, result) => {
            const bucket = result.state === 'unavailable' || result.state === 'error'
                ? 'unknown'
                : result.state;
            summary[bucket] += 1;

            return summary;
        },
        { up: 0, degraded: 0, down: 0, unknown: 0 }
    );
}

export function completeHealthResults(
    results: Record<string, HealthResult>,
    healthIds: number[],
    options: {
        loading: boolean;
        error: boolean;
        checkedAt: string;
        errorMessage?: string;
        missingMessage?: string;
    }
): Record<string, HealthResult> {
    const completed: Record<string, HealthResult> = {};

    for (const id of healthIds) {
        const key = String(id);
        const result = results[key];

        if (result) {
            completed[key] = result;
            continue;
        }

        if (options.loading) {
            continue;
        }

        completed[key] = {
            state: 'unknown',
            http_status: null,
            latency_ms: null,
            checked_at: options.checkedAt,
            message: options.error
                ? options.errorMessage ?? 'Health checks could not be refreshed.'
                : options.missingMessage ?? 'This service was not checked.',
        };
    }

    return completed;
}

export function fallbackPermissions(server: SdkServer): ServicePermissions {
    const permissions = server.meta?.user_permissions ?? [];
    const all = server.attributes.server_owner || permissions.includes('*');

    return {
        start: all || permissions.includes('control.start'),
        stop: all || permissions.includes('control.stop'),
    };
}

export function permissionsFor(
    server: SdkServer,
    permissions: Record<string, ServicePermissions>
): ServicePermissions {
    return permissions[server.attributes.uuid] ?? fallbackPermissions(server);
}

export function canPower(server: SdkServer, permissions: ServicePermissions, signal: 'start' | 'stop'): boolean {
    if (server.attributes.is_suspended || server.attributes.is_installing || server.attributes.is_transferring) {
        return false;
    }

    return signal === 'start' ? permissions.start : permissions.stop;
}

export function mergeVisibleServices(
    services: LaunchpadService[],
    servers: SdkServer[]
): LaunchpadService[] {
    const serverIds = new Set(servers.map((server) => server.attributes.uuid));

    return [...services]
        .filter((service) => service.kind === 'link'
            || service.kind === 'agent'
            || (service.server_uuid !== null && serverIds.has(service.server_uuid)))
        .sort((left, right) => left.sort_order - right.sort_order || left.label.localeCompare(right.label));
}

export function agentStateLabel(state: AgentServiceState | null | undefined): string {
    return {
        running: 'Running',
        starting: 'Starting',
        stopping: 'Stopping',
        stopped: 'Stopped',
        error: 'Error',
        unknown: 'Unknown',
    }[state ?? 'unknown'];
}

export function agentStateTone(state: AgentServiceState | null | undefined): Tone {
    const tones: Record<AgentServiceState, Tone> = {
        running: 'success',
        starting: 'warning',
        stopping: 'warning',
        stopped: 'neutral',
        error: 'danger',
        unknown: 'neutral',
    };

    return tones[state ?? 'unknown'];
}

export function agentOperationActive(operation: AgentOperation | null | undefined): boolean {
    return operation?.state === 'requested' || operation?.state === 'accepted';
}

export function agentControlUnavailableLabel(
    reason: AgentControlUnavailableReason | null | undefined
): string {
    if (!reason) {
        return 'Read-only host agent';
    }

    return {
        root_admin_required: 'Root administrator access is required.',
        control_disabled: 'Host agent control is disabled in Panel settings.',
        not_mapped: 'This service is not mapped to a host agent service.',
        service_not_found: 'This mapping is not advertised by the host agent.',
        agent_unavailable: 'The host agent is unavailable.',
        not_launchd: 'Only launchd services can be controlled.',
        service_hidden: 'This service is hidden from the Launchpad.',
        actions_not_advertised: 'The host agent does not advertise start or stop for this service.',
    }[reason];
}

export function agentActionDisabledReason(
    service: LaunchpadService,
    action: AgentActionType,
    operation: AgentOperation | null | undefined = service.agent_operation
): string | null {
    if (!service.can_control) {
        return agentControlUnavailableLabel(service.control_unavailable_reason);
    }

    if (!service.agent_actions?.includes(action)) {
        return `The host agent does not advertise ${action === 'start' ? 'start' : 'stop'} for this service.`;
    }

    if (agentOperationActive(operation)) {
        return 'A control request is already in progress.';
    }

    if (operation?.state === 'unknown' && !operation.acknowledged_at) {
        return 'Acknowledge the unresolved outcome before another action.';
    }

    if (action === 'start') {
        if (service.agent_state === 'running') {
            return 'Already running.';
        }
        if (service.agent_state === 'starting') {
            return 'The service is already starting.';
        }
        if (service.agent_state === 'stopping') {
            return 'Wait for the service to stop.';
        }
        if (service.agent_state === 'unknown') {
            return 'Wait until the host agent reports a known service state.';
        }

        return null;
    }

    if (service.agent_state === 'stopped') {
        return 'Already stopped.';
    }
    if (service.agent_state === 'stopping') {
        return 'The service is already stopping.';
    }
    if (service.agent_state === 'starting') {
        return 'Wait for the service to start.';
    }
    if (service.agent_state === 'unknown') {
        return 'Wait until the host agent reports a known service state.';
    }

    return null;
}

export function agentOperationLabel(operation: AgentOperation | null | undefined): string | null {
    if (!operation) {
        return null;
    }

    const starting = operation.action === 'start';
    return {
        requested: starting ? 'Starting…' : 'Stopping…',
        accepted: starting ? 'Starting…' : 'Stopping…',
        succeeded: starting ? 'Started' : 'Stopped',
        noop: starting ? 'Already running' : 'Already stopped',
        failed: starting ? 'Start failed' : 'Stop failed',
        unknown: 'Outcome unknown',
    }[operation.state];
}

export function agentOperationBadgeLabel(
    operation: AgentOperation | null | undefined,
    agentState: AgentServiceState | null | undefined
): string | null {
    if (!operation) {
        return null;
    }

    const label = agentOperationLabel(operation);
    if (!label) {
        return null;
    }

    if (agentOperationActive(operation)) {
        return label;
    }

    if (operation.state === 'succeeded' || operation.state === 'noop') {
        const starting = operation.action === 'start';
        const running = agentState === 'running' || agentState === 'starting';
        const stopped = agentState === 'stopped' || agentState === 'stopping';

        if ((starting && stopped) || (!starting && running)) {
            return null;
        }
    }

    return `Last action: ${label}`;
}

export function agentOperationTone(operation: AgentOperation | null | undefined): Tone {
    if (!operation) {
        return 'neutral';
    }

    const tones: Record<AgentOperationState, Tone> = {
        requested: 'warning',
        accepted: 'warning',
        succeeded: 'success',
        noop: 'neutral',
        failed: 'danger',
        unknown: 'danger',
    };

    return tones[operation.state];
}

export function groupServices(services: LaunchpadService[]): Array<[string, LaunchpadService[]]> {
    const groups = new Map<string, LaunchpadService[]>();

    for (const service of services) {
        const group = service.group_label?.trim() || 'Services';
        groups.set(group, [...(groups.get(group) ?? []), service]);
    }

    return [...groups.entries()].sort(([left], [right]) => left.localeCompare(right));
}

export function serverById(servers: SdkServer[]): Map<string, SdkServer> {
    return new Map(servers.map((server) => [server.attributes.uuid, server]));
}

export function emptyServiceInput(): ServiceInput {
    return {
        label: '',
        kind: 'link',
        url: '',
        api_base_url: '',
        api_auth_mode: 'none',
        api_key: '',
        clear_api_key: false,
        server_uuid: '',
        icon: '',
        group_label: '',
        sort_order: '0',
        is_visible: true,
        health_url: '',
        health_expected_status: '',
        allow_private: false,
        agent_service_id: '',
    };
}

export function serviceInput(service: AdminService): ServiceInput {
    return {
        label: service.label,
        kind: service.kind,
        url: service.url ?? '',
        api_base_url: service.api_base_url ?? '',
        api_auth_mode: service.api_auth_mode ?? 'none',
        api_key: '',
        clear_api_key: false,
        server_uuid: service.server_uuid ?? '',
        icon: service.icon ?? '',
        group_label: service.group_label ?? '',
        sort_order: String(service.sort_order),
        is_visible: service.is_visible,
        health_url: service.health_url ?? '',
        health_expected_status: service.health_expected_status === null ? '' : String(service.health_expected_status),
        allow_private: service.allow_private,
        agent_service_id: service.agent_service_id ?? '',
    };
}

export function validateServiceInput(input: ServiceInput): string[] {
    const errors: string[] = [];

    if (input.label.trim() === '') {
        errors.push('A label is required.');
    }

    if (input.kind === 'link' && !isHttpUrl(input.url)) {
        errors.push('A link needs an HTTP or HTTPS URL.');
    }

    if (input.kind === 'pterodactyl' && input.server_uuid.trim() === '') {
        errors.push('Choose a Pterodactyl server.');
    }

    if (input.kind === 'agent' && input.agent_service_id.trim() === '') {
        errors.push('Choose a discovered host agent service.');
    }

    if (input.kind === 'agent' && input.agent_service_id.trim() !== '' && !/^[a-z0-9][a-z0-9-]{0,63}$/.test(input.agent_service_id.trim())) {
        errors.push('The host agent service ID is invalid.');
    }

    if (input.kind !== 'pterodactyl'
        && input.api_base_url.trim() !== ''
        && !isApplicationBaseUrl(input.api_base_url)) {
        errors.push('The application API base URL must be HTTP(S) without credentials, a query string, or a fragment.');
    }

    if (input.kind === 'link' && input.health_url.trim() !== '' && !isHttpUrl(input.health_url)) {
        errors.push('The health URL must use HTTP or HTTPS.');
    }

    if (input.kind === 'link' && input.health_expected_status.trim() !== '') {
        const status = Number(input.health_expected_status);
        if (!Number.isInteger(status) || status < 100 || status > 599) {
            errors.push('The expected HTTP status must be between 100 and 599.');
        }
    }

    if (input.api_key.length > 4096) {
        errors.push('The API key must be 4096 characters or fewer.');
    }

    if (input.sort_order.trim() === '' || !Number.isInteger(Number(input.sort_order)) || Number(input.sort_order) < 0) {
        errors.push('Sort order must be a non-negative whole number.');
    }

    return errors;
}

export function apiErrorMessage(error: unknown, fallback: string): string {
    if (typeof error === 'object' && error !== null) {
        const candidate = error as { message?: unknown; response?: { data?: { error?: { message?: unknown } } } };
        const serverMessage = candidate.response?.data?.error?.message;
        if (typeof serverMessage === 'string' && serverMessage !== '') {
            return serverMessage;
        }
        if (typeof candidate.message === 'string' && candidate.message !== '') {
            return candidate.message;
        }
    }

    return fallback;
}

export function activeAccessKeysMessage(error: unknown): string | null {
    if (typeof error !== 'object' || error === null) {
        return null;
    }

    const candidate = error as { response?: { data?: { error?: { code?: unknown } } } };
    const code = candidate.response?.data?.error?.code;

    if (code === 'active_litellm_keys') {
        return 'This service has active managed LiteLLM access keys. Revoke them on the service page under Access keys, then change the service type or agent mapping.';
    }

    if (code === 'active_access_keys') {
        return 'This service has active or expired access keys. Revoke them on the service page under Access keys, then change the service type or agent mapping.';
    }

    return null;
}

export function toAdminPayload(input: ServiceInput): AdminServicePayload {
    const kind: ServiceKind = input.kind;
    const link = kind === 'link';
    const agent = kind === 'agent';

    return {
        label: input.label.trim(),
        kind,
        url: link ? input.url.trim() : null,
        api_base_url: kind === 'pterodactyl' ? null : nullable(input.api_base_url),
        api_auth_mode: kind === 'pterodactyl' ? 'none' : input.api_auth_mode,
        api_key: kind === 'pterodactyl' || input.api_key === '' ? null : input.api_key,
        clear_api_key: kind === 'pterodactyl' ? false : input.clear_api_key,
        server_uuid: kind === 'pterodactyl' ? input.server_uuid.trim() : null,
        icon: nullable(input.icon),
        group_label: nullable(input.group_label),
        sort_order: Number(input.sort_order) || 0,
        is_visible: input.is_visible,
        health_url: link ? nullable(input.health_url) : null,
        health_expected_status: link && input.health_expected_status.trim() !== ''
            ? Number(input.health_expected_status)
            : null,
        allow_private: link ? input.allow_private : false,
        agent_service_id: agent ? input.agent_service_id.trim() || null : null,
    };
}

function isHttpUrl(value: string): boolean {
    if (value.trim() === '') {
        return false;
    }

    try {
        const url = new URL(value.trim());
        return url.protocol === 'http:' || url.protocol === 'https:';
    } catch {
        return false;
    }
}

export function isApplicationBaseUrl(value: string): boolean {
    if (!isHttpUrl(value)) {
        return false;
    }

    const url = new URL(value.trim());

    return url.username === ''
        && url.password === ''
        && url.search === ''
        && url.hash === '';
}

/**
 * Keep only the parts of a URL that are safe to show in a read-only view.
 * The original URL is still used for explicit user actions, but credentials,
 * query parameters, and fragments are never rendered here.
 */
export function safeDisplayUrl(value: string | null | undefined): string | null {
    if (!value || !isHttpUrl(value)) {
        return null;
    }

    const url = new URL(value.trim());
    url.username = '';
    url.password = '';
    url.search = '';
    url.hash = '';

    return `${url.origin}${url.pathname}`;
}

/**
 * Normalize an OpenAI-compatible base URL to exactly one /v1 suffix.
 */
export function normalizeApiBaseUrl(value: string | null | undefined): string | null {
    if (!value || !isApplicationBaseUrl(value)) {
        return null;
    }

    const url = new URL(value.trim());
    const path = url.pathname.replace(/\/+$/, '');
    const basePath = path === '' || path === '/' ? '/v1' : /\/v1$/i.test(path) ? path : `${path}/v1`;

    return `${url.origin}${basePath}`;
}

export interface LiteLlmEndpoints {
    base: string;
    models: string;
    chatCompletions: string;
}

export function litellmEndpoints(value: string | null | undefined): LiteLlmEndpoints | null {
    const base = normalizeApiBaseUrl(value);

    if (base === null) {
        return null;
    }

    return {
        base,
        models: `${base}/models`,
        chatCompletions: `${base}/chat/completions`,
    };
}

export interface ComfyUiEndpoints {
    base: string;
    upload: string;
    prompt: string;
    websocket: string;
}

export function comfyUiEndpoints(value: string | null | undefined): ComfyUiEndpoints | null {
    if (!value || !isApplicationBaseUrl(value)) {
        return null;
    }

    const url = new URL(value.trim());
    const path = url.pathname.replace(/\/+$/, '');
    const base = `${url.origin}${path}`;
    const wsBase = `${url.protocol === 'https:' ? 'wss:' : 'ws:'}//${url.host}${path}`;

    return {
        base,
        upload: `${base}/upload/image`,
        prompt: `${base}/prompt`,
        websocket: `${wsBase}/ws`,
    };
}

const LM_STUDIO_PROVIDER_PREFIXES = [
    'openai/',
    'lm_studio/',
];

function upstreamCandidates(value: string | null): string[] {
    const trimmed = value?.trim() ?? '';
    if (trimmed === '') {
        return [];
    }

    const candidates = [trimmed];
    const lower = trimmed.toLowerCase();

    for (const prefix of LM_STUDIO_PROVIDER_PREFIXES) {
        if (lower.startsWith(prefix)) {
            const stripped = trimmed.slice(prefix.length).trim();
            if (stripped !== '') {
                candidates.push(stripped);
            }
            break;
        }
    }

    return candidates;
}

/**
 * Turn a downloaded model ID into a safe, readable LiteLLM model alias.
 * The admin can edit the prefilled value before confirming the route.
 */
export function modelAliasFromModelId(modelId: string): string {
    const slug = modelId
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 120)
        .replace(/-+$/g, '');

    return slug === '' ? 'model' : slug;
}

/**
 * Compare downloaded LM Studio models with LiteLLM's alias-to-upstream map.
 * Provider prefixes are removed for matching so an `openai/<model>` route
 * matches the `<model>` ID reported by LM Studio.
 */
export function lmStudioRoutingCoverage(
    models: LmStudioModel[],
    entries: LiteLlmModelMapEntry[],
): LmStudioRoutingCoverage {
    const inventory = new Set(models.map((model) => model.id));
    const aliasesByUpstream = new Map<string, string[]>();
    const routes = new Map<string, string[]>();
    let unmappedRoutes = 0;

    for (const entry of entries) {
        const candidates = upstreamCandidates(entry.upstream);
        if (candidates.length === 0) {
            unmappedRoutes += 1;
            continue;
        }

        const upstream = candidates[0];
        for (const candidate of candidates) {
            const aliases = aliasesByUpstream.get(candidate) ?? [];
            if (!aliases.includes(entry.alias)) {
                aliases.push(entry.alias);
            }
            aliasesByUpstream.set(candidate, aliases);
        }

        const aliases = routes.get(upstream) ?? [];
        if (!aliases.includes(entry.alias)) {
            aliases.push(entry.alias);
        }
        routes.set(upstream, aliases);
    }

    const routed: LmStudioRoutingCoverage['routed'] = [];
    const unrouted: LmStudioRoutingCoverage['unrouted'] = [];
    const unroutedEmbeddings: LmStudioRoutingCoverage['unroutedEmbeddings'] = [];

    for (const model of models) {
        const aliases = aliasesByUpstream.get(model.id) ?? [];
        if (aliases.length > 0) {
            routed.push({ model, aliases });
        } else if (model.type.toLowerCase() === 'embeddings') {
            // Embeddings are commonly consumed directly by local apps, so an
            // absent LiteLLM route is not a coverage gap worth warning about.
            unroutedEmbeddings.push(model);
        } else {
            unrouted.push(model);
        }
    }

    const missing: LmStudioRoutingCoverage['missing'] = [];
    for (const [upstream, aliases] of routes) {
        if (!upstreamCandidates(upstream).some((candidate) => inventory.has(candidate))) {
            missing.push({ upstream, aliases });
        }
    }

    return { routed, unrouted, unroutedEmbeddings, missing, unmappedRoutes };
}

export function usesCloudflareAccessBasicAuth(mode: ApiAuthMode | null | undefined): boolean {
    return mode === 'cloudflare_access_caddy_basic';
}

function nullable(value: string): string | null {
    const trimmed = value.trim();
    return trimmed === '' ? null : trimmed;
}
