#!/bin/sh
#
# Install the NuLaunchpad host agent as a per-user LaunchAgent.
# Run this as the service user; it never uses privilege elevation.
#
# The binary, config, certificate, key files, and directories are owned by the
# current user. This script does not create secrets or certificates.

set -eu

usage() {
    cat <<'EOF'
Usage: install-agent.sh --binary PATH --config PATH [--label LABEL] [--no-start]

Install the agent binary and config under
~/Library/Application Support/NuLaunchpad/agent, render the LaunchAgent plist
with the current HOME, and bootstrap it in gui/$(id -u).

  --binary PATH   Compiled nulaunchpad-agent binary
  --config PATH   Agent TOML config; it must already reference installed
                  certificate, key, nonce, audit, and key files
  --label LABEL   LaunchAgent label (default: com.nulaunchpad.agent)
  --no-start      Install files without bootstrapping the agent
EOF
}

die() {
    printf 'install-agent.sh: %s\n' "$*" >&2
    exit 1
}

BINARY=""
CONFIG=""
LABEL="${NLP_AGENT_LABEL:-com.nulaunchpad.agent}"
START=1

while [ "$#" -gt 0 ]; do
    case "$1" in
        --binary)
            [ "$#" -ge 2 ] || die "--binary needs a value"
            BINARY=$2
            shift 2
            ;;
        --config)
            [ "$#" -ge 2 ] || die "--config needs a value"
            CONFIG=$2
            shift 2
            ;;
        --label)
            [ "$#" -ge 2 ] || die "--label needs a value"
            LABEL=$2
            shift 2
            ;;
        --no-start)
            START=0
            shift
            ;;
        -h|--help)
            usage
            exit 0
            ;;
        *)
            die "unknown argument: $1"
            ;;
    esac
done

[ -n "$BINARY" ] || die "--binary is required"
[ -n "$CONFIG" ] || die "--config is required"
[ "$(uname -s)" = "Darwin" ] || die "this installer only supports macOS"
[ "$(id -u)" -ne 0 ] || die "run as the service user, not root"
[ -n "${HOME:-}" ] || die "HOME is not set"
case "$HOME" in
    /*) ;;
    *) die "HOME must be an absolute path" ;;
esac

case "$LABEL" in
    ""|*[!A-Za-z0-9._-]*) die "invalid LaunchAgent label: $LABEL" ;;
esac
case "$LABEL" in
    com.nulaunchpad.agent|com.nulaunchpad.agent.*) ;;
    *) die "label must be com.nulaunchpad.agent or start with com.nulaunchpad.agent." ;;
esac

[ -f "$BINARY" ] || die "binary does not exist: $BINARY"
[ -x "$BINARY" ] || die "binary is not executable: $BINARY"
[ -f "$CONFIG" ] || die "config does not exist: $CONFIG"
[ -r "$CONFIG" ] || die "config is not readable: $CONFIG"
if grep -q 'REPLACE_ME' "$CONFIG"; then
    die "config still contains REPLACE_ME: $CONFIG"
fi

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
TEMPLATE="$SCRIPT_DIR/com.nulaunchpad.agent.plist"
[ -f "$TEMPLATE" ] || die "plist template not found: $TEMPLATE"

AGENT_HOME="$HOME/Library/Application Support/NuLaunchpad/agent"
AGENT_BIN="$AGENT_HOME/bin/nulaunchpad-agent"
AGENT_CONFIG="$AGENT_HOME/config.toml"
PLIST_DIR="$HOME/Library/LaunchAgents"

# Refuse before the bootout below. Using the installed config as the source
# would otherwise stop the running agent and then fail in install(1).
if [ "$CONFIG" -ef "$AGENT_CONFIG" ]; then
    die "refusing to use the installed config as --config source; pass the source config instead: $CONFIG"
fi

PLIST="$PLIST_DIR/$LABEL.plist"
LOG_DIR="$HOME/Library/Logs/NuLaunchpad"
DOMAIN="gui/$(id -u)"

umask 077
mkdir -p "$AGENT_HOME/bin" "$AGENT_HOME/keys" "$PLIST_DIR" "$LOG_DIR"
chmod 700 "$AGENT_HOME" "$AGENT_HOME/bin" "$AGENT_HOME/keys" "$LOG_DIR"

if launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; then
    launchctl bootout "$DOMAIN/$LABEL"
fi

install -m 0700 "$BINARY" "$AGENT_BIN"
install -m 0600 "$CONFIG" "$AGENT_CONFIG"

escape_sed() {
    printf '%s' "$1" | sed 's/[&|]/\\&/g'
}

HOME_SED=$(escape_sed "$HOME")
LABEL_SED=$(escape_sed "$LABEL")
RENDERED="$PLIST.tmp.$$"
trap 'rm -f "$RENDERED"' EXIT HUP INT TERM
sed -e "s|__HOME__|$HOME_SED|g" -e "s|__LABEL__|$LABEL_SED|g" "$TEMPLATE" > "$RENDERED"
plutil -lint "$RENDERED" >/dev/null
install -m 0600 "$RENDERED" "$PLIST"
rm -f "$RENDERED"
trap - EXIT HUP INT TERM

printf 'Installed agent binary: %s\n' "$AGENT_BIN"
printf 'Installed agent config: %s\n' "$AGENT_CONFIG"
printf 'Installed LaunchAgent: %s\n' "$PLIST"

if [ "$START" -eq 0 ]; then
    printf 'Skipped launchctl bootstrap (--no-start).\n'
    exit 0
fi

launchctl bootstrap "$DOMAIN" "$PLIST"
launchctl print "$DOMAIN/$LABEL" >/dev/null
printf 'Bootstrapped %s/%s\n' "$DOMAIN" "$LABEL"
