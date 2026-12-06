#!/usr/bin/env node
/**
 * worker-harness.mjs — test-only bridge for worker.mjs.
 *
 * The Worker is a plain `fetch(request, env)` module. This harness listens on a
 * loopback port, converts each Node HTTP request into a Request, calls the
 * Worker exactly as workerd would, and streams the Response back. It is never
 * deployed; test_worker.py starts it with `node worker-harness.mjs`.
 *
 * Environment:
 *   HARNESS_ORIGIN          required; value for env.ORIGIN (the mock origin)
 *   HARNESS_ACCESS_ID       value for env.CF_ACCESS_CLIENT_ID (omit to test the
 *   HARNESS_ACCESS_SECRET   missing-credential path; set both or neither)
 *
 * Prints `PORT=<port>` on stdout once listening.
 */
import http from 'node:http';
import worker, { __RATE_BUCKETS } from './worker.mjs';

// workerd lets a Worker forward a stream body without declaring duplex; Node's
// fetch insists on it. Patch it here so the Worker runs unmodified.
const nodeFetch = globalThis.fetch;
globalThis.fetch = (input, init = {}) => (
    init.body && !init.duplex
        ? nodeFetch(input, { ...init, duplex: 'half' })
        : nodeFetch(input, init)
);

const origin = process.env.HARNESS_ORIGIN;
if (!origin) {
    console.error('HARNESS_ORIGIN is required');
    process.exit(2);
}

const env = { ORIGIN: origin };
if (process.env.HARNESS_TIMEOUT) {
    env.ORIGIN_TIMEOUT_MS = process.env.HARNESS_TIMEOUT;
}
if (process.env.HARNESS_RATE_MAX) {
    env.RATE_LIMIT_MAX = process.env.HARNESS_RATE_MAX;
}
if (process.env.HARNESS_RATE_WINDOW) {
    env.RATE_LIMIT_WINDOW_MS = process.env.HARNESS_RATE_WINDOW;
}
// Seed buckets that are already past their window, so the first request that
// opens a window runs the sweep against a map above the 1,024 threshold.
if (process.env.HARNESS_SEED_EXPIRED) {
    const seeded = Number(process.env.HARNESS_SEED_EXPIRED);
    const windowMs = Number(env.RATE_LIMIT_WINDOW_MS ?? 60_000);
    const stale = Date.now() - windowMs - 1;

    for (let i = 0; i < seeded; i += 1) {
        __RATE_BUCKETS.set(`seeded-${i}`, { start: stale, count: 1 });
    }
}
if (process.env.HARNESS_RATE_BINDING) {
    const max = Number(process.env.HARNESS_RATE_BINDING);
    const counts = new Map();
    env.RATE_LIMITER = {
        async limit({ key }) {
            const next = (counts.get(key) ?? 0) + 1;
            counts.set(key, next);

            return { success: next <= max };
        },
    };
}
if (process.env.HARNESS_ACCESS_ID && process.env.HARNESS_ACCESS_SECRET) {
    env.CF_ACCESS_CLIENT_ID = process.env.HARNESS_ACCESS_ID;
    env.CF_ACCESS_CLIENT_SECRET = process.env.HARNESS_ACCESS_SECRET;
}

const server = http.createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) {
        chunks.push(chunk);
    }

    const headers = new Headers();
    for (const [name, value] of Object.entries(req.headers)) {
        if (typeof value === 'string') {
            headers.set(name, value);
        }
    }

    const init = { method: req.method, headers };
    if (chunks.length > 0) {
        init.body = Buffer.concat(chunks);
        init.duplex = 'half';
    }

    let response;
    try {
        response = await worker.fetch(new Request(`http://worker.local${req.url}`, init), env);
    } catch (error) {
        res.writeHead(500, { 'content-type': 'text/plain' });
        res.end(`harness error: ${error?.stack ?? error}`);
        return;
    }

    const outgoing = {};
    for (const [name, value] of response.headers) {
        outgoing[name] = value;
    }
    if (process.env.HARNESS_EXPOSE_BUCKETS) {
        outgoing['x-test-rate-buckets'] = String(__RATE_BUCKETS.size);
    }
    res.writeHead(response.status, outgoing);

    if (response.body) {
        const reader = response.body.getReader();
        for (;;) {
            const { done, value } = await reader.read();
            if (done) {
                break;
            }
            res.write(value);
        }
    }
    res.end();
});

server.listen(0, '127.0.0.1', () => {
    console.log(`PORT=${server.address().port}`);
});

for (const signal of ['SIGTERM', 'SIGINT']) {
    process.on(signal, () => {
        server.close(() => process.exit(0));
    });
}
