#!/bin/bash
set -euo pipefail

# Installs the gateway Caddy from this directory as a per-user LaunchAgent.
# No sudo: the listener is loopback-only and gateway.env belongs to the user
# who runs it. Idempotent; re-running updates the files and restarts the agent.
#
#   deploy/gateway/caddy/install-macos.sh --binary /tmp/caddy-ratelimit
#   deploy/gateway/caddy/install-macos.sh --no-start     # files and plist only
#   deploy/gateway/caddy/install-macos.sh --uninstall
#
# It does not build Caddy (use build.sh), generate client keys (use
# client-key.sh), or touch LiteLLM, cloudflared, or the Access application.

LABEL="com.nulaunchpad.llm-caddy"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
GATEWAY_HOME="${GATEWAY_HOME:-$HOME/Library/Application Support/NuLaunchpad/gateway}"
LAUNCH_AGENTS="${LAUNCH_AGENTS:-$HOME/Library/LaunchAgents}"
BINARY=""
START=1
ACTION="install"
PLIST="$LAUNCH_AGENTS/$LABEL.plist"

usage() {
  sed -n '4,15p' "$0" | sed 's/^# \{0,1\}//'
  cat <<'EOF'

Options:
  --gateway-home DIR   install directory (default: ~/Library/Application Support/NuLaunchpad/gateway)
  --launch-agents DIR  LaunchAgent directory (default: ~/Library/LaunchAgents)
  --binary PATH        Caddy binary built by build.sh; required unless one is already installed
  --no-start           install files and the plist, but do not load the agent
  --uninstall          unload the agent and remove its plist; leaves the install directory
  -h, --help           this text
EOF
}

fail() { echo "error: $*" >&2; exit 1; }

while [ $# -gt 0 ]; do
  case "$1" in
    --gateway-home) GATEWAY_HOME="${2:?--gateway-home needs a value}"; shift 2 ;;
    --launch-agents) LAUNCH_AGENTS="${2:?--launch-agents needs a value}"; shift 2 ;;
    --binary) BINARY="${2:?--binary needs a value}"; shift 2 ;;
    --no-start) START=0; shift ;;
    --uninstall) ACTION="uninstall"; shift ;;
    -h|--help) usage; exit 0 ;;
    *) fail "unknown argument: $1 (try --help)" ;;
  esac
done

PLIST="$LAUNCH_AGENTS/$LABEL.plist"
ENV_FILE="$GATEWAY_HOME/gateway.env"
CADDY_BIN="$GATEWAY_HOME/bin/caddy"

[ "$(uname -s)" = "Darwin" ] || fail "this installer is macOS-only"
command -v launchctl >/dev/null || fail "launchctl is required"
command -v plutil >/dev/null || fail "plutil is required"

if [ "$ACTION" = "uninstall" ]; then
  launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
  rm -f "$PLIST"
  cat <<EOF
Removed $LABEL from $(id -u)'s launchd domain and deleted $PLIST.

Left in place, because it holds private configuration:
  $GATEWAY_HOME
Remove that directory only if the gateway is being retired.
EOF
  exit 0
fi

if [ -n "$BINARY" ]; then
  [ -x "$BINARY" ] || fail "--binary $BINARY is not executable"
elif [ ! -x "$CADDY_BIN" ]; then
  fail "no Caddy binary at $CADDY_BIN; pass --binary PATH from deploy/gateway/caddy/build.sh"
fi
[ -f "$SCRIPT_DIR/Caddyfile" ] || fail "missing $SCRIPT_DIR/Caddyfile"
[ -f "$SCRIPT_DIR/run-caddy.sh" ] || fail "missing $SCRIPT_DIR/run-caddy.sh"
[ -f "$SCRIPT_DIR/launchd/$LABEL.plist" ] || fail "missing launchd template"

install -d -m 700 "$GATEWAY_HOME" "$GATEWAY_HOME/bin" "$LAUNCH_AGENTS"
install -m 644 "$SCRIPT_DIR/Caddyfile" "$GATEWAY_HOME/Caddyfile"
install -m 755 "$SCRIPT_DIR/run-caddy.sh" "$GATEWAY_HOME/run-caddy.sh"
if [ -n "$BINARY" ]; then
  install -m 755 "$BINARY" "$CADDY_BIN"
fi

"$CADDY_BIN" list-modules | grep -qx 'http.handlers.rate_limit' ||
  fail "$CADDY_BIN has no rate_limit module; build it with build.sh"

CREATED_ENV=0
if [ ! -e "$ENV_FILE" ]; then
  install -m 600 "$SCRIPT_DIR/../gateway.env.example" "$ENV_FILE"
  CREATED_ENV=1
fi
chmod 600 "$ENV_FILE"

if grep -q 'REPLACE_WITH' "$ENV_FILE"; then
  echo "warning: $ENV_FILE still has placeholders; skipping config validation" >&2
else
  # shellcheck disable=SC1090
  ( set -a; . "$ENV_FILE"; set +a
    "$CADDY_BIN" validate --config "$GATEWAY_HOME/Caddyfile" --adapter caddyfile >/dev/null ) ||
    fail "the Caddyfile does not validate with $ENV_FILE"
fi

sed -e "s|__GATEWAY_HOME__|$GATEWAY_HOME|g" \
    -e "s|__HOME__|$HOME|g" \
    "$SCRIPT_DIR/launchd/$LABEL.plist" > "$PLIST"
chmod 644 "$PLIST"
plutil -lint "$PLIST" >/dev/null

if [ "$START" -eq 0 ]; then
  cat <<EOF
Installed to $GATEWAY_HOME and rendered $PLIST.

Not started (--no-start). Start it with:
  launchctl bootstrap gui/$(id -u) "$PLIST"
EOF
  exit 0
fi

# Restart rather than reload: a reload would keep the old process environment.
launchctl bootout "gui/$(id -u)/$LABEL" 2>/dev/null || true
launchctl bootstrap "gui/$(id -u)" "$PLIST" ||
  fail "launchctl bootstrap failed; check $GATEWAY_HOME/caddy.log"

for _ in $(seq 1 20); do
  code="$(curl -s -o /dev/null -w '%{http_code}' --max-time 2 http://127.0.0.1:18080/health || true)"
  [ "$code" = "200" ] && break
  sleep 1
done

cat <<EOF
Installed and started $LABEL.

  gateway home: $GATEWAY_HOME
  binary:       $CADDY_BIN
  plist:        $PLIST
  log:          $GATEWAY_HOME/caddy.log

  /health -> ${code:-no response}

Reload a changed Caddyfile without restarting:
  $CADDY_BIN reload --config "$GATEWAY_HOME/Caddyfile" --adapter caddyfile
Restart after editing gateway.env (the process environment is read at start):
  launchctl kickstart -k gui/$(id -u)/$LABEL
EOF

if [ "$CREATED_ENV" -eq 1 ]; then
  echo
  echo "Created $ENV_FILE from gateway.env.example; replace both client hashes"
  echo "with deploy/gateway/caddy/client-key.sh output, then restart the agent."
fi
