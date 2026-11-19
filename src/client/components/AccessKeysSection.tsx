import { useState } from 'react';
import { Alert, Badge, Button, Dialog, Input } from '@pterodactyl/sdk';
import { KeyRound, Plus, Trash2 } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
    createAdminLiteLlmKey,
    getAdminLiteLlmKeys,
    revokeAdminLiteLlmKey,
} from '../api';
import type { LaunchpadService, LiteLlmAccessKey } from '../types';
import { ExtensionSettingsLink } from './ExtensionSettingsLink';

const scopedManagementKeyRecipe = `POST /key/generate
Authorization: Bearer <temporary Management key>
Content-Type: application/json

{
  "key_alias": "nulaunchpad-management",
  "user_id": "<proxy-admin-user-id>",
  "allowed_routes": ["/key/list", "/key/generate", "/key/delete", "/model/info"]
}`;

const durationOptions = [
    { value: '', label: 'Never expires' },
    { value: '1d', label: '1 day' },
    { value: '7d', label: '7 days' },
    { value: '30d', label: '30 days' },
    { value: '90d', label: '90 days' },
];

export function AccessKeysSection({
    service,
    models,
    adminUrl,
}: {
    service: LaunchpadService;
    models: string[];
    adminUrl?: string | null;
}) {
    const queryClient = useQueryClient();
    const keys = useQuery({
        queryKey: ['nulaunchpad', 'litellm-keys', service.id],
        queryFn: () => getAdminLiteLlmKeys(service.id),
        staleTime: 15_000,
    });
    const [createOpen, setCreateOpen] = useState(false);
    const [label, setLabel] = useState('');
    const [selectedModels, setSelectedModels] = useState<string[]>([]);
    const [duration, setDuration] = useState('');
    const [budget, setBudget] = useState('');
    const [createError, setCreateError] = useState<string | null>(null);
    const [createSetupIssue, setCreateSetupIssue] = useState(false);
    const [creating, setCreating] = useState(false);
    const [secret, setSecret] = useState<{ key: string; alias: string; label: string } | null>(null);
    const [secretConfirmed, setSecretConfirmed] = useState(false);
    const [copyResult, setCopyResult] = useState<'idle' | 'copied' | 'error'>('idle');
    const [revoking, setRevoking] = useState<LiteLlmAccessKey | null>(null);
    const [revokeError, setRevokeError] = useState<string | null>(null);
    const [revokePending, setRevokePending] = useState(false);

    const management = keys.data?.management;
    const ready = Boolean(management?.ready);
    const createDisabled = !ready || models.length === 0 || creating;

    const resetCreateForm = () => {
        setLabel('');
        setSelectedModels([]);
        setDuration('');
        setBudget('');
        setCreateError(null);
        setCreateSetupIssue(false);
    };

    const closeCreate = () => {
        if (!creating) {
            setCreateOpen(false);
            resetCreateForm();
        }
    };

    const toggleModel = (model: string) => {
        setSelectedModels((current) => current.includes(model)
            ? current.filter((item) => item !== model)
            : [...current, model]);
    };

    const createKey = async () => {
        setCreateError(null);
        setCreating(true);

        try {
            const response = await createAdminLiteLlmKey(service.id, {
                label: label.trim(),
                models: selectedModels,
                duration: duration || null,
                max_budget: budget === '' ? null : Number(budget),
            });

            setSecret({
                key: response.key,
                alias: response.access_key.alias,
                label: response.access_key.label,
            });
            setSecretConfirmed(false);
            setCopyResult('idle');
            setCreateOpen(false);
            resetCreateForm();
            await queryClient.invalidateQueries({
                queryKey: ['nulaunchpad', 'litellm-keys', service.id],
            });
        } catch (error) {
            setCreateError(errorMessage(error));
            setCreateSetupIssue(isKeyManagementError(error));
        } finally {
            setCreating(false);
        }
    };

    const closeSecret = () => {
        if (!secretConfirmed) {
            return;
        }

        setSecret(null);
        setSecretConfirmed(false);
        setCopyResult('idle');
    };

    const revokeKey = async () => {
        if (!revoking) {
            return;
        }

        setRevokeError(null);
        setRevokePending(true);

        try {
            await revokeAdminLiteLlmKey(service.id, revoking.alias);
            setRevoking(null);
            await queryClient.invalidateQueries({
                queryKey: ['nulaunchpad', 'litellm-keys', service.id],
            });
        } catch (error) {
            setRevokeError(errorMessage(error));
        } finally {
            setRevokePending(false);
        }
    };

    const copySecret = async () => {
        if (!secret) {
            return;
        }

        try {
            await copyText(secret.key);
            setCopyResult('copied');
        } catch {
            setCopyResult('error');
        }
    };

    return (
        <section className="nlp:min-w-0 nlp:max-w-full nlp:rounded-lg nlp:border nlp:border-border nlp:p-4">
            <div className="nlp:flex nlp:flex-wrap nlp:items-center nlp:justify-between nlp:gap-3">
                <div className="nlp:flex nlp:items-center nlp:gap-2">
                    <KeyRound className="nlp:size-4 nlp:text-muted-foreground" aria-hidden />
                    <h3 className="nlp:text-sm nlp:font-semibold">Access keys</h3>
                </div>
                <Button
                    size="xsmall"
                    type="button"
                    disabled={createDisabled}
                    onClick={() => {
                        setCreateError(null);
                        setCreateOpen(true);
                    }}
                >
                    <Plus className="nlp:size-3.5" aria-hidden />
                    Create key
                </Button>
            </div>

            {keys.error ? (
                <Alert type="danger" title="Access keys are unavailable">
                    {errorMessage(keys.error)}
                </Alert>
            ) : keys.isLoading && !keys.data ? (
                <p className="nlp:mt-3 nlp:text-sm nlp:text-muted-foreground">Reading access keys…</p>
            ) : management && !management.ready ? (
                <KeyManagementSetup
                    configured={management.configured}
                    message={management.message}
                    adminUrl={adminUrl}
                />
            ) : null}

            {!keys.isLoading && models.length === 0 && (
                <p className="nlp:mt-3 nlp:text-xs nlp:text-muted-foreground">
                    Model aliases are unavailable, so new keys cannot be created yet. Check the gateway details above.
                </p>
            )}

            <p className="nlp:mt-3 nlp:text-sm nlp:text-muted-foreground">
                Keys created here use LiteLLM's <code>llm_api</code> route preset and are scoped to
                the selected models. They cannot call management routes such as
                {' '}<code>/key/generate</code> or <code>/key/delete</code>. The secret is shown once
                and is never stored by NuLaunchpad.
            </p>

            {keys.data && keys.data.keys.length === 0 ? (
                <p className="nlp:mt-3 nlp:text-sm nlp:text-muted-foreground">
                    No access keys created by NuLaunchpad yet.
                </p>
            ) : keys.data && keys.data.keys.length > 0 ? (
                <div className="nlp:mt-3 nlp:divide-y nlp:divide-border nlp:rounded-md nlp:border nlp:border-border">
                    {keys.data.keys.map((key) => (
                        <div key={key.id} className="nlp:flex nlp:flex-wrap nlp:items-start nlp:justify-between nlp:gap-3 nlp:p-3">
                            <div className="nlp:min-w-0">
                                <div className="nlp:flex nlp:flex-wrap nlp:items-center nlp:gap-2">
                                    <span className="nlp:text-sm nlp:font-medium">{key.label}</span>
                                    <Badge tone={key.status === 'active' ? 'success' : 'neutral'} variant="soft">
                                        {key.status === 'active' ? 'Active' : 'Revoked'}
                                    </Badge>
                                </div>
                                <code className="nlp:mt-1 nlp:block nlp:break-all nlp:text-xs nlp:text-muted-foreground">
                                    {key.alias}
                                </code>
                                <div className="nlp:mt-2 nlp:grid nlp:gap-1 nlp:text-xs nlp:text-muted-foreground nlp:sm:grid-cols-2">
                                    <span>Models: {key.models.length ? key.models.join(', ') : '—'}</span>
                                    <span>Expires: {key.expires_at ? formatTimestamp(key.expires_at) : 'Never'}</span>
                                    <span>Created: {key.created_at ? formatTimestamp(key.created_at) : '—'}</span>
                                    {key.max_budget !== null && <span>Budget: ${key.max_budget}</span>}
                                </div>
                            </div>
                            {key.status === 'active' && (
                                <Button
                                    isSecondary
                                    size="xsmall"
                                    type="button"
                                    aria-label={`Revoke ${key.label}`}
                                    onClick={() => {
                                        setRevokeError(null);
                                        setRevoking(key);
                                    }}
                                >
                                    <Trash2 className="nlp:size-3.5" aria-hidden />
                                    Revoke
                                </Button>
                            )}
                        </div>
                    ))}
                </div>
            ) : null}

            <Dialog
                open={createOpen}
                onClose={closeCreate}
                title="Create access key"
                description="Create a LiteLLM virtual key with a restricted model scope."
            >
                <div className="nlp:grid nlp:gap-4">
                    {createError && (
                        createSetupIssue ? (
                            <KeyManagementSetup
                                configured
                                message={createError}
                                adminUrl={adminUrl}
                            />
                        ) : (
                            <Alert type="danger" title="Key creation failed">
                                {createError}
                            </Alert>
                        )
                    )}

                    <div className="nlp:grid nlp:gap-1.5">
                        <label htmlFor="nlp-key-label" className="nlp:text-sm nlp:font-medium">Name</label>
                        <Input
                            id="nlp-key-label"
                            value={label}
                            maxLength={64}
                            placeholder="Local chat"
                            onChange={(event) => setLabel(event.target.value)}
                        />
                        <p className="nlp:text-xs nlp:text-muted-foreground">
                            Used in the key alias and shown in this list. A random suffix makes it unique.
                        </p>
                    </div>

                    <fieldset className="nlp:grid nlp:gap-2">
                        <legend className="nlp:text-sm nlp:font-medium">Allowed models</legend>
                        <div className="nlp:max-h-40 nlp:overflow-y-auto nlp:rounded-md nlp:border nlp:border-border nlp:p-3">
                            {models.length === 0 ? (
                                <p className="nlp:text-sm nlp:text-muted-foreground">No model aliases available.</p>
                            ) : models.map((model) => (
                                <label key={model} className="nlp:flex nlp:items-center nlp:gap-2 nlp:py-1 nlp:text-sm">
                                    <input
                                        type="checkbox"
                                        checked={selectedModels.includes(model)}
                                        onChange={() => toggleModel(model)}
                                    />
                                    <code className="nlp:text-xs">{model}</code>
                                </label>
                            ))}
                        </div>
                    </fieldset>

                    <div className="nlp:grid nlp:gap-4 nlp:sm:grid-cols-2">
                        <div className="nlp:grid nlp:gap-1.5">
                            <label htmlFor="nlp-key-duration" className="nlp:text-sm nlp:font-medium">Expiry</label>
                            <select
                                id="nlp-key-duration"
                                value={duration}
                                onChange={(event) => setDuration(event.target.value)}
                                className="nlp:h-9 nlp:rounded-md nlp:border nlp:border-border nlp:bg-background nlp:px-3 nlp:text-sm"
                            >
                                {durationOptions.map((option) => (
                                    <option key={option.value} value={option.value}>{option.label}</option>
                                ))}
                            </select>
                        </div>
                        <div className="nlp:grid nlp:gap-1.5">
                            <label htmlFor="nlp-key-budget" className="nlp:text-sm nlp:font-medium">Budget (USD)</label>
                            <Input
                                id="nlp-key-budget"
                                type="number"
                                min={0}
                                step="0.01"
                                placeholder="No budget limit"
                                value={budget}
                                onChange={(event) => setBudget(event.target.value)}
                            />
                        </div>
                    </div>
                </div>

                <Dialog.Footer>
                    <Button isSecondary type="button" onClick={closeCreate} disabled={creating}>Cancel</Button>
                    <Button
                        type="button"
                        isLoading={creating}
                        disabled={creating || label.trim() === '' || selectedModels.length === 0}
                        onClick={() => void createKey()}
                    >
                        Create access key
                    </Button>
                </Dialog.Footer>
            </Dialog>

            <Dialog
                open={Boolean(secret)}
                onClose={closeSecret}
                title="Access key created"
                description="Copy this secret now. It will not be shown again."
                preventExternalClose
                hideCloseIcon
            >
                <div className="nlp:grid nlp:gap-4">
                    <Alert type="warning" title="You will not see this key again">
                        NuLaunchpad does not store this secret. Store it in your client or password manager before closing.
                    </Alert>
                    {secret && (
                        <>
                            <div className="nlp:text-sm nlp:text-muted-foreground">
                                {secret.label} · <code>{secret.alias}</code>
                            </div>
                            <div className="nlp:flex nlp:flex-wrap nlp:items-center nlp:gap-2">
                                <Input
                                    readOnly
                                    value={secret.key}
                                    aria-label="New access key"
                                    className="nlp:min-w-0 nlp:flex-1 nlp:font-mono"
                                />
                                <Button isSecondary type="button" onClick={() => void copySecret()}>
                                    {copyResult === 'copied' ? 'Copied' : copyResult === 'error' ? 'Copy failed' : 'Copy'}
                                </Button>
                            </div>
                        </>
                    )}
                    <label className="nlp:flex nlp:items-start nlp:gap-2 nlp:text-sm">
                        <input
                            type="checkbox"
                            className="nlp:mt-1"
                            checked={secretConfirmed}
                            onChange={(event) => setSecretConfirmed(event.target.checked)}
                        />
                        <span>I copied this key.</span>
                    </label>
                </div>
                <Dialog.Footer>
                    <Button type="button" onClick={closeSecret} disabled={!secretConfirmed}>
                        Done
                    </Button>
                </Dialog.Footer>
            </Dialog>

            <Dialog
                open={Boolean(revoking)}
                onClose={() => {
                    if (!revokePending) {
                        setRevoking(null);
                        setRevokeError(null);
                    }
                }}
                title="Revoke access key?"
                description="This immediately invalidates the key in LiteLLM. This action cannot be undone."
            >
                <div className="nlp:grid nlp:gap-4">
                    {revokeError && <Alert type="danger" title="Revoke failed">{revokeError}</Alert>}
                    {revoking && (
                        <p className="nlp:text-sm">
                            Revoke <strong>{revoking.label}</strong> (<code>{revoking.alias}</code>)? Clients using it will receive 401 responses.
                        </p>
                    )}
                </div>
                <Dialog.Footer>
                    <Button
                        isSecondary
                        type="button"
                        disabled={revokePending}
                        onClick={() => {
                            setRevoking(null);
                            setRevokeError(null);
                        }}
                    >
                        Cancel
                    </Button>
                    <Button
                        color="red"
                        type="button"
                        isLoading={revokePending}
                        disabled={revokePending}
                        onClick={() => void revokeKey()}
                    >
                        Revoke key
                    </Button>
                </Dialog.Footer>
            </Dialog>
        </section>
    );
}

