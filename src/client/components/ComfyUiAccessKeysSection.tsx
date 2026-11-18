import { useState } from 'react';
import { Alert, Badge, Button, Dialog, Input } from '@pterodactyl/sdk';
import { KeyRound, Plus, Trash2 } from 'lucide-react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
    createAdminAccessKey,
    getAdminAccessKeys,
    revokeAdminAccessKey,
} from '../api';
import type { AccessKey, LaunchpadService } from '../types';
import { ExtensionSettingsLink } from './ExtensionSettingsLink';

const durationOptions = [
    { value: '', label: 'Never expires' },
    { value: '1d', label: '1 day' },
    { value: '7d', label: '7 days' },
    { value: '30d', label: '30 days' },
    { value: '90d', label: '90 days' },
    { value: '365d', label: '1 year' },
];

export function ComfyUiAccessKeysSection({ service }: { service: LaunchpadService }) {
    const queryClient = useQueryClient();
    const keys = useQuery({
        queryKey: ['nulaunchpad', 'access-keys', service.id],
        queryFn: () => getAdminAccessKeys(service.id),
        staleTime: 15_000,
    });
    const [createOpen, setCreateOpen] = useState(false);
    const [label, setLabel] = useState('');
    const [duration, setDuration] = useState('');
    const [createError, setCreateError] = useState<string | null>(null);
    const [createProviderIssue, setCreateProviderIssue] = useState<'missing' | 'unavailable' | null>(null);
    const [creating, setCreating] = useState(false);
    const [secret, setSecret] = useState<{
        clientId: string;
        credential: string;
        label: string;
    } | null>(null);
    const [secretConfirmed, setSecretConfirmed] = useState(false);
    const [revoking, setRevoking] = useState<AccessKey | null>(null);
    const [revokeError, setRevokeError] = useState<string | null>(null);
    const [revokePending, setRevokePending] = useState(false);

    const provider = keys.data?.provider;
    const ready = Boolean(provider?.ready);
    const authModeReady = service.api_auth_mode === 'cloudflare_access_caddy_basic';
    const createDisabled = !ready || !authModeReady || creating;

    const resetCreateForm = () => {
        setLabel('');
        setDuration('');
        setCreateError(null);
        setCreateProviderIssue(null);
    };

    const closeCreate = () => {
        if (!creating) {
            setCreateOpen(false);
            resetCreateForm();
        }
    };

    const createKey = async () => {
        setCreateError(null);
        setCreating(true);

        try {
            const response = await createAdminAccessKey(service.id, {
                label: label.trim(),
                duration: duration || null,
            });

            setSecret({
                clientId: response.credentials.client_id,
                credential: response.credentials.client_secret,
                label: response.access_key.label,
            });
            setSecretConfirmed(false);
            setCreateOpen(false);
            resetCreateForm();
            await queryClient.invalidateQueries({
                queryKey: ['nulaunchpad', 'access-keys', service.id],
            });
        } catch (error) {
            setCreateError(errorMessage(error));
            setCreateProviderIssue(providerIssue(error));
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
    };

    const revokeKey = async () => {
        if (!revoking) {
            return;
        }

        setRevokeError(null);
        setRevokePending(true);

        try {
            await revokeAdminAccessKey(service.id, revoking.id);
            setRevoking(null);
            await queryClient.invalidateQueries({
                queryKey: ['nulaunchpad', 'access-keys', service.id],
            });
        } catch (error) {
            setRevokeError(errorMessage(error));
        } finally {
            setRevokePending(false);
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
            ) : provider && !provider.ready ? (
                <AccessKeySetup configured={provider.configured} message={provider.message} />
            ) : null}

            {!authModeReady && (
                <Alert type="warning" title="Cloudflare Access auth is not enabled">
                    Access keys require the <strong>Cloudflare Access + Caddy Basic</strong> API
                    authentication mode. Set it in Manage links, then reopen Details. Existing
                    keys stay listed and can still be revoked.
                </Alert>
            )}

            <p className="nlp:mt-3 nlp:text-sm nlp:text-muted-foreground">
                These keys are Cloudflare Access service tokens scoped to the configured ComfyUI
                Access application. NuLaunchpad adds a non-identity policy for each token and
                returns the client secret once. Expired keys remain revocable and still block
                service mapping or deletion until revoked. The ComfyUI Caddy Basic credential
                remains a separate shared secret and is not stored or shown here.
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
                                    <Badge tone={accessKeyStatusTone(key.status)} variant="soft">
                                        {accessKeyStatusLabel(key.status)}
                                    </Badge>
                                </div>
                                <code className="nlp:mt-1 nlp:block nlp:break-all nlp:text-xs nlp:text-muted-foreground">
                                    {key.client_id || 'Client ID unavailable'}
                                </code>
                                <div className="nlp:mt-2 nlp:grid nlp:gap-1 nlp:text-xs nlp:text-muted-foreground nlp:sm:grid-cols-2">
                                    <span>Expires: {key.expires_at ? formatTimestamp(key.expires_at) : 'Never'}</span>
                                    <span>Created: {key.created_at ? formatTimestamp(key.created_at) : '—'}</span>
                                </div>
                            </div>
                            {key.status !== 'revoked' && (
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
                description="Create a Cloudflare Access service token for ComfyUI."
            >
                <div className="nlp:grid nlp:gap-4">
                    {createError && (
                        createProviderIssue ? (
                            <AccessKeySetup
                                configured={createProviderIssue === 'unavailable'}
                                message={createError}
                            />
                        ) : (
                            <Alert type="danger" title="Key creation failed">
                                {createError}
                            </Alert>
                        )
                    )}

                    <div className="nlp:grid nlp:gap-1.5">
                        <label htmlFor="nlp-comfy-key-label" className="nlp:text-sm nlp:font-medium">Name</label>
                        <Input
                            id="nlp-comfy-key-label"
                            value={label}
                            maxLength={100}
                            placeholder="ComfyUI client"
                            onChange={(event) => setLabel(event.target.value)}
                        />
                        <p className="nlp:text-xs nlp:text-muted-foreground">
                            Used in the service-token and policy names. A random suffix makes it unique.
                        </p>
                    </div>

                    <div className="nlp:grid nlp:gap-1.5">
                        <label htmlFor="nlp-comfy-key-duration" className="nlp:text-sm nlp:font-medium">Expiry</label>
                        <select
                            id="nlp-comfy-key-duration"
                            value={duration}
                            onChange={(event) => setDuration(event.target.value)}
                            className="nlp:h-9 nlp:rounded-md nlp:border nlp:border-border nlp:bg-background nlp:px-3 nlp:text-sm"
                        >
                            {durationOptions.map((option) => (
                                <option key={option.value} value={option.value}>{option.label}</option>
                            ))}
                        </select>
                    </div>

                    <p className="nlp:text-xs nlp:text-muted-foreground">
                        Cloudflare creates the token and adds a non-identity policy to the configured
                        ComfyUI Access application. The client secret is shown once. The ComfyUI
                        Caddy Basic credential is separate and still applies at the origin.
                    </p>
                </div>

                <Dialog.Footer>
                    <Button isSecondary type="button" onClick={closeCreate} disabled={creating}>Cancel</Button>
                    <Button
                        type="button"
                        isLoading={creating}
                        disabled={creating || label.trim() === ''}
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
                description="Copy the client secret now. It will not be shown again."
                preventExternalClose
                hideCloseIcon
            >
                <div className="nlp:grid nlp:gap-4">
                    <Alert type="warning" title="You will not see the client secret again">
                        NuLaunchpad does not store this secret. Store it in the client or a password
                        manager before closing.
                    </Alert>
                    {secret && (
                        <>
                            <div className="nlp:text-sm nlp:text-muted-foreground">{secret.label}</div>
                            <SecretRow label="Client ID" value={secret.clientId} />
                            <SecretRow label="Client secret" value={secret.credential} />
                        </>
                    )}
                    <p className="nlp:text-xs nlp:text-muted-foreground">
                        Send these as <code>CF-Access-Client-Id</code> and
                        {' '}<code>CF-Access-Client-Secret</code>. The existing ComfyUI Caddy Basic
                        credential is still required at the origin.
                    </p>
                    <label className="nlp:flex nlp:items-start nlp:gap-2 nlp:text-sm">
                        <input
                            type="checkbox"
                            className="nlp:mt-1"
                            checked={secretConfirmed}
                            onChange={(event) => setSecretConfirmed(event.target.checked)}
                        />
                        <span>I copied the client ID and client secret.</span>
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
                description="This immediately deletes the Cloudflare Access service token. Its policy is removed as best-effort cleanup and may remain if cleanup fails. This action cannot be undone."
            >
                <div className="nlp:grid nlp:gap-4">
                    {revokeError && <Alert type="danger" title="Revoke failed">{revokeError}</Alert>}
                    {revoking && (
                        <p className="nlp:text-sm">
                            Revoke <strong>{revoking.label}</strong>? Clients using it will be denied
                            at Cloudflare Access. The Caddy Basic credential is unchanged.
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

function AccessKeySetup({
    configured,
    message,
}: {
    configured: boolean;
    message: string | null;
}) {
    return (
        <Alert
            type="warning"
            title={configured ? 'Access-key provisioning unavailable' : 'Access-key provisioning needs setup'}
        >
            <p className="nlp:break-words">{message || 'Set the Cloudflare API credentials in NuLaunchpad Settings.'}</p>
            <ol className="nlp:mt-2 nlp:list-decimal nlp:space-y-1 nlp:pl-5">
                <li>
                    In Cloudflare Zero Trust, create an API token with
                    {' '}<strong>Access: Apps and Policies: Edit</strong> and
                    {' '}<strong>Access: Service Tokens: Edit</strong>.
                </li>
                <li className="nlp:break-words">
                    Open <ExtensionSettingsLink /> and save
                    {' '}<code className="nlp:break-all">cloudflare_api_token</code>,
                    {' '}<code className="nlp:break-all">cloudflare_account_id</code>, and
                    {' '}<code className="nlp:break-all">cloudflare_access_app_id</code>.
                    Then reopen Details or reload this page.
                </li>
            </ol>
        </Alert>
    );
}

function SecretRow({ label, value }: { label: string; value: string }) {
    const [copied, setCopied] = useState(false);
    const [failed, setFailed] = useState(false);

    const copy = async () => {
        try {
            await copyText(value);
            setCopied(true);
            setFailed(false);
        } catch {
            setFailed(true);
        }
    };

    return (
        <div className="nlp:grid nlp:gap-1.5">
            <span className="nlp:text-sm nlp:font-medium">{label}</span>
            <div className="nlp:flex nlp:flex-wrap nlp:items-center nlp:gap-2">
                <Input
                    readOnly
                    value={value}
                    aria-label={label}
                    className="nlp:min-w-0 nlp:flex-1 nlp:font-mono"
                />
                <Button
                    isSecondary
                    type="button"
                    aria-label={`Copy ${label}`}
                    onClick={() => void copy()}
                >
                    {copied ? 'Copied' : failed ? 'Copy failed' : 'Copy'}
                </Button>
            </div>
        </div>
    );
}

function accessKeyErrorCode(error: unknown): unknown {
    if (typeof error !== 'object' || error === null) {
        return null;
    }

    const candidate = error as { response?: { data?: { error?: { code?: unknown } } } };

    return candidate.response?.data?.error?.code ?? null;
}

function providerIssue(error: unknown): 'missing' | 'unavailable' | null {
    const code = accessKeyErrorCode(error);

    if (code === 'access_provider_not_configured') {
        return 'missing';
    }

    return code === 'access_provider_unavailable' || code === 'access_provider_forbidden'
        ? 'unavailable'
        : null;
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

    return 'The access-key request failed.';
}

function accessKeyStatusLabel(status: AccessKey['status']): string {
    return status === 'expired' ? 'Expired' : status === 'revoked' ? 'Revoked' : 'Active';
}

function accessKeyStatusTone(status: AccessKey['status']): 'success' | 'warning' | 'neutral' {
    return status === 'expired' ? 'warning' : status === 'revoked' ? 'neutral' : 'success';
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
