import type { SdkServer } from '@pterodactyl/sdk';

export function makeServer(overrides: Partial<SdkServer['attributes']> = {}): SdkServer {
    return {
        object: 'server',
        attributes: {
            server_owner: false,
            identifier: 'abc12345',
            internal_id: 1,
            uuid: '11111111-1111-4111-8111-111111111111',
            name: 'Valheim',
            node: 'node-1',
            is_node_under_maintenance: false,
            is_suspended: false,
            is_installing: false,
            is_transferring: false,
            status: null,
            limits: {
                memory: 4096,
                swap: 0,
                disk: 20480,
                io: 500,
                cpu: 200,
                threads: null,
                oom_disabled: false,
            },
            invocation: 'java -jar server.jar',
            docker_image: 'ghcr.io/pterodactyl/yolks:java_21',
            description: '',
            created_at: '2026-01-01T00:00:00+00:00',
            updated_at: '2026-01-01T00:00:00+00:00',
            ...overrides,
        },
    } as SdkServer;
}
