#!/bin/sh
#
# Install smoke test. This is a disposable macOS test and does not dispatch
# start/stop, which has separate Go unit/integration coverage:
#   - uses a temporary HOME and unique LaunchAgent labels
#   - builds the agent, a dummy HTTP service, and a signed smoke client
#   - installs the agent through packaging/install-agent.sh
#   - verifies unsigned rejection and signed host/services/health calls
#   - drives a delayed LM Studio load and verifies the terminal timeout
#
# It never uses privilege elevation and never touches the real agent label.

set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)

[ "$(uname -s)" = "Darwin" ] || {
    printf 'test-agent.sh: only runs on macOS\n' >&2
    exit 1
}
[ "$(id -u)" -ne 0 ] || {
    printf 'test-agent.sh: run as the service user, not root\n' >&2
    exit 1
}
for command in go openssl curl launchctl perl plutil lsof; do
    command -v "$command" >/dev/null 2>&1 || {
        printf 'test-agent.sh: missing required command: %s\n' "$command" >&2
        exit 1
    }
done

TEST_ROOT=$(mktemp -d "${TMPDIR:-/tmp}/nulaunchpad-agent-smoke.XXXXXX")
TEST_HOME="$TEST_ROOT/home"
AGENT_HOME="$TEST_HOME/Library/Application Support/NuLaunchpad/agent"
LOG_DIR="$TEST_HOME/Library/Logs/NuLaunchpad"
PLIST_DIR="$TEST_HOME/Library/LaunchAgents"
DOMAIN="gui/$(id -u)"
LABEL="com.nulaunchpad.agent.smoke.$$"
DUMMY_LABEL="$LABEL.llm"
DUMMY_PLIST="$PLIST_DIR/$DUMMY_LABEL.plist"

cleanup() {
    launchctl bootout "$DOMAIN/$LABEL" >/dev/null 2>&1 || true
    launchctl bootout "$DOMAIN/$DUMMY_LABEL" >/dev/null 2>&1 || true
    rm -rf "$TEST_ROOT"
}
trap cleanup EXIT HUP INT TERM

mkdir -p "$TEST_HOME" "$AGENT_HOME/certs" "$AGENT_HOME/keys" "$LOG_DIR" "$PLIST_DIR"

port_in_use() {
    lsof -nP -iTCP:"$1" -sTCP:LISTEN >/dev/null 2>&1
}

AGENT_PORT=$((20000 + ($$ % 20000)))
while port_in_use "$AGENT_PORT"; do
    AGENT_PORT=$((AGENT_PORT + 1))
done
DUMMY_PORT=$((AGENT_PORT + 1))
while port_in_use "$DUMMY_PORT"; do
    DUMMY_PORT=$((DUMMY_PORT + 1))
done

printf 'Building agent, dummy service, and smoke client...\n'
(
    cd "$ROOT"
    go build -o "$TEST_ROOT/nulaunchpad-agent" ./cmd/nulaunchpad-agent
    go build -o "$TEST_ROOT/dummy" ./testdata/dummy
    go build -o "$TEST_ROOT/smoke" ./testdata/smoke
)

printf 'Generating disposable TLS certificate...\n'
cat > "$TEST_ROOT/openssl.cnf" <<EOF
[req]
distinguished_name = dn
x509_extensions = v3_ca
prompt = no

[dn]
CN = 127.0.0.1

[v3_ca]
subjectAltName = IP:127.0.0.1
basicConstraints = critical,CA:TRUE
keyUsage = critical,digitalSignature,keyCertSign
extendedKeyUsage = serverAuth
EOF
openssl req -x509 -newkey rsa:2048 -nodes -days 1 \
    -config "$TEST_ROOT/openssl.cnf" \
    -keyout "$AGENT_HOME/certs/agent.key" \
    -out "$AGENT_HOME/certs/agent.crt" >/dev/null 2>&1
chmod 600 "$AGENT_HOME/certs/agent.key"
chmod 644 "$AGENT_HOME/certs/agent.crt"

