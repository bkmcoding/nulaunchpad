#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONTAINER="${PANEL_CONTAINER:-nuframe-panel-panel-1}"

if [ -z "${LITELLM_API_KEY:-}" ]; then
    echo "SKIP: LITELLM_API_KEY is not set."
    exit 0
fi

if ! docker inspect "$CONTAINER" >/dev/null 2>&1; then
    echo "Panel container not found: $CONTAINER" >&2
    exit 2
fi

if [ "$(docker inspect -f '{{.State.Running}}' "$CONTAINER")" != "true" ]; then
    echo "Panel container is not running: $CONTAINER" >&2
    exit 2
fi

REMOTE_SCRIPT="/tmp/nulaunchpad-litellm-smoke-$$.php"
cleanup() {
    docker exec "$CONTAINER" rm -f "$REMOTE_SCRIPT" >/dev/null 2>&1 || true
}
trap cleanup EXIT

docker cp "$REPO_ROOT/tests/php/litellm_smoke.php" "$CONTAINER:$REMOTE_SCRIPT"
# Use the name-only -e form so the key stays out of the command arguments.
docker exec -w /app -e LITELLM_API_KEY "$CONTAINER" php "$REMOTE_SCRIPT"
