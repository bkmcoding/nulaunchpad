/**
 * nulaunchpad-openai-edge
 *
 * Makes the public LiteLLM gateway usable as a plain OpenAI endpoint. The
 * origin hostname is behind Cloudflare Access, and a stock OpenAI client can
 * only set a base URL and an API key, so this Worker injects the Access service
 * token and forwards the caller's own LiteLLM key untouched:
 *
 *   client:  Authorization: Bearer sk-...              (a LiteLLM key)
 *   worker:  Authorization: Bearer sk-...              (unchanged)
 *            CF-Access-Client-Id / -Client-Secret      (Worker secrets)
 *   origin:  https://llm.bkmcoding.com -> Access -> cloudflared -> LiteLLM
 *
 * LiteLLM validates the key itself, so there is no second token store and a bad
 * key gets LiteLLM's own 401 back. Keys minted on the NuLaunchpad Access tab
 * (`llm_api`) work here directly, with their own model allowlist and budget.
 *
 * Required secrets: CF_ACCESS_CLIENT_ID, CF_ACCESS_CLIENT_SECRET
 * Optional var:     ORIGIN (default https://llm.bkmcoding.com)
 *
 * Also publishes GET /api/v0/models, LM Studio's native inventory. Its
 * /v1/models reports ids without a load state, so a client cannot tell which
 * model the server actually has in memory and falls back to the first id it
 * reports. This path answers with `state`, so a client can name the loaded one.
 * LiteLLM never sees that request, so the Worker asks LiteLLM once whether it
 * accepts the caller's key first, and returns only { id, type, state } per model.
 */

// Never forward what the caller claims about the network, or the encoding it
// asked for: Cloudflare sets the CF-* headers, and dropping accept-encoding lets
// Cloudflare negotiate compression with the client instead of passing through a
// compressed origin body.
const DROP_REQUEST_HEADERS = new Set([
    'authorization',
    'cookie',
    'proxy-authorization',
    'host',
    'connection',
    'content-length',
    'accept-encoding',
    'cf-connecting-ip',
    'cf-connecting-ipv6',
    'cf-ipcountry',
    'cf-ray',
    'cf-visitor',
    'cf-worker',
    'cdn-loop',
    'x-forwarded-for',
    'x-forwarded-proto',
    'x-real-ip',
    'true-client-ip',
]);

const DROP_RESPONSE_HEADERS = new Set([
    'content-encoding',
    'content-length',
    'connection',
    'transfer-encoding',
    'keep-alive',
]);

// LM Studio's native inventory, served by the same origin as its OpenAI API.
// It is not a LiteLLM route, which is why the key is checked separately below.
const NATIVE_MODELS_PATH = '/api/v0/models';

// Only these endpoints are published by the edge. Everything else LiteLLM
// exposes (key management, budgets, model maps, spend logs) stays on the panel
// and the tailnet, so a leaked client key cannot reach it here.
const ROUTES = new Map([
    ['/v1/models', ['GET']],
    ['/v1/chat/completions', ['POST']],
    ['/v1/embeddings', ['POST']],
    // The one path LiteLLM does not serve: LM Studio's own model inventory,
    // which is the only place a load state exists. It needs a Caddy route on the
    // origin; see the README.
    [NATIVE_MODELS_PATH, ['GET']],
]);

// Two limiters, both enforced. The Cloudflare rate limiting binding (RATE_LIMITER
// in wrangler.toml) keeps counts outside the isolate, so they survive recycling
// and are shared within a location — but they are approximate and eventually
// consistent, and a fast burst can slip past. The fixed per-isolate window is
// exact and catches that burst. The effective ceiling is the tighter of the two;
// neither is global, so LiteLLM's per-key budgets remain authoritative.
const DEFAULT_RATE_LIMIT_MAX = 60;
const DEFAULT_RATE_LIMIT_WINDOW_MS = 60_000;
const RATE_BUCKETS = new Map();

// Test-only introspection: the harness seeds expired entries and reports the map
// size so the sweep branch can be exercised without 1,030 live requests.
export const __RATE_BUCKETS = RATE_BUCKETS;

function rateLimitConfig(env) {
    const max = Number(env.RATE_LIMIT_MAX);
    const windowMs = Number(env.RATE_LIMIT_WINDOW_MS);

    return {
        max: max > 0 ? max : DEFAULT_RATE_LIMIT_MAX,
        windowMs: windowMs > 0 ? windowMs : DEFAULT_RATE_LIMIT_WINDOW_MS,
    };
}

