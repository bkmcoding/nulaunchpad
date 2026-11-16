import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';

const root = new URL('../../', import.meta.url);
const read = (path) => readFile(new URL(path, root), 'utf8');

const [packageJson, plist, installer, smoke, builder] = await Promise.all([
    read('package.json'),
    read('host-agent/packaging/com.nulaunchpad.agent.plist'),
    read('host-agent/packaging/install-agent.sh'),
    read('host-agent/packaging/test-agent.sh'),
    read('host-agent/packaging/build-agent.sh'),
]);

test('the agent packaging stays outside the Panel extension archive', () => {
    const scripts = JSON.parse(packageJson).scripts;
    assert.equal(typeof scripts.package, 'string');
    assert.doesNotMatch(scripts.package, /host-agent|host_agent|packaging/);
    assert.match(scripts.package, /src\/Services/);
});

test('the agent plist starts a per-user, read-only process without secrets', () => {
    assert.match(plist, /<key>RunAtLoad<\/key>\s*<true\/>/);
    assert.match(plist, /<key>KeepAlive<\/key>\s*<true\/>/);
    assert.match(plist, /<key>ProcessType<\/key>\s*<string>Background<\/string>/);
    assert.match(plist, /<key>ExitTimeOut<\/key>\s*<integer>10<\/integer>/);
    assert.match(plist, /Library\/Application Support\/NuLaunchpad\/agent\/bin\/nulaunchpad-agent/);
    assert.match(plist, /Library\/Logs\/NuLaunchpad\/agent\.out\.log/);
    assert.doesNotMatch(plist, /X-NLP|secret|REPLACE_ME/);
    assert.doesNotMatch(plist, /start|stop/);
});

test('the installer uses the gui domain and does not escalate privileges', () => {
    assert.match(installer, /launchctl bootstrap "\$DOMAIN" "\$PLIST"/);
    assert.match(installer, /plutil -lint/);
    assert.match(installer, /--no-start/);
    assert.doesNotMatch(installer, /launchctl load/);
    assert.doesNotMatch(installer, /sudo/);
    assert.doesNotMatch(installer, /\/Library\/LaunchDaemons/);
});

test('the smoke test uses disposable labels and exercises both health paths', () => {
    assert.match(smoke, /com\.nulaunchpad\.agent\.smoke\.\$\$/);
    assert.match(smoke, /HOME="\$TEST_HOME"/);
    assert.match(smoke, /testdata\/dummy/);
    assert.match(smoke, /testdata\/smoke/);
    assert.match(smoke, /smoke-http/);
    assert.match(smoke, /smoke-launchd/);
    assert.match(smoke, /\/v1\/host/);
    assert.match(smoke, /curl /);
    assert.match(smoke, /launchctl bootout/);
});

test('the standalone agent builder makes a separate macOS archive', () => {
    assert.match(builder, /nulaunchpad-agent-darwin-universal\.tar\.gz/);
    assert.match(builder, /lipo -create/);
    assert.match(builder, /GOARCH=arm64/);
    assert.match(builder, /GOARCH=amd64/);
    assert.match(builder, /-C "\$STAGE" \./);
});
