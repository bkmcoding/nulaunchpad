import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const root = new URL('../../', import.meta.url);
const plan = await readFile(new URL('docs/macos-host-agent-plan.md', root), 'utf8');
const healthContract = await readFile(new URL('docs/health-status-contract.md', root), 'utf8');
const agentContract = await readFile(new URL('docs/host-agent-contract.md', root), 'utf8');

const START_MARKER = '<!-- launchd-health-table:start -->';
const END_MARKER = '<!-- launchd-health-table:end -->';

function tableFrom(document, name) {
    const start = document.indexOf(START_MARKER);
    assert.notEqual(start, -1, `${name} is missing the launchd health table start marker`);

    const end = document.indexOf(END_MARKER, start + START_MARKER.length);
    assert.notEqual(end, -1, `${name} is missing the launchd health table end marker`);

    return document.slice(start + START_MARKER.length, end).trim().replace(/\r\n/g, '\n');
}

const planTable = tableFrom(plan, 'macOS plan');
const contractTable = tableFrom(healthContract, 'health-status contract');

test('both documents publish the same launchd health table', () => {
    assert.equal(planTable, contractTable);
});

test('a running job with a refused or reset readiness port is down', () => {
    for (const table of [planTable, contractTable]) {
        assert.match(table, /\| `running` \| connection refused or reset \| `down` \|/);
        assert.match(table, /\| `running` \| empty reply or send failure after connecting \| `down` \|/);
        assert.match(table, /\| `running` \| HTTP 5xx \| `down` \|/);
    }
});

test('a running job with a timed-out or unverifiable probe is unknown', () => {
    for (const table of [planTable, contractTable]) {
        assert.match(table, /\| `running` \| connect\/read timeout \| `unknown` \|/);
        assert.match(table, /\| `running` \| DNS failure \| `unknown` \|/);
        assert.match(table, /\| `running` \| TLS verification failure \| `unknown` \|/);
    }
});

test('degraded is reserved for launchd transitions and reachable unexpected responses', () => {
    for (const table of [planTable, contractTable]) {
        assert.match(table, /\| `running` \| another reachable HTTP status \| `degraded` \|/);
        assert.match(table, /\| `starting` or `stopping` \| any \| `degraded` \|/);
        assert.doesNotMatch(
            table,
            /\| `running` \| connection refused or reset \| `degraded` \|/
        );
    }
});

test('state-only cases and the expected response cover the remaining rows', () => {
    for (const table of [planTable, contractTable]) {
        assert.match(table, /\| `running` \| expected HTTP status \| `up` \|/);
        assert.match(table, /\| `running` \| no HTTP probe configured \| `up` \|/);
        assert.match(table, /\| `stopped`, `error`, or `throttled` \| any \| `down` \|/);
        assert.match(table, /\| state unreadable \| any \| `unknown` \|/);
    }
});

test('the old running-but-not-ready degraded exception is gone', () => {
    assert.doesNotMatch(plan, /deliberate macOS exception/i);
    assert.doesNotMatch(plan, /not proven\s+down/i);
});

test('the contract keeps operation state separate from health state', () => {
    assert.match(
        healthContract,
        /control API may separately report an operation as `starting`; that is operation state, not health/
    );
});

test('the four-state definitions cover launchd states', () => {
    assert.match(healthContract, /\| `up` \|.*running job with no readiness probe configured/);
    assert.match(healthContract, /\| `degraded` \|.*known transition \(`starting` or `stopping`\)/);
    assert.match(healthContract, /\| `down` \|.*stopped, error, or throttled job/);
    assert.match(healthContract, /\| `unknown` \|.*could not make a trustworthy determination/);
});

test('the agent SPKI pin has one exact 64-character lowercase hex format', () => {
    for (const [name, document] of [
        ['macOS plan', plan],
        ['host-agent contract', agentContract]
    ]) {
        assert.match(document, /`agent_public_key_pin`/, `${name} must name agent_public_key_pin`);
        assert.match(
            document,
            /exactly 64 lowercase\s+(?:hex|hexadecimal)\s+characters/,
            `${name} must state the exact pin length and encoding`
        );
        assert.match(document, /sha256\/\//, `${name} must document the cURL prefix`);
        assert.match(
            document,
            /standard\s+base64\s+\(not\s+base64url\)/,
            `${name} must require standard base64 at the cURL boundary`
        );
        assert.doesNotMatch(document, /hex or base64url/i, `${name} must not allow two pin encodings`);
        assert.doesNotMatch(document, /agent_certificate_pin/, `${name} must not retain the DER pin name`);
    }
});
