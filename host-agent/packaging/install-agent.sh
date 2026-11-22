#!/bin/sh
#
# Install the NuLaunchpad host agent as a per-user LaunchAgent.
# Run this as the service user; it never uses privilege elevation.
#
# The install is transactional. The new binary must validate the new config
# before the running agent is stopped. The current binary, config, and plist
# are backed up, and a failed bootstrap or signed /v1/host check restores them
# and restarts the previous agent automatically.
#
# The binary, config, certificate, key files, and directories are owned by the
# current user. This script does not create secrets or certificates.

set -eu

usage() {
    cat <<'EOF'
Usage: install-agent.sh --binary PATH --config PATH [--label LABEL] [--no-start]
                        [--ca PATH] [--verify-url URL]

Install the agent binary and config under
~/Library/Application Support/NuLaunchpad/agent, render the LaunchAgent plist
with the current HOME, and bootstrap it in gui/$(id -u).

  --binary PATH    Compiled nulaunchpad-agent binary
  --config PATH    Agent TOML config; it must already reference installed
                   certificate, key, nonce, audit, and key files
  --label LABEL    LaunchAgent label (default: com.nulaunchpad.agent)
  --no-start       Install files only; leave any running agent untouched and
                   skip the signed /v1/host check
  --ca PATH        Additional CA bundle for the signed check; system roots and
                   the configured TLS certificate are trusted by default
  --verify-url URL Base URL for the signed check (default: https://<listen>)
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
CA=""
VERIFY_URL=""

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
        --ca)
            [ "$#" -ge 2 ] || die "--ca needs a value"
            CA=$2
            shift 2
            ;;
        --verify-url)
            [ "$#" -ge 2 ] || die "--verify-url needs a value"
            VERIFY_URL=$2
            shift 2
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
if [ -n "$CA" ]; then
    [ -f "$CA" ] || die "--ca does not exist: $CA"
    [ -r "$CA" ] || die "--ca is not readable: $CA"
fi
if [ -n "$VERIFY_URL" ]; then
    case "$VERIFY_URL" in
        https://*) ;;
        *) die "--verify-url must start with https://" ;;
    esac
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

CHANGED=0
COMMITTED=0
BACKUP_DIR=""
STAGE_BIN=""
STAGE_CONFIG=""
RENDERED=""
VERIFY_LOG=""
HAD_BINARY=0
HAD_CONFIG=0
HAD_PLIST=0
HAD_SERVICE=0
SERVICE_STOPPED=0
SERVICE_STARTED=0

remove_if_set() {
    [ -z "$1" ] || rm -f "$1"
}

rollback() {
    rollback_failed=0
    printf 'install-agent.sh: installation failed; rolling back...\n' >&2

    if [ "$SERVICE_STOPPED" -eq 1 ] || [ "$SERVICE_STARTED" -eq 1 ]; then
        launchctl bootout "$DOMAIN/$LABEL" >/dev/null 2>&1 || true
    fi

    if [ "$HAD_BINARY" -eq 1 ]; then
        install -m 0700 "$BACKUP_DIR/nulaunchpad-agent" "$AGENT_BIN" || rollback_failed=1
    else
        rm -f "$AGENT_BIN"
    fi

    if [ "$HAD_CONFIG" -eq 1 ]; then
        install -m 0600 "$BACKUP_DIR/config.toml" "$AGENT_CONFIG" || rollback_failed=1
    else
        rm -f "$AGENT_CONFIG"
    fi

    if [ "$HAD_PLIST" -eq 1 ]; then
        install -m 0600 "$BACKUP_DIR/plist" "$PLIST" || rollback_failed=1
    else
        rm -f "$PLIST"
    fi

    if [ "$HAD_SERVICE" -eq 1 ] && [ "$SERVICE_STOPPED" -eq 1 ]; then
        if [ "$HAD_PLIST" -eq 1 ]; then
            launchctl bootstrap "$DOMAIN" "$PLIST" >/dev/null 2>&1 || rollback_failed=1
            launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1 || rollback_failed=1
        else
            printf 'install-agent.sh: previous LaunchAgent plist is unavailable; cannot restart it\n' >&2
            rollback_failed=1
        fi
    fi

    if [ "$rollback_failed" -eq 0 ]; then
        printf 'install-agent.sh: rollback restored the previous agent\n' >&2
        if [ -n "$BACKUP_DIR" ]; then
            rm -rf "$BACKUP_DIR"
            BACKUP_DIR=""
        fi
    else
        printf 'install-agent.sh: rollback was incomplete; backup kept at %s\n' "$BACKUP_DIR" >&2
    fi
}

cleanup() {
    status=$?
    trap - EXIT

    if [ "$CHANGED" -eq 1 ] && [ "$COMMITTED" -eq 0 ]; then
        rollback
    fi

    remove_if_set "$STAGE_BIN"
    remove_if_set "$STAGE_CONFIG"
    remove_if_set "$RENDERED"

    if [ "$COMMITTED" -eq 1 ] || [ "$CHANGED" -eq 0 ]; then
        if [ -n "$BACKUP_DIR" ]; then
            rm -rf "$BACKUP_DIR"
        fi
    fi

    exit "$status"
}

trap cleanup EXIT
trap 'exit 1' HUP INT TERM