// Bucket by a hash of the key so raw credentials are not held in a map.
async function keyFingerprint(key) {
    const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(key)));

    return Array.from(digest.slice(0, 8), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function rateLimit(env, fingerprint) {
    // The local window always runs: it is exact within an isolate, while the
    // binding is approximate and eventually consistent, so it alone can let a
    // fast burst straight through.
    const local = takeToken(fingerprint, rateLimitConfig(env));
    if (!local.allowed) {
        return local;
    }

    const limiter = env.RATE_LIMITER;
    if (limiter && typeof limiter.limit === 'function') {
        const { success } = await limiter.limit({ key: fingerprint });

        if (!success) {
            // The binding reports only success; the period is the only honest
            // hint for how long a refused caller should wait.
            return { allowed: false, retryAfterSeconds: 60 };
        }
    }

    return local;
}

function takeToken(fingerprint, { max, windowMs }) {
    const now = Date.now();
    let bucket = RATE_BUCKETS.get(fingerprint);

    if (!bucket || now - bucket.start >= windowMs) {
        bucket = { start: now, count: 0 };
        RATE_BUCKETS.set(fingerprint, bucket);

        // Sweep only when a window opens, so expired keys cost one pass per
        // window instead of a pass on every request.
        if (RATE_BUCKETS.size > 1024) {
            for (const [id, entry] of RATE_BUCKETS) {
                if (now - entry.start >= windowMs) {
                    RATE_BUCKETS.delete(id);
                }
            }
        }
    }
    bucket.count += 1;

    return {
        allowed: bucket.count <= max,
        retryAfterSeconds: Math.max(1, Math.ceil((bucket.start + windowMs - now) / 1000)),
    };
}

// How long the one key check for the native inventory may take. It is a second
// request on a path a client waits for, so it is short: a refusal that arrives
// later is not worth holding the inventory open for.
const KEY_CHECK_TIMEOUT_MS = 5_000;

/**
 * Whether LiteLLM accepts this key, so a path LiteLLM never sees is still gated
 * by the same credential as every other route. 'rejected' means LiteLLM itself
 * refused the key; anything else that is not 'ok' is an Access or origin fault,
 * which must never be reported as the caller's credential being wrong.
 */
async function keyCheck(origin, key, accessId, accessSecret) {
    try {
        const response = await fetch(`${origin}/v1/models`, {
            headers: {
                authorization: `Bearer ${key}`,
                'cf-access-client-id': accessId,
                'cf-access-client-secret': accessSecret,
            },
            redirect: 'manual',
            signal: AbortSignal.timeout(KEY_CHECK_TIMEOUT_MS),
        });
        // The verdict is the status; the model list itself is not wanted.
        await response.body?.cancel().catch(() => {});
        if (response.ok) {
            return 'ok';
        }

        return response.status === 401 ? 'rejected' : 'unavailable';
    } catch {
        return 'unavailable';
    }
}

// Bound the wait for the origin's first byte so a stalled upstream cannot hold
// the invocation open. The timer is cleared once headers arrive, so long streams
// are not cut off mid-generation — but a non-streaming completion sends no
// headers until generation finishes, which is why this has to cover a whole
// heavy answer rather than a connect. Override with ORIGIN_TIMEOUT_MS.
const DEFAULT_ORIGIN_TIMEOUT_MS = 90_000;

function originTimeoutMs(env) {
    const configured = Number(env.ORIGIN_TIMEOUT_MS);

    return configured > 0 ? configured : DEFAULT_ORIGIN_TIMEOUT_MS;
}

function fail(status, message, code, headers = {}) {
    return new Response(
        JSON.stringify({
            error: {
                message,
                type: status >= 500 ? 'api_error' : 'invalid_request_error',
                code,
            },
        }),
        {
            status,
            headers: {
                'content-type': 'application/json',
                'cache-control': 'no-store',
                ...headers,
            },
        },
    );
}

function bearerKey(request) {
    const header = request.headers.get('authorization') ?? '';
    const match = /^Bearer[ \t]+(\S+)$/i.exec(header.trim());
    if (!match) {
        return null;
    }

    const key = match[1];
    // Printable ASCII only: control characters would be header injection rather
    // than an API key.
    return /^[\x21-\x7e]{1,512}$/.test(key) ? key : null;
}

// An OpenAI client can only parse JSON, so an error status with any other body
// (Cloudflare Access sends an HTML page when it rejects the service token) has to
// be replaced rather than forwarded. Successful responses are never inspected,
// because a legitimate 200 may not be JSON at all.
function isJson(response) {
    return (response.headers.get('content-type') ?? '').toLowerCase().includes('json');
}

export default {
    async fetch(request, env) {
        const url = new URL(request.url);

        const methods = ROUTES.get(url.pathname);
        if (!methods) {
            return fail(404, 'This endpoint is not published by the edge.', 'not_found');
        }

        if (!methods.includes(request.method)) {
            return fail(405, `This endpoint accepts ${methods.join(' and ')}.`, 'method_not_allowed', {
                allow: methods.join(', '),
            });
        }

        const key = bearerKey(request);
        if (key === null) {
            return fail(
                401,
                'Send your LiteLLM key as "Authorization: Bearer sk-...".',
                'missing_api_key',
                { 'www-authenticate': 'Bearer realm="nulaunchpad-gateway"' },
            );
        }

        const limit = await rateLimit(env, await keyFingerprint(key));
        if (!limit.allowed) {
            return fail(429, 'Too many requests for this key. Retry shortly.', 'rate_limited', {
                'retry-after': String(limit.retryAfterSeconds),
            });
        }

        const accessId = env.CF_ACCESS_CLIENT_ID;
        const accessSecret = env.CF_ACCESS_CLIENT_SECRET;
        if (!accessId || !accessSecret) {
            return fail(
                500,
                'The edge is missing its Cloudflare Access service token.',
                'edge_misconfigured',
            );
        }

        const origin = (env.ORIGIN || 'https://llm.bkmcoding.com').replace(/\/+$/, '');
        const isNativeInventory = url.pathname === NATIVE_MODELS_PATH;

        // LM Studio's inventory is not a LiteLLM route, so nothing has validated
        // the key for it: ask LiteLLM once, or any Bearer string would read the
        // host's model list. Every other path is validated by LiteLLM itself.
        if (isNativeInventory) {
            const verdict = await keyCheck(origin, key, accessId, accessSecret);
            if (verdict === 'rejected') {
                return fail(401, 'That key is not accepted by the gateway.', 'invalid_api_key', {
                    'www-authenticate': 'Bearer realm="nulaunchpad-gateway"',
                });
            }
            if (verdict !== 'ok') {
                return fail(502, 'The gateway could not confirm the key from the edge.', 'bad_gateway');
            }
        }

        const headers = new Headers();
        for (const [name, value] of request.headers) {
            if (!DROP_REQUEST_HEADERS.has(name.toLowerCase())) {
                headers.set(name, value);
            }
        }

        headers.set('authorization', `Bearer ${key}`);
        headers.set('cf-access-client-id', accessId);
        headers.set('cf-access-client-secret', accessSecret);

        const init = { method: request.method, headers, redirect: 'manual' };
        if (request.method !== 'GET') {
            init.body = request.body;
        }

        const controller = new AbortController();
        const timer = setTimeout(() => controller.abort(), originTimeoutMs(env));

        let response;
        try {
            response = await fetch(`${origin}${url.pathname}${url.search}`, { ...init, signal: controller.signal });
        } catch (error) {
            return error?.name === 'AbortError'
                ? fail(504, 'The gateway did not start answering in time.', 'gateway_timeout')
                : fail(502, 'The gateway could not be reached from the edge.', 'bad_gateway');
        } finally {
            clearTimeout(timer);
        }

        // A redirect would point at the Access-protected origin hostname, which a
        // client cannot follow; report it as a gateway fault instead.
        if (response.status >= 300 && response.status < 400) {
            return fail(502, 'The gateway returned a redirect instead of a response.', 'bad_gateway');
        }

        // 502, not the upstream 401/403: the caller's key is not what failed, and
        // echoing that status would make a client blame its own credential. The
        // upstream status is kept in the message so the cause stays diagnosable.
        if (response.status >= 400 && !isJson(response)) {
            await response.body?.cancel().catch(() => {});

            return fail(
                502,
                `The gateway rejected the request before LiteLLM answered (upstream ${response.status}). This is an edge, Cloudflare Access or origin fault, not your key.`,
                'gateway_error',
            );
        }

        // The inventory carries more than a model picker needs: publisher, arch,
        // quantization, context length and the local file paths. Only the fields
        // a client uses leave the edge, so this path is never a wider window
        // into the host than /v1/models.
        if (isNativeInventory && response.ok) {
            const body = await response.json().catch(() => null);
            const entries = Array.isArray(body?.data) ? body.data : null;

            if (entries === null) {
                return fail(502, 'The gateway returned an unexpected model list.', 'gateway_error');
            }

            const models = entries
                .filter((entry) => typeof entry?.id === 'string')
                .map(({ id, type, state }) => ({ id, type, state }));

            return new Response(JSON.stringify({ object: 'list', data: models }), {
                status: 200,
                headers: {
                    'content-type': 'application/json',
                    'cache-control': 'no-store',
                },
            });
        }

        const outgoing = new Headers();
        for (const [name, value] of response.headers) {
            if (!DROP_RESPONSE_HEADERS.has(name.toLowerCase())) {
                outgoing.set(name, value);
            }
        }
        outgoing.set('cache-control', 'no-store');

        // Pass the body through as a stream so SSE tokens arrive as they are
        // generated instead of after the whole completion.
        return new Response(response.body, {
            status: response.status,
            statusText: response.statusText,
            headers: outgoing,
        });
    },
};
