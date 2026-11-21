import { Alert, PanelLink } from '@pterodactyl/sdk';
import type { AdminService } from '../types';

export function ServiceKeyConflicts({
    service,
    action,
}: {
    service: Pick<AdminService, 'id' | 'blocking_keys'>;
    action: 'delete' | 'remap';
}) {
    const litellm = service.blocking_keys?.litellm ?? 0;
    const access = service.blocking_keys?.access ?? 0;

    if (litellm === 0 && access === 0) {
        return null;
    }

    const counts = [
        litellm > 0
            ? `${litellm} active LiteLLM ${litellm === 1 ? 'key' : 'keys'}`
            : null,
        access > 0
            ? `${access} unrevoked access ${access === 1 ? 'key' : 'keys'}`
            : null,
    ].filter((value): value is string => value !== null);

    return (
        <Alert
            type="warning"
            title={action === 'delete'
                ? 'Revoke keys before removing this service'
                : 'Revoke keys before remapping this service'}
        >
            <p>
                NuLaunchpad will reject this {action === 'delete' ? 'removal' : 'mapping change'}
                {' '}while the service has {counts.join(' and ')}.
            </p>
            {access > 0 && (
                <p className="nlp:mt-1">
                    Expired access keys still block until they are revoked.
                </p>
            )}
            <PanelLink
                destination={{
                    extension: 'nulaunchpad',
                    screen: 'admin-service',
                    params: { service: String(service.id) },
                    search: { tab: 'access' },
                }}
                className="nlp:mt-2 nlp:inline-flex nlp:text-sm nlp:font-medium nlp:text-foreground nlp:underline nlp:underline-offset-4"
            >
                Revoke keys on the Access tab
            </PanelLink>
        </Alert>
    );
}
