import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
    Alert,
    PageContentBlock,
    PageHeading,
    PanelLink,
    Spinner,
    httpErrorToHuman,
    toast,
    usePanelNavigate,
} from '@pterodactyl/sdk';
import {
    createAdminService,
    getAdminServices,
    getAgentDiscovery,
    getServers,
    updateAdminService,
} from '../api';
import { ExtensionSettingsLink } from '../components/ExtensionSettingsLink';
import { ServiceForm } from '../components/ServiceForm';
import { ServiceKeyConflicts } from '../components/ServiceKeyConflicts';
import { ServiceNotFound } from '../components/service/ServicePageHeader';
import {
    activeAccessKeysMessage,
    emptyServiceInput,
    serviceInput,
    toAdminPayload,
    validateServiceInput,
} from '../logic';
import { serviceIdFromParam, type ExtensionScreenData } from '../routing';
import type { AdminCatalog, ServiceInput } from '../types';

export default function AdminServiceEditorScreen({ data }: { data?: ExtensionScreenData }) {
    const raw = data?.params?.service ?? '';
    const isNew = raw === 'new';
    const serviceId = isNew ? null : serviceIdFromParam(raw);
    const navigate = usePanelNavigate();
    const queryClient = useQueryClient();
    const [input, setInput] = useState<ServiceInput>(emptyServiceInput);
    const [initializedFor, setInitializedFor] = useState<string | null>(null);
    const [errors, setErrors] = useState<string[]>([]);
    const [errorTitle, setErrorTitle] = useState('Check these fields');

    const catalog = useQuery({
        queryKey: ['nulaunchpad', 'admin-services'],
        queryFn: getAdminServices,
        enabled: !isNew,
        staleTime: 15_000,
    });
    const servers = useQuery({
        queryKey: ['nulaunchpad', 'admin-servers'],
        queryFn: () => getServers(true),
        enabled: input.kind === 'pterodactyl',
        staleTime: 30_000,
    });
    const editingService = serviceId === null
        ? null
        : catalog.data?.services.find((service) => service.id === serviceId) ?? null;

    useEffect(() => {
        const target = isNew ? 'new' : editingService ? String(editingService.id) : null;
        if (target === null || initializedFor === target) {
            return;
        }

        setInput(isNew ? emptyServiceInput() : serviceInput(editingService!));
        setInitializedFor(target);
    }, [editingService, initializedFor, isNew]);

    const currentAgentMapping = editingService?.kind === 'agent'
        ? editingService.agent_service_id ?? null
        : null;
    const nextAgentMapping = input.kind === 'agent'
        ? input.agent_service_id.trim() || null
        : null;
    const mappingChanged = editingService !== null
        && initializedFor === String(editingService.id)
        && (input.kind !== editingService.kind || nextAgentMapping !== currentAgentMapping);
    const blockingWarning = editingService && mappingChanged
        ? <ServiceKeyConflicts service={editingService} action="remap" />
        : null;

    const agentDiscovery = useQuery({
        queryKey: ['nulaunchpad', 'agent-discovery'],
        queryFn: getAgentDiscovery,
        enabled: input.kind === 'agent',
        retry: false,
        staleTime: 10_000,
    });

    const save = useMutation({
        mutationFn: async () => {
            const payload = toAdminPayload(input);

            return isNew
                ? createAdminService(payload)
                : updateAdminService(serviceId!, payload);
        },
        onSuccess: (saved) => {
            toast.success(isNew ? 'Service added.' : 'Service updated.');
            setErrors([]);
            queryClient.setQueryData<AdminCatalog>(['nulaunchpad', 'admin-services'], (current) => {
                const services = (current?.services ?? [])
                    .filter((service) => service.id !== saved.id);
                services.push(saved);
                services.sort((left, right) => left.sort_order - right.sort_order
                    || left.label.localeCompare(right.label));

                return { services };
            });
            void queryClient.invalidateQueries({ queryKey: ['nulaunchpad', 'admin-services'] });
            void queryClient.invalidateQueries({ queryKey: ['nulaunchpad', 'catalog'] });
            void queryClient.invalidateQueries({ queryKey: ['nulaunchpad', 'health'] });
            void queryClient.invalidateQueries({ queryKey: ['nulaunchpad', 'agent-runtime'] });

            void navigate({
                extension: 'nulaunchpad',
                screen: 'admin-service',
                params: { service: String(saved.id) },
            });
        },
        onError: (error) => {
            const conflict = activeAccessKeysMessage(error);
            const message = conflict ?? httpErrorToHuman(error);

            setErrorTitle(conflict ? 'Revoke keys first' : 'Unable to save service');
            setErrors([message]);
            toast.error(message);
        },
    });

    const submit = () => {
        const nextErrors = validateServiceInput(input);

        if (nextErrors.length > 0) {
            setErrorTitle('Check these fields');
            setErrors(nextErrors);
            return;
        }

        setErrors([]);
        setErrorTitle('Check these fields');
        save.mutate();
    };

    const cancel = () => {
        if (isNew) {
            void navigate({ extension: 'nulaunchpad', screen: 'admin-links' });
            return;
        }

        void navigate({
            extension: 'nulaunchpad',
            screen: 'admin-service',
            params: { service: String(serviceId) },
        });
    };

    if (!isNew && serviceId === null) {
        return (
            <ServiceNotFound
                backTo={{ extension: 'nulaunchpad', screen: 'admin-links' }}
                backLabel="Launchpad services"
                title="Invalid service editor link"
            />
        );
    }

    if (!isNew && catalog.isPending && !catalog.data) {
        return (
            <div className="nlp:py-12">
                <Spinner centered size="large" />
            </div>
        );
    }

    if (!isNew && !editingService) {
        return (
            <ServiceNotFound
                backTo={{ extension: 'nulaunchpad', screen: 'admin-links' }}
                backLabel="Launchpad services"
                title={catalog.error ? 'Service catalog unavailable' : 'Service not found'}
                message={catalog.error
                    ? httpErrorToHuman(catalog.error)
                    : 'This service may have been removed after the catalog was loaded.'}
            />
        );
    }

    return (
        <PageContentBlock title={isNew ? 'Add service' : `Edit ${editingService?.label ?? 'service'}`}>
            <PageHeading
                title={isNew ? 'Add a service' : `Edit ${editingService?.label ?? 'service'}`}
                description={isNew
                    ? 'Create a Launchpad entry for an external link, a Pterodactyl server, or a host agent service.'
                    : 'Update the service target, presentation, health checks, and API handoff details.'}
                actions={(
                    <PanelLink
                        destination={isNew
                            ? { extension: 'nulaunchpad', screen: 'admin-links' }
                            : {
                                extension: 'nulaunchpad',
                                screen: 'admin-service',
                                params: { service: String(serviceId) },
                            }}
                        className="nlp:inline-flex nlp:items-center nlp:rounded-md nlp:border nlp:border-border nlp:px-3 nlp:py-2 nlp:text-sm nlp:font-medium nlp:hover:bg-accent/10"
                    >
                        Back to {isNew ? 'services' : 'service'}
                    </PanelLink>
                )}
            />

            {catalog.error && (
                <Alert type="danger" title="The catalog could not be loaded.">
                    {httpErrorToHuman(catalog.error)}
                </Alert>
            )}
            {input.kind === 'pterodactyl' && servers.error && (
                <Alert type="warning" title="The server list could not be loaded.">
                    {httpErrorToHuman(servers.error)} Existing Pterodactyl entries can still be edited.
                </Alert>
            )}

            <div className="nlp:mt-6">
                <ServiceForm
                    value={input}
                    servers={servers.data ?? []}
                    agentServices={agentDiscovery.data?.services ?? []}
                    agentDiscoveryError={agentDiscovery.isError
                        ? (
                            <>
                                Host agent discovery is unavailable. Saved mappings are preserved. Enable
                                {' '}the host agent in <ExtensionSettingsLink />, then retry.
                            </>
                        )
                        : undefined}
                    agentDiscoveryLoading={agentDiscovery.isLoading}
                    onRetryAgentDiscovery={() => void agentDiscovery.refetch()}
                    apiKeyMasked={editingService?.api_key_masked}
                    blockingWarning={blockingWarning}
                    errors={errors}
                    errorTitle={errorTitle}
                    pending={save.isPending}
                    editing={!isNew}
                    onChange={setInput}
                    onSubmit={submit}
                    onCancel={cancel}
                />
            </div>
        </PageContentBlock>
    );
}
