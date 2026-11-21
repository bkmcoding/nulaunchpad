import type { ReactNode } from 'react';
import type { SdkServer } from '@pterodactyl/sdk';
import { Alert, Button, Input, Select, Switch } from '@pterodactyl/sdk';
import type { AgentDiscoveredService, ServiceInput } from '../types';

export function ServiceForm({
    value,
    servers,
    agentServices,
    agentDiscoveryError,
    agentDiscoveryLoading,
    onRetryAgentDiscovery,
    apiKeyMasked,
    blockingWarning,
    errors,
    errorTitle = 'Check these fields',
    pending,
    editing,
    onChange,
    onSubmit,
    onCancel,
}: {
    value: ServiceInput;
    servers: SdkServer[];
    agentServices: AgentDiscoveredService[];
    agentDiscoveryError?: ReactNode;
    agentDiscoveryLoading?: boolean;
    onRetryAgentDiscovery?: () => void;
    apiKeyMasked?: string | null;
    blockingWarning?: ReactNode;
    errors: string[];
    errorTitle?: string;
    pending: boolean;
    editing: boolean;
    onChange: (next: ServiceInput) => void;
    onSubmit: () => void;
    onCancel: () => void;
}) {
    const patch = (changes: Partial<ServiceInput>) => onChange({ ...value, ...changes });
    const link = value.kind === 'link';
    const agent = value.kind === 'agent';
    const pterodactyl = value.kind === 'pterodactyl';
    const serverOptions = servers.map((server) => ({
        value: server.attributes.uuid,
        label: `${server.attributes.name} (${server.attributes.identifier})`,
    }));
    const savedAgentServiceId = value.agent_service_id.trim();
    const discoveredAgentOptions = agentServices.map((service) => ({
        value: service.id,
        label: `${service.name} (${service.state})`,
    }));
    const savedMappingAdvertised = agentServices.some((service) => service.id === savedAgentServiceId);
    const savedMappingMissing = savedAgentServiceId !== '' && !savedMappingAdvertised;
    const showSavedMapping = agent
        && savedAgentServiceId !== ''
        && (Boolean(agentDiscoveryLoading) || Boolean(agentDiscoveryError) || agentServices.length === 0);
    const savedMappingHint = agentDiscoveryError
        ? 'Discovery is unavailable. This saved mapping will be kept unless you change the service type.'
        : agentDiscoveryLoading
            ? 'Checking host agent discovery. This saved mapping will be kept unless you change the service type.'
            : 'No host agent services are currently advertised. This saved mapping will be kept unless you change the service type.';
    const comfyUiMapping = agent && savedAgentServiceId === 'comfyui';
    const agentOptions = savedMappingMissing
        ? [
            ...discoveredAgentOptions,
            {
                value: savedAgentServiceId,
                label: `${savedAgentServiceId} (saved mapping, not currently advertised)`,
            },
        ]
        : discoveredAgentOptions;

    return (
        <form
            className="nlp:grid nlp:gap-6"
            onSubmit={(event) => {
                event.preventDefault();
                onSubmit();
            }}
        >
            {errors.length > 0 && (
                <Alert type="danger" title={errorTitle}>
                    <ul className="nlp:list-disc nlp:pl-5">
                        {errors.map((error) => (
                            <li key={error}>{error}</li>
                        ))}
                    </ul>
                </Alert>
            )}

            {agentDiscoveryError && (
                <Alert type="warning" title="Host agent discovery is unavailable">
                    <p>{agentDiscoveryError}</p>
                    {onRetryAgentDiscovery && (
                        <Button
                            isSecondary
                            size="xsmall"
                            type="button"
                            className="nlp:mt-2"
                            disabled={agentDiscoveryLoading}
                            onClick={onRetryAgentDiscovery}
                        >
                            {agentDiscoveryLoading ? 'Retrying…' : 'Retry discovery'}
                        </Button>
                    )}
                </Alert>
            )}

            <FormSection
                title="Basics"
                description="Name the service, choose what it represents, and control whether it appears on the Launchpad."
            >
                <div className="nlp:grid nlp:gap-4 nlp:sm:grid-cols-2">
                    <Field label="Label" htmlFor="nlp-label">
                        <Input
                            id="nlp-label"
                            value={value.label}
                            maxLength={100}
                            required
                            onChange={(event) => patch({ label: event.target.value })}
                        />
                    </Field>

                    <Field label="Type" htmlFor="nlp-kind">
                        <Select
                            id="nlp-kind"
                            value={value.kind}
                            onChange={(next) => patch({
                                kind: next === 'pterodactyl' ? 'pterodactyl' : next === 'agent' ? 'agent' : 'link',
                            })}
                            options={[
                                { value: 'link', label: 'External link' },
                                { value: 'pterodactyl', label: 'Pterodactyl server' },
                                { value: 'agent', label: 'Host agent service' },
                            ]}
                        />
                    </Field>

                    <div className="nlp:sm:col-span-2">
                        <Switch
                            checked={value.is_visible}
                            onChange={(checked) => patch({ is_visible: checked })}
                            label="Visible on the Launchpad"
                            description="Hidden services remain available to root administrators in Launchpad services."
                        />
                    </div>
                </div>
            </FormSection>

            <FormSection
                title="Target"
                description={link
                    ? 'The destination opened from the Launchpad.'
                    : agent
                        ? 'The host agent service this entry represents.'
                        : 'The Pterodactyl server this entry points to.'}
            >
                <div className="nlp:grid nlp:gap-4">
                    {link ? (
                        <Field label="URL" htmlFor="nlp-url" hint="Opened in a new tab.">
                            <Input
                                id="nlp-url"
                                type="url"
                                value={value.url}
                                placeholder="http://192.168.1.10:8096"
                                required
                                onChange={(event) => patch({ url: event.target.value })}
                            />
                        </Field>
                    ) : agent ? (
                        <Field
                            label={showSavedMapping ? 'Current mapping' : 'Host agent service'}
                            htmlFor="nlp-agent-service"
                            hint={showSavedMapping
                                ? savedMappingHint
                                : 'The agent allowlist decides whether this service is health-only or also supports start/stop. Control is root-admin-only.'}
                        >
                            {showSavedMapping ? (
                                <div className="nlp:flex nlp:flex-wrap nlp:items-center nlp:gap-2">
                                    <Input
                                        id="nlp-agent-service"
                                        value={savedAgentServiceId}
                                        readOnly
                                        className="nlp:min-w-0 nlp:flex-1"
                                    />
                                    {onRetryAgentDiscovery && (
                                        <Button
                                            isSecondary
                                            size="xsmall"
                                            type="button"
                                            disabled={agentDiscoveryLoading}
                                            onClick={onRetryAgentDiscovery}
                                        >
                                            {agentDiscoveryLoading ? 'Checking…' : 'Retry'}
                                        </Button>
                                    )}
                                </div>
                            ) : (
                                <Select
                                    id="nlp-agent-service"
                                    value={value.agent_service_id || null}
                                    placeholder={agentDiscoveryLoading
                                        ? 'Loading host agent services…'
                                        : agentOptions.length
                                            ? 'Choose a discovered service'
                                            : 'No services discovered'}
                                    disabled={agentOptions.length === 0 || Boolean(agentDiscoveryLoading)}
                                    options={agentOptions}
                                    onChange={(next) => {
                                        const selected = agentServices.find((service) => service.id === String(next));
                                        patch({
                                            agent_service_id: String(next),
                                            ...(value.label.trim() === '' && selected ? { label: selected.name } : {}),
                                        });
                                    }}
                                />
                            )}
                            {!showSavedMapping && savedMappingMissing && (
                                <p className="nlp:text-xs nlp:text-muted-foreground">
                                    This saved mapping is not currently advertised. It will be kept unless you choose another service.
                                </p>
                            )}
                        </Field>
                    ) : (
                        <Field label="Pterodactyl server" htmlFor="nlp-server">
                            <Select
                                id="nlp-server"
                                value={value.server_uuid || null}
                                placeholder={serverOptions.length ? 'Choose a server' : 'No servers available'}
                                disabled={serverOptions.length === 0}
                                options={serverOptions}
                                onChange={(next) => patch({ server_uuid: String(next) })}
                            />
                        </Field>
                    )}
                </div>
            </FormSection>

            <FormSection
                title="Presentation"
                description="Group related services and control their order on the Launchpad."
            >
                <div className="nlp:grid nlp:gap-4 nlp:sm:grid-cols-3">
                    <Field label="Group" htmlFor="nlp-group" hint="Services with the same group share a section.">
                        <Input
                            id="nlp-group"
                            value={value.group_label}
                            maxLength={100}
                            placeholder="Media"
                            onChange={(event) => patch({ group_label: event.target.value })}
                        />
                    </Field>

                    <Field label="Icon" htmlFor="nlp-icon" hint="A Lucide icon name, such as film or gamepad-2.">
                        <Input
                            id="nlp-icon"
                            value={value.icon}
                            maxLength={64}
                            placeholder="globe"
                            onChange={(event) => patch({ icon: event.target.value })}
                        />
                    </Field>

                    <Field label="Sort order" htmlFor="nlp-sort" hint="Lower numbers appear first.">
                        <Input
                            id="nlp-sort"
                            type="number"
                            min={0}
                            max={10000}
                            value={value.sort_order}
                            onChange={(event) => patch({ sort_order: event.target.value })}
                        />
                    </Field>
                </div>
            </FormSection>

            {link && (
                <FormSection
                    title="Health"
                    description="Health probes run from the Panel host. Leave the URL blank to disable monitoring."
                >
                    <div className="nlp:grid nlp:gap-4 nlp:sm:grid-cols-2">
                        <Field
                            label="Health URL"
                            htmlFor="nlp-health-url"
                            hint="Checked from the Panel host."
                        >
                            <Input
                                id="nlp-health-url"
                                type="url"
                                value={value.health_url}
                                placeholder="http://192.168.1.10:8096/health"
                                onChange={(event) => patch({ health_url: event.target.value })}
                            />
                        </Field>

                        <Field
                            label="Expected status"
                            htmlFor="nlp-health-status"
                            hint="Optional, such as 200. Other reachable responses are shown as degraded."
                        >
                            <Input
                                id="nlp-health-status"
                                type="number"
                                min={100}
                                max={599}
                                value={value.health_expected_status}
                                placeholder="200"
                                onChange={(event) => patch({ health_expected_status: event.target.value })}
                            />
                        </Field>

                        <div className="nlp:sm:col-span-2">
                            <Switch
                                checked={value.allow_private}
                                onChange={(checked) => patch({ allow_private: checked })}
                                label="Allow this health target on the private network"
                                description="The administrator's global private-target setting must also be enabled."
                            />
                        </div>
                    </div>
                </FormSection>
            )}

            {!pterodactyl && (
                <FormSection
                    title="API handoff"
                    description="Optional public endpoint and credentials used to generate copyable connection examples."
                >
                    <div className="nlp:grid nlp:gap-4 nlp:sm:grid-cols-2">
                        <div className="nlp:sm:col-span-2">
                            <Field
                                label={comfyUiMapping ? 'ComfyUI base URL' : 'Application API base URL'}
                                htmlFor="nlp-api-base-url"
                                hint={comfyUiMapping
                                    ? 'Optional public ComfyUI base URL. The service page shows handoff examples for /upload/image, /prompt, and /ws. Do not put credentials or a query string in the URL. API keys are stored separately and encrypted at rest.'
                                    : 'Optional public OpenAI-compatible base URL, such as a LiteLLM endpoint. Do not put credentials or a query string in the URL. API keys are stored separately and encrypted at rest.'}
                            >
                                <Input
                                    id="nlp-api-base-url"
                                    type="url"
                                    value={value.api_base_url}
                                    maxLength={2048}
                                    placeholder={comfyUiMapping ? 'https://comfy.example.com' : 'https://llm.example.com/v1'}
                                    onChange={(event) => patch({ api_base_url: event.target.value })}
                                />
                            </Field>
                        </div>

                        <div className="nlp:sm:col-span-2">
                            <Field
                                label="API authentication"
                                htmlFor="nlp-api-auth-mode"
                                hint="Controls the copy-ready handoff examples. Choose Cloudflare Access + Caddy Basic only when this endpoint uses both layers."
                            >
                                <Select
                                    id="nlp-api-auth-mode"
                                    value={value.api_auth_mode}
                                    options={[
                                        { value: 'none', label: 'Endpoint-specific / generic' },
                                        { value: 'cloudflare_access_caddy_basic', label: 'Cloudflare Access + Caddy Basic' },
                                    ]}
                                    onChange={(next) => patch({
                                        api_auth_mode: next === 'cloudflare_access_caddy_basic'
                                            ? 'cloudflare_access_caddy_basic'
                                            : 'none',
                                    })}
                                />
                            </Field>
                        </div>

                        <div className="nlp:sm:col-span-2">
                            <Field
                                label="API key"
                                htmlFor="nlp-api-key"
                                hint={editing && apiKeyMasked
                                    ? `A key is stored as ${apiKeyMasked}. Leave this blank to keep it, or enter a new key to replace it. Keys are encrypted at rest and are never returned after saving.`
                                    : 'Optional. The key is encrypted at rest and is never returned after saving.'}
                            >
                                <Input
                                    id="nlp-api-key"
                                    type="password"
                                    autoComplete="new-password"
                                    value={value.api_key}
                                    maxLength={4096}
                                    placeholder={editing && apiKeyMasked ? 'Leave blank to keep the stored key' : 'Optional API key'}
                                    onChange={(event) => patch({
                                        api_key: event.target.value,
                                        clear_api_key: false,
                                    })}
                                />
                            </Field>
                        </div>

                        {editing && apiKeyMasked && (
                            <div className="nlp:sm:col-span-2">
                                <Switch
                                    checked={value.clear_api_key}
                                    onChange={(checked) => patch({
                                        clear_api_key: checked,
                                        ...(checked ? { api_key: '' } : {}),
                                    })}
                                    label="Remove stored API key"
                                    description="Deletes the encrypted key from this service. Stored key values are never sent back to the browser."
                                />
                            </div>
                        )}
                    </div>
                </FormSection>
            )}

            <div className="nlp:sticky nlp:bottom-0 nlp:z-10 nlp:flex nlp:flex-wrap nlp:items-center nlp:justify-end nlp:gap-2 nlp:rounded-xl nlp:border nlp:border-border nlp:bg-card/95 nlp:p-3 nlp:backdrop-blur">
                {blockingWarning && <div className="nlp:w-full">{blockingWarning}</div>}
                <Button isSecondary type="button" onClick={onCancel} disabled={pending}>
                    Cancel
                </Button>
                <Button type="submit" isLoading={pending}>
                    {editing ? 'Save changes' : 'Add service'}
                </Button>
            </div>
        </form>
    );
}

function FormSection({
    title,
    description,
    children,
}: {
    title: string;
    description?: string;
    children: ReactNode;
}) {
    return (
        <section className="nlp:min-w-0 nlp:rounded-xl nlp:border nlp:border-border nlp:bg-card nlp:p-5 nlp:text-card-foreground">
            <h2 className="nlp:text-base nlp:font-semibold">{title}</h2>
            {description && <p className="nlp:mt-1 nlp:text-sm nlp:text-muted-foreground">{description}</p>}
            <div className="nlp:mt-4">{children}</div>
        </section>
    );
}

function Field({
    label,
    htmlFor,
    hint,
    children,
}: {
    label: string;
    htmlFor: string;
    hint?: string;
    children: ReactNode;
}) {
    return (
        <div className="nlp:grid nlp:gap-1.5">
            <label htmlFor={htmlFor} className="nlp:text-sm nlp:font-medium">
                {label}
            </label>
            {children}
            {hint && <p className="nlp:text-xs nlp:text-muted-foreground">{hint}</p>}
        </div>
    );
}
