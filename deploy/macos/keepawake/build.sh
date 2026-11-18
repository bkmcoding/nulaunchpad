#!/bin/sh
# Builds the keep-awake thermal guard.
#
# Usage: build.sh [output-path]
#   output-path defaults to ./keepawake-guard next to this script.
#
# Requires the Xcode command line tools (xcrun swiftc).
set -eu

here=$(cd "$(dirname "$0")" && pwd)
out=${1:-"$here/keepawake-guard"}

command -v xcrun >/dev/null 2>&1 || {
    printf 'xcrun not found; install the Xcode command line tools: xcode-select --install\n' >&2
    exit 1
}

xcrun swiftc -O -o "$out" "$here/keepawake-guard.swift"
printf 'Built %s\n' "$out"
