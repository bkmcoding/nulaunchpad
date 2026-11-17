#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
AUDIT="$ROOT/scripts/check-package-contents.sh"
FIXTURE="$ROOT/tests/fixtures/package-seeded-services.pretty.json"
WORK="$(mktemp -d "${TMPDIR:-/tmp}/nulaunchpad-package-audit-test.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

mkdir -p "$WORK/valid/dist"
printf '{}\n' > "$WORK/valid/extension.json"
printf '{}\n' > "$WORK/valid/composer.json"
printf 'console.log("ok");\n' > "$WORK/valid/dist/client.js"

(cd "$WORK/valid" && zip -qr "$WORK/valid.pteroext" extension.json composer.json dist)

if ! bash "$AUDIT" "$WORK/valid.pteroext" >/dev/null 2>&1; then
    echo "FAIL: the valid archive was rejected" >&2
    exit 1
fi

expect_rejected() {
    local label="$1" archive="$2" output="$3"

    if bash "$AUDIT" "$archive" >"$output" 2>&1; then
        echo "FAIL: $label was accepted" >&2
        exit 1
    fi

    if ! grep -q "seeded service rows" "$output"; then
        echo "FAIL: $label was rejected without the expected diagnostic" >&2
        cat "$output" >&2
        exit 1
    fi
}

cp -R "$WORK/valid" "$WORK/pretty"
mkdir -p "$WORK/pretty/runtime"
cp "$FIXTURE" "$WORK/pretty/runtime/catalog.json"
(cd "$WORK/pretty" && zip -qr "$WORK/pretty.pteroext" extension.json composer.json dist runtime)
expect_rejected "pretty-printed service rows" "$WORK/pretty.pteroext" "$WORK/pretty.out"

cp -R "$WORK/valid" "$WORK/reverse"
mkdir -p "$WORK/reverse/runtime"
printf '{\n  "kind": "pterodactyl",\n  "label": "Valheim"\n}\n' > "$WORK/reverse/runtime/catalog.json"
(cd "$WORK/reverse" && zip -qr "$WORK/reverse.pteroext" extension.json composer.json dist runtime)
expect_rejected "reverse-order service rows" "$WORK/reverse.pteroext" "$WORK/reverse.out"

cp -R "$WORK/valid" "$WORK/compact"
mkdir -p "$WORK/compact/runtime"
printf '{"label":"Compact","kind":"link"}\n' > "$WORK/compact/runtime/catalog.json"
(cd "$WORK/compact" && zip -qr "$WORK/compact.pteroext" extension.json composer.json dist runtime)
expect_rejected "compact service rows" "$WORK/compact.pteroext" "$WORK/compact.out"

echo "Package content audit regression passed."