# Public test secret: 32 bytes of 00..1f, unpadded base64url.
printf '%s' 'AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8' \
    > "$AGENT_HOME/keys/nlp-smoke-1"
chmod 600 "$AGENT_HOME/keys/nlp-smoke-1"

cat > "$TEST_ROOT/config.toml" <<EOF
listen = "127.0.0.1:$AGENT_PORT"
tls_cert_file = "$AGENT_HOME/certs/agent.crt"
tls_key_file = "$AGENT_HOME/certs/agent.key"
nonce_file = "$AGENT_HOME/nonces.jsonl"
operation_file = "$TEST_ROOT/operations.json"
audit_file = "$TEST_ROOT/audit.jsonl"

[[keys]]
id = "nlp-smoke-1"
secret_file = "$AGENT_HOME/keys/nlp-smoke-1"

[[services]]
id = "smoke-http"
name = "Smoke HTTP service"
kind = "http"
actions = ["health"]

[services.health]
url = "http://127.0.0.1:$DUMMY_PORT/health"
expected_status = 200
timeout_ms = 2000

[[services]]
id = "smoke-models"
name = "Smoke LM Studio"
kind = "http"
actions = ["models", "load"]

[services.models]
url = "http://127.0.0.1:$DUMMY_PORT/api/v0/models"
timeout_ms = 2000
load_timeout_ms = 5000

[[services]]
id = "smoke-launchd"
name = "Smoke launchd service"
kind = "launchd"
label = "$DUMMY_LABEL"
plist = "$DUMMY_PLIST"
actions = ["health"]

[services.health]
url = "http://127.0.0.1:$DUMMY_PORT/health"
expected_status = 200
timeout_ms = 2000
EOF

cat > "$DUMMY_PLIST" <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN"
  "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>$DUMMY_LABEL</string>
    <key>ProgramArguments</key>
    <array>
        <string>$TEST_ROOT/dummy</string>
        <string>-addr</string>
        <string>127.0.0.1:$DUMMY_PORT</string>
        <string>-load-delay</string>
        <string>30s</string>
    </array>
    <key>RunAtLoad</key>
    <false/>
    <key>KeepAlive</key>
    <false/>
    <key>ProcessType</key>
    <string>Interactive</string>
    <key>ExitTimeOut</key>
    <integer>5</integer>
    <key>StandardOutPath</key>
    <string>$LOG_DIR/smoke-llm.out.log</string>
    <key>StandardErrorPath</key>
    <string>$LOG_DIR/smoke-llm.err.log</string>
</dict>
</plist>
EOF
plutil -lint "$DUMMY_PLIST" >/dev/null

printf 'Bootstrapping dummy HTTP service...\n'
launchctl bootstrap "$DOMAIN" "$DUMMY_PLIST"
launchctl kickstart "$DOMAIN/$DUMMY_LABEL"

i=0
while [ "$i" -lt 40 ]; do
    if curl -fsS "http://127.0.0.1:$DUMMY_PORT/health" >/dev/null 2>&1; then
        break
    fi
    i=$((i + 1))
    sleep 0.25
done
[ "$i" -lt 40 ] || {
    printf 'test-agent.sh: dummy service did not become healthy\n' >&2
    exit 1
}

printf 'Installing agent through packaging/install-agent.sh...\n'
if ! HOME="$TEST_HOME" "$ROOT/packaging/install-agent.sh" \
    --binary "$TEST_ROOT/nulaunchpad-agent" \
    --config "$TEST_ROOT/config.toml" \
    --label "$LABEL" >"$TEST_ROOT/install.log" 2>&1; then
    cat "$TEST_ROOT/install.log" >&2
    exit 1
fi
if ! grep -q 'Verified signed /v1/host' "$TEST_ROOT/install.log"; then
    printf 'test-agent.sh: installer did not run the signed host check\n' >&2
    cat "$TEST_ROOT/install.log" >&2
    exit 1
fi

