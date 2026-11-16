import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
    Alert,
    Button,
    Card,
    Dialog,
    PageContentBlock,
    PageHeading,
    Spinner,
    httpErrorToHuman,
    toast,
} from '@pterodactyl/sdk';
import { Bot, Link2, Pencil, Server as ServerIcon, Trash2 } from 'lucide-react';
import {
    createAdminService,
    deleteAdminService,
    getAdminServices,
    getAgentDiscovery,
    getServers,
    updateAdminService,
} from '../api';
import { ServiceForm } from '../components/ServiceForm';
import {
    emptyServiceInput,
    serviceInput,
    toAdminPayload,
    validateServiceInput,
} from '../logic';
import type { AdminService, ServiceInput } from '../types';

export default function AdminLinksScreen() {
    const queryClient = useQueryClient();
    const [editingId, setEditingId] = useState<number | null>(null);
    const [input, setInput] = useState<ServiceInput>(emptyServiceInput);
    const [errors, setErrors] = useState<string[]>([]);
    const [deleteTarget, setDeleteTarget] = useState<AdminService | null>(null);

    const catalog = useQuery({
        queryKey: ['nulaunchpad', 'admin-services'],
        queryFn: getAdminServices,
        staleTime: 15_000,
    });

    const servers = useQuery({
        queryKey: ['nulaunchpad', 'admin-servers'],
        queryFn: () => getServers(true),
        staleTime: 30_000,
    });

    const agentDiscovery = useQuery({
        queryKey: ['nulaunchpad', 'agent-discovery'],
        queryFn: getAgentDiscovery,
        enabled: input.kind === 'agent',
        retry: false,
        staleTime: 30_000,
    });

    const save = useMutation({
        mutationFn: async () => {
            const payload = toAdminPayload(input);

            if (editingId === null) {
                await createAdminService(payload);
            } else {
                await updateAdminService(editingId, payload);
            }
        },
        onSuccess: () => {
            toast.success(editingId === null ? 'Service added.' : 'Service updated.');
            setInput(emptyServiceInput());
            setEditingId(null);
            setErrors([]);
            void queryClient.invalidateQueries({ queryKey: ['nulaunchpad', 'admin-services'] });
            void queryClient.invalidateQueries({ queryKey: ['nulaunchpad', 'catalog'] });
            void queryClient.invalidateQueries({ queryKey: ['nulaunchpad', 'health'] });
        },
        onError: (error) => {
            setErrors([httpErrorToHuman(error)]);
            toast.error(httpErrorToHuman(error));
        },
    });

    const remove = useMutation({
        mutationFn: (id: number) => deleteAdminService(id),
        onSuccess: () => {
            toast.success('Service removed.');
            setDeleteTarget(null);
            void queryClient.invalidateQueries({ queryKey: ['nulaunchpad', 'admin-services'] });
            void queryClient.invalidateQueries({ queryKey: ['nulaunchpad', 'catalog'] });
            void queryClient.invalidateQueries({ queryKey: ['nulaunchpad', 'health'] });
        },
        onError: (error) => toast.error(httpErrorToHuman(error)),
    });

    const submit = () => {
        const nextErrors = validateServiceInput(input);

        if (nextErrors.length > 0) {
            setErrors(nextErrors);
            return;
        }

        setErrors([]);
        save.mutate();
    };

    const edit = (service: AdminService) => {
        setEditingId(service.id);
        setInput(serviceInput(service));
        setErrors([]);
        window.scrollTo({ top: 0, behavior: 'smooth' });
    };

    const cancel = () => {
        setEditingId(null);
        setInput(emptyServiceInput());
        setErrors([]);
    };

    return (
        <PageContentBlock title="Launchpad links">
            <PageHeading
                title="Launchpad links"
                description="Curate links, Pterodactyl servers, and host agent services. Agent health and, for root administrators with control enabled, allowlisted LaunchAgent start/stop are handled through the private macOS agent."
            />

            {catalog.error && (
                <Alert type="danger" title="The catalog could not be loaded.">
                    {httpErrorToHuman(catalog.error)}
                </Alert>
            )}

            {servers.error && (
                <Alert type="warning" title="The server list could not be loaded.">
                    {httpErrorToHuman(servers.error)} Existing Pterodactyl entries can still be edited.
                </Alert>
            )}

            <div className="nlp:grid nlp:gap-6 nlp:xl:grid-cols-[minmax(0,1.05fr)_minmax(0,0.95fr)]">
                <ServiceForm
                    value={input}
                    servers={servers.data?.data ?? []}
                    agentServices={agentDiscovery.data?.services ?? []}
                    agentDiscoveryError={agentDiscovery.isError ? httpErrorToHuman(agentDiscovery.error) : undefined}
                    errors={errors}
                    pending={save.isPending}
                    editing={editingId !== null}
                    onChange={setInput}
                    onSubmit={submit}
                    onCancel={cancel}
                />

                <Card title="Configured services">
                    {catalog.isLoading ? (
                        <Spinner centered />
                    ) : catalog.data?.services.length ? (
                        <div className="nlp:grid nlp:gap-3">
                            {catalog.data.services.map((service) => (
                                <div
                                    key={service.id}
                                    className="nlp:flex nlp:items-start nlp:justify-between nlp:gap-3 nlp:rounded-lg nlp:border nlp:border-border nlp:p-3"
                                >
                                    <div className="nlp:flex nlp:min-w-0 nlp:items-start nlp:gap-3">
                                        <span className="nlp:mt-0.5 nlp:text-muted-foreground">
                                            {service.kind === 'link' ? (
                                                <Link2 className="nlp:size-4" aria-hidden />
                                            ) : service.kind === 'agent' ? (
                                                <Bot className="nlp:size-4" aria-hidden />
                                            ) : (
                                                <ServerIcon className="nlp:size-4" aria-hidden />
                                            )}
                                        </span>
                                        <div className="nlp:min-w-0">
                                            <div className="nlp:truncate nlp:text-sm nlp:font-medium">
                                                {service.label}
                                                {!service.is_visible && (
                                                    <span className="nlp:ml-2 nlp:text-xs nlp:font-normal nlp:text-muted-foreground">
                                                        hidden
                                                    </span>
                                                )}
                                            </div>
                                            <div className="nlp:mt-0.5 nlp:truncate nlp:text-xs nlp:text-muted-foreground">
                                                {service.kind === 'link'
                                                    ? service.url
                                                    : service.kind === 'agent'
                                                        ? `Host agent · ${service.agent_service_id || 'not mapped'}`
                                                        : servers.data?.data.find(
                                                            (server) => server.attributes.uuid === service.server_uuid
                                                        )?.attributes.name || service.server_uuid}
                                            </div>
                                            <div className="nlp:mt-1 nlp:text-xs nlp:text-muted-foreground">
                                                {service.group_label || 'Services'} · sort {service.sort_order}
                                                {service.health_url ? ' · health monitored' : ''}
                                                {service.kind === 'agent' ? ' · host agent' : ''}
                                            </div>
                                        </div>
                                    </div>
                                    <div className="nlp:flex nlp:shrink-0 nlp:items-center nlp:gap-1">
                                        <Button
                                            isSecondary
                                            size="xsmall"
                                            onClick={() => edit(service)}
                                            aria-label={`Edit ${service.label}`}
                                        >
                                            <Pencil className="nlp:size-3.5" aria-hidden />
                                        </Button>
                                        <Button
                                            isSecondary
                                            size="xsmall"
                                            onClick={() => setDeleteTarget(service)}
                                            aria-label={`Delete ${service.label}`}
                                        >
                                            <Trash2 className="nlp:size-3.5" aria-hidden />
                                        </Button>
                                    </div>
                                </div>
                            ))}
                        </div>
                    ) : (
                        <p className="nlp:py-8 nlp:text-center nlp:text-sm nlp:text-muted-foreground">
                            No services yet. Add a link, Pterodactyl server, or host agent service on the left.
                        </p>
                    )}
                </Card>
            </div>

            <Dialog.Confirm
                open={deleteTarget !== null}
                onClose={() => setDeleteTarget(null)}
                title="Remove this service?"
                confirm="Remove"
                pending={remove.isPending}
                onConfirmed={() => {
                    if (deleteTarget) {
                        remove.mutate(deleteTarget.id);
                    }
                }}
            >
                {deleteTarget?.label} will be removed from the Launchpad. This does not change the
                {deleteTarget?.kind === 'pterodactyl'
                    ? ' Pterodactyl server'
                    : deleteTarget?.kind === 'agent'
                        ? ' host agent service'
                        : ' linked service'} itself.
            </Dialog.Confirm>
        </PageContentBlock>
    );
}
