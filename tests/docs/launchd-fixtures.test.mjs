import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';

const root = new URL('../../host-agent/testdata/launchctl/', import.meta.url);

async function fixture(name) {
    return readFile(new URL(name, root), 'utf8');
}

const readme = await fixture('README.md');

test('the fixture README records the waiting/throttled exception without synthetic data', () => {
    assert.match(readme, /Deliberate exception: `waiting` and `throttled`/);
    assert.match(readme, /no synthetic fixture is\s+permitted/i);
    assert.match(readme, /first four reported `state = not running`/);
    assert.match(readme, /crash loops reported\s+`state = spawn scheduled`/);
});

test('the captured launchd fixtures retain their distinguishing state lines', async () => {
    const [running, idle, exitZero, exitSeven, spawnScheduled, notFound] = await Promise.all([
        fixture('running.txt'),
        fixture('idle.txt'),
        fixture('exit-0.txt'),
        fixture('exit-7.txt'),
        fixture('spawn-scheduled.txt'),
        fixture('not-found.txt')
    ]);

    assert.match(running, /^\tstate = running$/m);
    assert.match(running, /^\tpid = 12345$/m);

    assert.match(idle, /^\tstate = not running$/m);
    assert.match(idle, /^\truns = 0$/m);
    assert.match(idle, /^\tlast exit code = \(never exited\)$/m);

    assert.match(exitZero, /^\tstate = not running$/m);
    assert.match(exitZero, /^\tlast exit code = 0$/m);
    assert.match(exitSeven, /^\tlast exit code = 7$/m);

    assert.match(spawnScheduled, /^\tstate = spawn scheduled$/m);
    assert.match(spawnScheduled, /^\tlast exit code = 1$/m);

    assert.match(notFound, /Could not find service "com\.nulaunchpad\.fixture\.missing"/);
});