# Validate the replacement and its key/TLS/launchd references before taking
# the running agent down. This runs the new binary with the source config.
if ! "$BINARY" -config "$CONFIG" -validate-config >/dev/null; then
    die "the new binary rejected the configuration: $CONFIG"
fi
printf 'Validated configuration: %s\n' "$CONFIG"

escape_sed() {
    printf '%s' "$1" | sed 's/[&|]/\\&/g'
}

HOME_SED=$(escape_sed "$HOME")
LABEL_SED=$(escape_sed "$LABEL")
RENDERED="$PLIST.tmp.$$"
sed -e "s|__HOME__|$HOME_SED|g" -e "s|__LABEL__|$LABEL_SED|g" "$TEMPLATE" > "$RENDERED"
if ! plutil -lint "$RENDERED" >/dev/null; then
    remove_if_set "$RENDERED"
    RENDERED=""
    die "rendered LaunchAgent plist is invalid"
fi
chmod 0600 "$RENDERED"
printf 'Validated LaunchAgent plist\n'

# Keep a private backup next to the installed files. It is removed after a
# successful commit and retained only if rollback itself cannot complete.
BACKUP_DIR=$(mktemp -d "$AGENT_HOME/.install-backup.XXXXXX")
if [ -f "$AGENT_BIN" ]; then
    cp -p "$AGENT_BIN" "$BACKUP_DIR/nulaunchpad-agent"
    HAD_BINARY=1
fi
if [ -f "$AGENT_CONFIG" ]; then
    cp -p "$AGENT_CONFIG" "$BACKUP_DIR/config.toml"
    HAD_CONFIG=1
fi
if [ -f "$PLIST" ]; then
    cp -p "$PLIST" "$BACKUP_DIR/plist"
    HAD_PLIST=1
fi
if launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; then
    HAD_SERVICE=1
fi
VERIFY_LOG="$BACKUP_DIR/verify.log"
printf 'Backed up existing agent files\n'

# Stage the replacements beside their destinations so the final moves are
# same-directory renames.
STAGE_BIN="$AGENT_BIN.new.$$"
install -m 0700 "$BINARY" "$STAGE_BIN"
STAGE_CONFIG="$AGENT_CONFIG.new.$$"
install -m 0600 "$CONFIG" "$STAGE_CONFIG"

if [ "$START" -eq 1 ] && [ "$HAD_SERVICE" -eq 1 ]; then
    if ! launchctl bootout "$DOMAIN/$LABEL"; then
        if launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; then
            die "could not stop the running agent; no files were replaced"
        fi
    fi
    SERVICE_STOPPED=1
    CHANGED=1
    printf 'Stopped the previous agent\n'
elif [ "$START" -eq 0 ]; then
    printf '%s\n' '--no-start: leaving any running agent untouched'
fi

CHANGED=1
mv -f "$STAGE_BIN" "$AGENT_BIN"
STAGE_BIN=""
mv -f "$STAGE_CONFIG" "$AGENT_CONFIG"
STAGE_CONFIG=""
mv -f "$RENDERED" "$PLIST"
RENDERED=""

if [ "$START" -eq 0 ]; then
    COMMITTED=1
    printf 'Installed agent binary: %s\n' "$AGENT_BIN"
    printf 'Installed agent config: %s\n' "$AGENT_CONFIG"
    printf 'Installed LaunchAgent: %s\n' "$PLIST"
    printf 'Skipped launchctl bootstrap and signed /v1/host verification (--no-start).\n'
    exit 0
fi

printf 'Bootstrapping %s/%s...\n' "$DOMAIN" "$LABEL"
SERVICE_STARTED=1
if ! launchctl bootstrap "$DOMAIN" "$PLIST"; then
    die "launchctl bootstrap failed"
fi
if ! launchctl print "$DOMAIN/$LABEL" >/dev/null; then
    die "launchctl did not load the new agent"
fi
printf 'Bootstrapped %s/%s\n' "$DOMAIN" "$LABEL"

verify_host() {
    if [ -n "$CA" ]; then
        if [ -n "$VERIFY_URL" ]; then
            "$AGENT_BIN" -config "$AGENT_CONFIG" -verify-host -verify-ca "$CA" -verify-url "$VERIFY_URL"
        else
            "$AGENT_BIN" -config "$AGENT_CONFIG" -verify-host -verify-ca "$CA"
        fi
    elif [ -n "$VERIFY_URL" ]; then
        "$AGENT_BIN" -config "$AGENT_CONFIG" -verify-host -verify-url "$VERIFY_URL"
    else
        "$AGENT_BIN" -config "$AGENT_CONFIG" -verify-host
    fi
}

printf 'Verifying signed GET /v1/host...\n'
verified=0
attempt=0
while [ "$attempt" -lt 12 ]; do
    if verify_host >>"$VERIFY_LOG" 2>&1; then
        verified=1
        break
    fi
    attempt=$((attempt + 1))
    sleep 0.5
done

if [ "$verified" -ne 1 ]; then
    printf 'install-agent.sh: signed /v1/host verification failed; last output:\n' >&2
    sed 's/^/  /' "$VERIFY_LOG" >&2 || true
    die "new agent did not pass signed /v1/host verification"
fi

COMMITTED=1
printf 'Installed agent binary: %s\n' "$AGENT_BIN"
printf 'Installed agent config: %s\n' "$AGENT_CONFIG"
printf 'Installed LaunchAgent: %s\n' "$PLIST"
printf 'Verified signed /v1/host\n'