printf 'Checking the installer refuses the installed config as its source...\n'
if HOME="$TEST_HOME" "$ROOT/packaging/install-agent.sh" \
    --binary "$TEST_ROOT/nulaunchpad-agent" \
    --config "$AGENT_HOME/config.toml" \
    --label "$LABEL" >"$TEST_ROOT/reject.log" 2>&1; then
    printf 'test-agent.sh: installer accepted the installed config as its source\n' >&2
    exit 1
fi
if ! grep -q 'installed config' "$TEST_ROOT/reject.log"; then
    printf 'test-agent.sh: installer did not explain the installed-config rejection\n' >&2
    exit 1
fi
if ! launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; then
    printf 'test-agent.sh: rejected reinstall stopped the running agent\n' >&2
    exit 1
fi

printf 'Checking the installer rejects an invalid replacement before stopping the agent...\n'
cp "$TEST_ROOT/config.toml" "$TEST_ROOT/bad-config.toml"
perl -pi -e "s/^listen = .*/listen = \"0.0.0.0:$AGENT_PORT\"/" "$TEST_ROOT/bad-config.toml"
if HOME="$TEST_HOME" "$ROOT/packaging/install-agent.sh" \
    --binary "$TEST_ROOT/nulaunchpad-agent" \
    --config "$TEST_ROOT/bad-config.toml" \
    --label "$LABEL" >"$TEST_ROOT/bad-config.log" 2>&1; then
    printf 'test-agent.sh: installer accepted an invalid replacement config\n' >&2
    exit 1
fi
if ! grep -q 'rejected the configuration' "$TEST_ROOT/bad-config.log"; then
    printf 'test-agent.sh: installer did not report the invalid replacement config\n' >&2
    exit 1
fi
if ! launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; then
    printf 'test-agent.sh: invalid replacement config stopped the running agent\n' >&2
    exit 1
fi
code=$(curl -sS --cacert "$AGENT_HOME/certs/agent.crt" -o /dev/null \
    -w '%{http_code}' "https://127.0.0.1:$AGENT_PORT/v1/host" 2>/dev/null || true)
if [ "$code" != "401" ]; then
    printf 'test-agent.sh: running agent stopped serving after invalid config (http %s)\n' "$code" >&2
    exit 1
fi
if ! cmp -s "$AGENT_HOME/bin/nulaunchpad-agent" "$TEST_ROOT/nulaunchpad-agent"; then
    printf 'test-agent.sh: invalid replacement config changed the installed binary\n' >&2
    exit 1
fi

[ -x "$AGENT_HOME/bin/nulaunchpad-agent" ] || {
    printf 'test-agent.sh: installed agent binary is not executable\n' >&2
    exit 1
}
[ -f "$PLIST_DIR/$LABEL.plist" ] || {
    printf 'test-agent.sh: installed agent plist is missing\n' >&2
    exit 1
}
if grep -q 'REPLACE_ME\|nlp-smoke-1' "$PLIST_DIR/$LABEL.plist"; then
    printf 'test-agent.sh: installed plist contains a placeholder or secret\n' >&2
    exit 1
fi

i=0
while [ "$i" -lt 40 ]; do
    code=$(curl -sS --cacert "$AGENT_HOME/certs/agent.crt" -o /dev/null \
        -w '%{http_code}' "https://127.0.0.1:$AGENT_PORT/v1/host" 2>/dev/null || true)
    if [ "$code" = "401" ]; then
        break
    fi
    i=$((i + 1))
    sleep 0.25
done
[ "$i" -lt 40 ] || {
    printf 'test-agent.sh: agent did not start or did not reject an unsigned request\n' >&2
    exit 1
}

printf 'Exercising signed read-only endpoints...\n'
"$TEST_ROOT/smoke" \
    -base "https://127.0.0.1:$AGENT_PORT" \
    -ca "$AGENT_HOME/certs/agent.crt" \
    -key-id nlp-smoke-1 \
    -secret-file "$AGENT_HOME/keys/nlp-smoke-1" \
    -http-service smoke-http \
    -launchd-service smoke-launchd \
    -models-service smoke-models

