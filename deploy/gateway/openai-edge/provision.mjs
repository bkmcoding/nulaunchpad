#!/usr/bin/env node
/**
 * provision.mjs — idempotent Cloudflare setup for the OpenAI edge.
 *
 *   1. resolve the zone from GATEWAY_ZONE (and its account)
 *   2. ensure a proxied A record for GATEWAY_HOST
 *   3. find the Access application that owns GATEWAY_ORIGIN's hostname
 *   4. ensure the service token exists (created once, then reused)
 *   5. ensure a non_identity policy on that application includes the token
 *
 * Environment:
 *   CF_API_TOKEN     required; Workers Scripts:Edit, Workers Routes:Edit,
 *                    DNS:Edit, Zone:Read, Access: Apps and Policies:Edit,
 *                    Access: Service Tokens:Edit
 *   GATEWAY_HOST     default llm-api.bkmcoding.com
 *   GATEWAY_ZONE     default bkmcoding.com
 *   GATEWAY_ORIGIN   default https://llm.bkmcoding.com
 *   EDGE_ENV_FILE    default .local/openai-edge.env (written only when a token
 *                    is created; holds CF_ACCESS_CLIENT_ID/-SECRET, mode 0600)
 *
 * Usage: node provision.mjs [--check]
 *   --check resolves and reports without changing anything.
 */
import { chmodSync, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const API = 'https://api.cloudflare.com/client/v4';
const TOKEN = process.env.CF_API_TOKEN;
const HOST = process.env.GATEWAY_HOST || 'llm-api.bkmcoding.com';
const ZONE = process.env.GATEWAY_ZONE || 'bkmcoding.com';
const ORIGIN_HOST = new URL(process.env.GATEWAY_ORIGIN || 'https://llm.bkmcoding.com').hostname;
const ENV_FILE = process.env.EDGE_ENV_FILE || defaultEnvFile();

// The token file belongs to the repository's ignored .local/, not to wherever
// the script happens to be started from.
function defaultEnvFile() {
    let dir = dirname(fileURLToPath(import.meta.url));
    while (dir !== '/' && !existsSync(join(dir, '.git'))) {
        dir = dirname(dir);
    }
    return join(dir, '.local', 'openai-edge.env');
}
const TOKEN_NAME = 'nulaunchpad-openai-edge';
const CHECK = process.argv.includes('--check');

const say = (...args) => console.log('  ' + args.join(' '));

async function cf(path, init = {}) {
    const response = await fetch(API + path, {
        ...init,
        headers: {
            Authorization: `Bearer ${TOKEN}`,
            'Content-Type': 'application/json',
            ...(init.headers || {}),
        },
    });
    const body = await response.json().catch(() => ({ success: false, errors: [{ message: `HTTP ${response.status}` }] }));
    if (!body.success) {
        throw new Error(`${init.method || 'GET'} ${path} failed: ${JSON.stringify(body.errors)}`);
    }
    return body.result;
}

async function main() {
    if (!TOKEN) {
        throw new Error('CF_API_TOKEN is required');
    }

    console.log('zone');
    const zones = await cf(`/zones?name=${ZONE}`);
    if (zones.length === 0) {
        throw new Error(`the token cannot see zone ${ZONE}; use a token from the account that owns it`);
    }
    const { id: zoneId, account } = zones[0];
    say(`zone    : ${ZONE} (${zoneId})`);
    say(`account : ${account.id}`);

    console.log('access application');
    const apps = await cf(`/accounts/${account.id}/access/apps`);
    const app = apps.find((candidate) => String(candidate.domain || '').split('/')[0] === ORIGIN_HOST);
    if (!app) {
        throw new Error(`no Access application covers ${ORIGIN_HOST}`);
    }
    say(`app     : ${app.name} (${app.id})`);

    const tokens = await cf(`/accounts/${account.id}/access/service_tokens`);
    const known = tokens.find((token) => token.client_id === process.env.CF_ACCESS_CLIENT_ID);

    if (CHECK) {
        say(`dns     : ${HOST} (would ensure a proxied A record)`);
        say(`token   : ${known ? `reuse ${known.name}` : `would create ${TOKEN_NAME}`}`);
        console.log('check only: nothing was changed');
        return;
    }

    console.log('dns');
    const records = await cf(`/zones/${zoneId}/dns_records?name=${HOST}`);
    if (records.length > 0) {
        const record = records[0];
        if (!record.proxied) {
            throw new Error(`${HOST} exists but is not proxied; a Workers route needs an orange-cloud record`);
        }
        say(`exists  : ${HOST} ${record.type} -> ${record.content}`);
    } else {
        await cf(`/zones/${zoneId}/dns_records`, {
            method: 'POST',
            body: JSON.stringify({ type: 'A', name: HOST, content: '192.0.2.1', proxied: true, ttl: 1 }),
        });
        say(`created : ${HOST} A 192.0.2.1 proxied`);
    }

    console.log('service token');
    let tokenId;
    if (known && process.env.CF_ACCESS_CLIENT_SECRET) {
        tokenId = known.id;
        say(`reuse   : ${known.name} client_id ...${known.client_id.slice(-6)}`);
    } else {
        // A token whose secret is gone cannot be used, so mint a fresh one.
        const minted = await cf(`/accounts/${account.id}/access/service_tokens`, {
            method: 'POST',
            body: JSON.stringify({ name: TOKEN_NAME, duration: '8760h' }),
        });
        tokenId = minted.id;
        mkdirSync(dirname(ENV_FILE), { recursive: true });
        writeFileSync(ENV_FILE, `CF_ACCESS_CLIENT_ID=${minted.client_id}\nCF_ACCESS_CLIENT_SECRET=${minted.client_secret}\n`);
        chmodSync(ENV_FILE, 0o600);
        say(`created : ${minted.name} client_id ...${minted.client_id.slice(-6)} -> ${ENV_FILE}`);
    }

    console.log('service auth policy');
    const policies = await cf(`/accounts/${account.id}/access/apps/${app.id}/policies`);
    const covering = policies.find(
        (policy) => policy.decision === 'non_identity'
            && (policy.include || []).some((rule) => rule.service_token?.token_id === tokenId),
    );
    if (covering) {
        say(`covered : ${covering.name}`);
        return;
    }

    const serviceAuth = policies.find(
        (policy) => policy.decision === 'non_identity'
            && (policy.include || []).some((rule) => rule.service_token),
    );
    if (serviceAuth) {
        // Policies are OR'd, so appending widens nothing else on the application.
        const include = [...(serviceAuth.include || []), { service_token: { token_id: tokenId } }];
        await cf(`/accounts/${account.id}/access/apps/${app.id}/policies/${serviceAuth.id}`, {
            method: 'PUT',
            body: JSON.stringify({
                name: serviceAuth.name,
                decision: serviceAuth.decision,
                include,
                exclude: serviceAuth.exclude || [],
                require: serviceAuth.require || [],
            }),
        });
        say(`updated : ${serviceAuth.name} now lists ${include.length} service token(s)`);
    } else {
        const created = await cf(`/accounts/${account.id}/access/apps/${app.id}/policies`, {
            method: 'POST',
            body: JSON.stringify({
                name: 'Service Auth - OpenAI edge',
                decision: 'non_identity',
                include: [{ service_token: { token_id: tokenId } }],
            }),
        });
        say(`created : ${created.name}`);
    }
}

main().catch((error) => {
    console.error(`provision: ${error.message}`);
    process.exit(1);
});
