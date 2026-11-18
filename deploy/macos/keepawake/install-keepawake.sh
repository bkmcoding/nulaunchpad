#!/bin/sh
#
# Install the NuLaunchpad keep-awake thermal guard as a per-user LaunchAgent.
# Run this as the service user; it never uses privilege elevation.
#
# Builds the guard, renders the plist with the current HOME, reloads the job in
# gui/$(id -u), and confirms that caffeinate is holding PreventSystemSleep.
# Safe to re-run: the loaded job is booted out before the new one is loaded.

set -eu

usage() {
    cat <<'EOF'
Usage: install-keepawake.sh [--no-start]

Build keepawake-guard, install it and its rendered LaunchAgent under ~/Library,
bootstrap the job, and verify that it holds the AC-only sleep assertion.

  --no-start   Install files without bootstrapping the LaunchAgent
EOF
}

die() {
    printf 'install-keepawake.sh: %s\n' "$*" >&2
    exit 1
}

START=1

while [ "$#" -gt 0 ]; do
    case "$1" in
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

[ "$(uname -s)" = "Darwin" ] || die "this installer only supports macOS"
[ "$(id -u)" -ne 0 ] || die "run as the service user, not root"
[ -n "${HOME:-}" ] || die "HOME is not set"
case "$HOME" in
    /*) ;;
    *) die "HOME must be an absolute path" ;;
esac

SCRIPT_DIR=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
BUILD="$SCRIPT_DIR/build.sh"
TEMPLATE="$SCRIPT_DIR/com.nulaunchpad.keepawake.plist"
[ -f "$BUILD" ] || die "build script not found: $BUILD"
[ -f "$TEMPLATE" ] || die "plist template not found: $TEMPLATE"

LABEL=com.nulaunchpad.keepawake
DOMAIN="gui/$(id -u)"
GUARD_DIR="$HOME/Library/Application Support/NuLaunchpad/keepawake"
GUARD="$GUARD_DIR/keepawake-guard"
PLIST_DIR="$HOME/Library/LaunchAgents"
PLIST="$PLIST_DIR/$LABEL.plist"
LOG_DIR="$HOME/Library/Logs/NuLaunchpad"
LOG="$LOG_DIR/keepawake.log"

umask 077
mkdir -p "$GUARD_DIR" "$PLIST_DIR" "$LOG_DIR"

if [ "$START" -eq 1 ] && launchctl print "$DOMAIN/$LABEL" >/dev/null 2>&1; then
    launchctl bootout "$DOMAIN/$LABEL"
fi

printf 'Building %s\n' "$GUARD"
"$BUILD" "$GUARD"

escape_sed() {
    printf '%s' "$1" | sed 's/[&|]/\\&/g'
}

HOME_SED=$(escape_sed "$HOME")
RENDERED="$PLIST.tmp.$$"
trap 'rm -f "$RENDERED"' EXIT HUP INT TERM
sed "s|__HOME__|$HOME_SED|g" "$TEMPLATE" > "$RENDERED"
plutil -lint "$RENDERED" >/dev/null
install -m 0600 "$RENDERED" "$PLIST"
rm -f "$RENDERED"
trap - EXIT HUP INT TERM

printf 'Installed %s\n' "$GUARD"
printf 'Installed %s\n' "$PLIST"

if [ "$START" -eq 0 ]; then
    printf 'Skipped launchctl bootstrap (--no-start).\n'
    exit 0
fi

launchctl bootstrap "$DOMAIN" "$PLIST"
launchctl print "$DOMAIN/$LABEL" >/dev/null
printf 'Bootstrapped %s/%s\n' "$DOMAIN" "$LABEL"

# The job reports running before the guard has necessarily armed its child, so
# wait for the assertion itself instead of trusting the bootstrap exit status.
tries=0
while [ "$tries" -lt 20 ]; do
    pid=$(launchctl print "$DOMAIN/$LABEL" 2>/dev/null | awk '/^[[:space:]]*pid = /{print $3; exit}')
    child=""
    if [ -n "${pid:-}" ]; then
        child=$(pgrep -P "$pid" caffeinate 2>/dev/null || true)
    fi
    if [ -n "$child" ] && pmset -g assertions | grep -q "pid $child(caffeinate)"; then
        printf 'Verified: guard pid %s holds PreventSystemSleep with caffeinate pid %s\n' "$pid" "$child"
        printf 'Log: %s\n' "$LOG"
        exit 0
    fi
    tries=$((tries + 1))
    sleep 0.5
done

printf 'install-keepawake.sh: the job loaded but no sleep assertion appeared within 10s\n' >&2
printf '  launchctl print %s/%s\n' "$DOMAIN" "$LABEL" >&2
printf '  tail %s\n' "$LOG" >&2
exit 1