printf 'Checking automatic rollback after a failed signed /v1/host check...\n'
cat > "$TEST_ROOT/failing-agent" <<'EOF'
#!/bin/sh
case " $* " in
    *" -validate-config "*) exit 0 ;;
esac
exit 1
EOF
chmod 700 "$TEST_ROOT/failing-agent"

if HOME="$TEST_HOME" "$ROOT/packaging/install-agent.sh" \
    --binary "$TEST_ROOT/failing-agent" \
    --config "$TEST_ROOT/config.toml" \
    --label "$LABEL" >"$TEST_ROOT/rollback.log" 2>&1; then
    printf 'test-agent.sh: installer accepted a replacement that failed verification\n' >&2
    exit 1
fi
if ! grep -q 'signed /v1/host verification failed' "$TEST_ROOT/rollback.log"; then
    printf 'test-agent.sh: installer did not report the signed host verification failure\n' >&2
    exit 1
fi
if ! grep -q 'rollback restored the previous agent' "$TEST_ROOT/rollback.log"; then
    printf 'test-agent.sh: installer did not report a completed rollback\n' >&2
    cat "$TEST_ROOT/rollback.log" >&2
    exit 1
fi
if ! cmp -s "$AGENT_HOME/bin/nulaunchpad-agent" "$TEST_ROOT/nulaunchpad-agent"; then
    printf 'test-agent.sh: rollback did not restore the previous binary\n' >&2
    exit 1
fi
if ! cmp -s "$AGENT_HOME/config.toml" "$TEST_ROOT/config.toml"; then
    printf 'test-agent.sh: rollback did not restore the previous config\n' >&2
    exit 1
fi

i=0
while [ "$i" -lt 40 ]; do
    code=$(curl -sS --cacert "$AGENT_HOME/certs/agent.crt" -o /dev/null \
        -w '%{http_code}' "https://127.0.0.1:$AGENT_PORT/v1/host" 2>/dev/null || true)
    if [ "$code" = "401" ]; then
        break
    fi
    i=$((i + 1))
    sleep 0.25
done
[ "$i" -lt 40 ] || {
    printf 'test-agent.sh: rolled-back agent did not start\n' >&2
    exit 1
}

"$TEST_ROOT/smoke" \
    -base "https://127.0.0.1:$AGENT_PORT" \
    -ca "$AGENT_HOME/certs/agent.crt" \
    -key-id nlp-smoke-1 \
    -secret-file "$AGENT_HOME/keys/nlp-smoke-1" \
    -http-service smoke-http \
    -launchd-service smoke-launchd \
    -models-service smoke-models
printf 'Rollback smoke: OK\n'

printf 'Checking --no-start leaves the running agent untouched...\n'
before_pid=$(launchctl print "$DOMAIN/$LABEL" | awk '/pid =/ {print $3; exit}')
if [ -z "$before_pid" ]; then
    printf 'test-agent.sh: could not read the running agent PID\n' >&2
    exit 1
fi
if ! HOME="$TEST_HOME" "$ROOT/packaging/install-agent.sh" \
    --binary "$TEST_ROOT/nulaunchpad-agent" \
    --config "$TEST_ROOT/config.toml" \
    --label "$LABEL" \
    --no-start >"$TEST_ROOT/no-start.log" 2>&1; then
    cat "$TEST_ROOT/no-start.log" >&2
    exit 1
fi
if ! grep -q 'Skipped launchctl bootstrap' "$TEST_ROOT/no-start.log"; then
    printf 'test-agent.sh: --no-start did not report the skipped bootstrap\n' >&2
    exit 1
fi
after_pid=$(launchctl print "$DOMAIN/$LABEL" | awk '/pid =/ {print $3; exit}')
if [ "$before_pid" != "$after_pid" ]; then
    printf 'test-agent.sh: --no-start restarted the running agent (%s -> %s)\n' "$before_pid" "$after_pid" >&2
    exit 1
fi
printf 'No-start smoke: OK\n'

printf 'Install smoke test: OK\n'
