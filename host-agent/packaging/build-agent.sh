#!/bin/sh
#
# Build the standalone macOS agent archive. This artifact is separate from
# nulaunchpad.pteroext; the Panel extension package never includes host-agent/.

set -eu

ROOT=$(CDPATH= cd -- "$(dirname -- "$0")/.." && pwd)
OUT=${1:-"$ROOT/dist"}
STAGE=$(mktemp -d "${TMPDIR:-/tmp}/nulaunchpad-agent-package.XXXXXX")
trap 'rm -rf "$STAGE"' EXIT HUP INT TERM

[ "$(uname -s)" = "Darwin" ] || {
    printf 'build-agent.sh: run on macOS so lipo can create the universal binary\n' >&2
    exit 1
}
command -v lipo >/dev/null 2>&1 || {
    printf 'build-agent.sh: lipo is required\n' >&2
    exit 1
}

mkdir -p "$OUT"
cd "$ROOT"

CGO_ENABLED=0 GOOS=darwin GOARCH=arm64 go build -trimpath -ldflags '-s -w' \
    -o "$STAGE/nulaunchpad-agent-arm64" ./cmd/nulaunchpad-agent
CGO_ENABLED=0 GOOS=darwin GOARCH=amd64 go build -trimpath -ldflags '-s -w' \
    -o "$STAGE/nulaunchpad-agent-amd64" ./cmd/nulaunchpad-agent

lipo -create \
    "$STAGE/nulaunchpad-agent-arm64" \
    "$STAGE/nulaunchpad-agent-amd64" \
    -output "$STAGE/nulaunchpad-agent"
chmod 0755 "$STAGE/nulaunchpad-agent"
rm -f "$STAGE/nulaunchpad-agent-arm64" "$STAGE/nulaunchpad-agent-amd64"

cp "$ROOT/packaging/com.nulaunchpad.agent.plist" "$STAGE/"
cp "$ROOT/packaging/install-agent.sh" "$STAGE/"
cp "$ROOT/config.example.toml" "$STAGE/"
chmod 0755 "$STAGE/install-agent.sh"
chmod 0644 "$STAGE/com.nulaunchpad.agent.plist" "$STAGE/config.example.toml"

ARCHIVE="$OUT/nulaunchpad-agent-darwin-universal.tar.gz"
rm -f "$ARCHIVE"
tar -czf "$ARCHIVE" -C "$STAGE" .

printf 'Built %s\n' "$ARCHIVE"
