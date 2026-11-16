import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { createHmac } from 'node:crypto';
import { test } from 'node:test';

const vectors = JSON.parse(
    await readFile(new URL('../fixtures/agent-hmac-vectors.json', import.meta.url), 'utf8')
);
const contract = await readFile(new URL('../../docs/host-agent-contract.md', import.meta.url), 'utf8');
const plan = await readFile(new URL('../../docs/macos-host-agent-plan.md', import.meta.url), 'utf8');

function sign(canonical, secretBase64url) {
    return createHmac('sha256', Buffer.from(secretBase64url, 'base64url'))
        .update(canonical)
        .digest('base64url');
}

test('positive HMAC vectors match the shared fixture', () => {
    for (const vector of vectors.vectors) {
        assert.equal(
            sign(vector.canonical, vectors.test_key.secret_base64url),
            vector.signature,
            `${vector.id} signature drifted`
        );
    }
});

test('negative HMAC vectors are reproducible but do not verify against the request', () => {
    const secrets = {
        test_key: vectors.test_key.secret_base64url,
        wrong_secret: vectors.wrong_secret_base64url,
    };

    for (const vector of vectors.negative_vectors) {
        assert.ok(secrets[vector.signed_with], `${vector.id} names an unknown fixture secret`);
        assert.equal(
            sign(vector.signed_canonical, secrets[vector.signed_with]),
            vector.signature,
            `${vector.id} fixture does not reproduce`
        );
        assert.notEqual(
            sign(vector.request_canonical, secrets.test_key),
            vector.signature,
            `${vector.id} must be rejected`
        );
    }
});

test('the contract carries the same four positive vectors and signatures', () => {
    for (const vector of vectors.vectors) {
        assert.match(contract, new RegExp(`#### Vector ${vector.id.slice(1)}`), `${vector.id} heading missing`);
        assert.ok(contract.includes(vector.signature), `${vector.id} signature missing`);
    }
    assert.match(contract, /\/v1\/services\/home-assistant\/stop/);
});

test('the contract and plan agree on the frozen version and delivered control scope', () => {
    assert.match(contract, /\*\*Contract version:\*\* `1\.1` \(wire revision `2`\)/);
    assert.doesNotMatch(contract, /1\.1-draft/);
    assert.match(plan, /`1\.1`,\s+wire revision `2`/);
    assert.match(contract, /\*\*Implemented scope:\*\* signed/);
    assert.match(plan, /Deferred deployment work:/);
});

test('the contract freezes request-ID echo, launchd and lazy recovery semantics', () => {
    assert.match(contract, /### 3\.6 Response request ID/);
    assert.match(contract, /X-NLP-Request-Id` response header with exactly the same value/);
    assert.match(contract, /error\.request_id` MUST equal the header/);
    assert.match(contract, /### 4\.6 macOS launchd provider/);
    assert.match(contract, /`health\.launchd`.*`control\.launchd`/);
    assert.match(contract, /\| launchd `waiting` \| `stopped` \|/);
    assert.match(contract, /### 10\.1 macOS launchd profile/);
    assert.match(contract, /Recovery is lazy, not a 5-second daemon/);
    assert.doesNotMatch(contract, /recovery sweeper runs every/i);
});