function KeyManagementSetup({
    configured,
    message,
    adminUrl,
}: {
    configured: boolean;
    message: string | null;
    adminUrl?: string | null;
}) {
    return (
        <Alert
            type="warning"
            title={configured ? 'Key management unavailable' : 'Key management needs setup'}
        >
            <p className="nlp:break-words">{message || 'Set up the LiteLLM management key in NuLaunchpad Settings.'}</p>
            <p className="nlp:mt-2 nlp:font-medium">
                A Management-type key is supported as the broad fallback; it carries LiteLLM's full
                management route set. The scoped alternative below is narrower.
            </p>
            <ol className="nlp:mt-2 nlp:list-decimal nlp:space-y-1 nlp:pl-5">
                <li>
                    {adminUrl ? (
                        <>
                            Open the{' '}
                            <a
                                href={adminUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="nlp:font-medium nlp:text-accent-foreground nlp:underline nlp:underline-offset-4"
                            >
                                LiteLLM Admin UI
                            </a>
                            .
                        </>
                    ) : 'Open the LiteLLM Admin UI.'}
                </li>
                <li>
                    Create a key owned by a <strong>proxy_admin</strong> user under
                    {' '}<strong>Virtual Keys → Create New Key</strong>. Choose the
                    {' '}<strong>Management</strong> key type.
                </li>
                <li className="nlp:break-words">
                    Open <ExtensionSettingsLink /> and save the key as
                    {' '}<code className="nlp:break-all nlp:rounded nlp:bg-sunken/60 nlp:px-1">litellm_management_key</code>,
                    then reopen Details or reload this page.
                </li>
            </ol>
            <details className="nlp:mt-3 nlp:rounded-md nlp:border nlp:border-border nlp:bg-sunken/40 nlp:p-3">
                <summary className="nlp:cursor-pointer nlp:text-xs nlp:font-medium">
                    Scoped alternative via API
                </summary>
                <p className="nlp:mt-2 nlp:text-xs">
                    The Admin UI has no <code>allowed_routes</code> field. A Management-type key is
                    the easy fallback and carries the full management route set. For a key limited
                    to the four routes NuLaunchpad calls, mint it through the API and omit
                    {' '}<code>key_type</code>: sending <code>key_type: management</code> replaces your
                    route list with LiteLLM's full management preset.
                </p>
                <pre className="nlp:mt-2 nlp:min-w-0 nlp:max-w-full nlp:overflow-x-auto nlp:rounded nlp:bg-background nlp:p-2 nlp:text-[11px] nlp:leading-relaxed">
                    <code>{scopedManagementKeyRecipe}</code>
                </pre>
                <p className="nlp:mt-2 nlp:text-xs">
                    Use a temporary Management key as the Bearer credential to mint this key, then
                    revoke that temporary key. Save the new key as the NuLaunchpad management key.
                </p>
            </details>
            <p className="nlp:mt-2 nlp:text-xs">
                Do not use the LiteLLM master key. The management key is encrypted at rest and is
                never shown in this browser or in API responses.
            </p>
        </Alert>
    );
}

function isKeyManagementError(error: unknown): boolean {
    if (typeof error !== 'object' || error === null) {
        return false;
    }

    const candidate = error as { response?: { data?: { error?: { code?: unknown } } } };
    const code = candidate.response?.data?.error?.code;

    return code === 'key_management_forbidden' || code === 'key_management_unavailable';
}

function errorMessage(error: unknown): string {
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

    return 'The key-management request failed.';
}

function formatTimestamp(value: string): string {
    const date = new Date(value);

    return Number.isNaN(date.getTime()) ? value : date.toLocaleString();
}

async function copyText(value: string): Promise<void> {
    if (!navigator.clipboard?.writeText) {
        throw new Error('Clipboard access is unavailable.');
    }

    await navigator.clipboard.writeText(value);
}
