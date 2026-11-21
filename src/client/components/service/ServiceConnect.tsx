import { comfyUiEndpoints, litellmEndpoints, usesCloudflareAccessBasicAuth } from '../../logic';
import type { ApiAuthMode, LaunchpadService } from '../../types';
import { CodeBlock, CopyRow, ServiceSection } from './ServicePrimitives';

export function ServiceConnectSection({ service }: { service: LaunchpadService }) {
    const isComfyUi = service.kind === 'agent' && service.agent_service_id === 'comfyui';

    if (isComfyUi) {
        const endpoints = comfyUiEndpoints(service.api_base_url);
        return endpoints ? (
            <ComfyUiApiSection
                endpoints={endpoints}
                authMode={service.api_auth_mode ?? 'none'}
            />
        ) : null;
    }

    const endpoints = litellmEndpoints(service.api_base_url);

    return endpoints ? (
        <ApplicationEndpointSection
            endpoints={endpoints}
            authMode={service.api_auth_mode ?? 'none'}
        />
    ) : null;
}

function ApplicationEndpointSection({
    endpoints,
    authMode,
}: {
    endpoints: NonNullable<ReturnType<typeof litellmEndpoints>>;
    authMode: ApiAuthMode;
}) {
    const securedGateway = usesCloudflareAccessBasicAuth(authMode);
    const envSnippet = securedGateway
        ? [
            `OPENAI_BASE_URL="${endpoints.base}"`,
            '',
            '# Cloudflare Access service token',
            'CF_ACCESS_CLIENT_ID="<Access service token ID>"',
            'CF_ACCESS_CLIENT_SECRET="<Access service token secret>"',
            '',
            '# Caddy Basic auth',
            'GATEWAY_CLIENT_ID="<Caddy Basic client ID>"',
            'GATEWAY_CLIENT_KEY="<Caddy Basic client key>"',
        ].join('\n')
        : `OPENAI_BASE_URL="${endpoints.base}"\n# Add the authentication required by this endpoint.`;
    const authSnippet = [
        'CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID',
        'CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET',
        'Authorization: Basic <base64(Caddy client ID:Caddy client key)>',
    ].join('\n');
    const curlSnippet = `curl "${endpoints.models}" \\\n  -H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" \\\n  -H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET" \\\n  -u "$GATEWAY_CLIENT_ID:$GATEWAY_CLIENT_KEY"`;
    const chatSnippet = `curl "${endpoints.chatCompletions}" \\\n  -H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" \\\n  -H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET" \\\n  -u "$GATEWAY_CLIENT_ID:$GATEWAY_CLIENT_KEY" \\\n  -H "Content-Type: application/json" \\\n  -d '{"model":"<model-name>","messages":[{"role":"user","content":"Hello"}]}'`;

    return (
        <ServiceSection title="Use with your app">
            <p className="nlp:text-sm nlp:text-muted-foreground">
                {securedGateway
                    ? 'This public endpoint uses Cloudflare Access and Caddy Basic auth. Send both the CF-Access-* headers and Basic credentials. NuLaunchpad never stores or displays either credential.'
                    : 'Use these endpoints with the authentication required by your deployment. NuLaunchpad never stores or displays credentials.'}
            </p>
            <div className="nlp:mt-3 nlp:grid nlp:min-w-0 nlp:gap-2">
                <CopyRow label="OPENAI_BASE_URL" value={endpoints.base} />
                <CopyRow label="Models endpoint" value={endpoints.models} />
                <CopyRow label="Chat completions endpoint" value={endpoints.chatCompletions} />
            </div>
            <div className="nlp:mt-4 nlp:grid nlp:min-w-0 nlp:gap-3">
                {securedGateway ? (
                    <>
                        <CodeBlock label="Authentication headers" value={authSnippet} />
                        <CodeBlock label="Environment" value={envSnippet} />
                        <CodeBlock label="List models" value={curlSnippet} />
                        <CodeBlock label="Chat request" value={chatSnippet} />
                    </>
                ) : (
                    <CodeBlock label="Environment" value={envSnippet} />
                )}
            </div>
        </ServiceSection>
    );
}

function ComfyUiApiSection({
    endpoints,
    authMode,
}: {
    endpoints: NonNullable<ReturnType<typeof comfyUiEndpoints>>;
    authMode: ApiAuthMode;
}) {
    const securedEndpoint = usesCloudflareAccessBasicAuth(authMode);
    const authSnippet = [
        'CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID',
        'CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET',
        'Authorization: Basic <base64(Caddy client ID:Caddy client key)>',
    ].join('\n');
    const envSnippet = securedEndpoint
        ? [
            `COMFYUI_URL="${endpoints.base}"`,
            `COMFYUI_WS_URL="${endpoints.websocket}"`,
            '',
            '# Cloudflare Access service token',
            'CF_ACCESS_CLIENT_ID="<Access service token ID>"',
            'CF_ACCESS_CLIENT_SECRET="<Access service token secret>"',
            '',
            '# Caddy Basic auth',
            'GATEWAY_CLIENT_ID="<Caddy Basic client ID>"',
            'GATEWAY_CLIENT_KEY="<Caddy Basic client key>"',
        ].join('\n')
        : `COMFYUI_URL="${endpoints.base}"\nCOMFYUI_WS_URL="${endpoints.websocket}"\n# Add the authentication required by this endpoint.`;

    return (
        <ServiceSection title="ComfyUI API access">
            <p className="nlp:text-sm nlp:text-muted-foreground">
                {securedEndpoint
                    ? 'The credential values below are placeholders. Create a Cloudflare Access service token in Access keys, then send its client ID and secret as CF-Access-* headers. NuLaunchpad shows the Cloudflare Access client secret only once at creation and never stores it; the Caddy Basic credential is not stored or displayed here; it remains a separate origin secret.'
                    : 'The credential values below are placeholders. Use the authentication your deployment requires. NuLaunchpad shows a Cloudflare Access client secret only once at creation and never stores it.'}
            </p>
            <div className="nlp:mt-3 nlp:grid nlp:min-w-0 nlp:gap-2">
                <CopyRow label="Base URL" value={endpoints.base} />
                <CopyRow label="Upload endpoint" value={endpoints.upload} />
                <CopyRow label="Prompt endpoint" value={endpoints.prompt} />
                <CopyRow label="WebSocket endpoint" value={endpoints.websocket} />
            </div>
            <p className="nlp:mt-2 nlp:text-xs nlp:text-muted-foreground">
                On the bundled public gateway, uploads to <code>/upload/image</code> and
                {' '}<code>/upload/mask</code> are capped at 32 MB; prompt JSON is capped at
                {' '}4 MB and other ComfyUI requests at 8 MB. The gateway also accepts
                {' '}<code>/comfy/ws</code> as a WebSocket alias for <code>/ws</code>.
            </p>
            <div className="nlp:mt-4 nlp:grid nlp:min-w-0 nlp:gap-3">
                {securedEndpoint && (
                    <CodeBlock label="Authentication headers" value={authSnippet} />
                )}
                <CodeBlock label="Environment" value={envSnippet} />
            </div>
        </ServiceSection>
    );
}
