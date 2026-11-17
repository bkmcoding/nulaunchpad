#!/usr/bin/env bash
set -euo pipefail

ARCHIVE="${1:-nulaunchpad.pteroext}"

if [ ! -f "$ARCHIVE" ]; then
    echo "Package not found: $ARCHIVE" >&2
    exit 2
fi

if ! command -v unzip >/dev/null 2>&1; then
    echo "unzip is required to audit $ARCHIVE" >&2
    exit 2
fi

WORK="$(mktemp -d "${TMPDIR:-/tmp}/nulaunchpad-package-check.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

failed=0
fail() {
    echo "ERROR: $*" >&2
    failed=1
}

entries="$(unzip -Z1 "$ARCHIVE")"

if [ -z "$entries" ]; then
    fail "the archive is empty"
fi

while IFS= read -r entry; do
    [ -z "$entry" ] && continue

    lower="$(printf '%s' "$entry" | tr '[:upper:]' '[:lower:]')"
    base="${lower##*/}"

    case "$lower" in
        /* | *..*)
            fail "unsafe archive path: $entry"
            continue
            ;;
    esac

    case "$base" in
        .env | .env.* | *.env | .envrc | .envrc.* | *.envrc)
            fail "environment file in archive: $entry"
            ;;
    esac

    case "$base" in
        *.sql | *.sqlite | *.sqlite3 | *.db | *.dbf | *.dump | *.bak | *.backup | *.sql.gz)
            fail "database dump or database file in archive: $entry"
            ;;
    esac

    case "$lower" in
        host-agent/* | */host-agent/* | *.toml)
            fail "host-agent or host configuration in archive: $entry"
            ;;
    esac

    case "$lower" in
        */seed/* | */seeds/* | */seeder/* | */seeders/* | */fixture/* | */fixtures/* | */dump/* | */dumps/* | */backup/* | */backups/* | */credential/* | */credentials/*)
            fail "seed, fixture, dump, backup, or credential path in archive: $entry"
            ;;
    esac

    case "$base" in
        seed | seed.* | seeds | seeds.* | seeder | seeder.* | seeders | seeders.* | fixture | fixture.* | fixtures | fixtures.* | dump | dump.* | dumps | dumps.* | backup | backup.* | backups | backups.* | credential | credential.* | credentials | credentials.* | secret | secret.* | secrets | secrets.* | config.* | services.* | service-seed.*)
            fail "seed, fixture, dump, backup, or secret data file in archive: $entry"
            ;;
    esac

    case "$base" in
        *.pem | *.key | *.crt | *.cer | *.cert | *.csr | *.p12 | *.pfx | *.jks | *.keystore | *.der | *.p8 | *.kdbx | id_rsa* | id_dsa* | id_ecdsa* | id_ed25519*)
            fail "TLS or private-key file in archive: $entry"
            ;;
    esac

    case "$lower" in
        .ssh/* | */.ssh/* | */secret/* | */secrets/* | */private/*)
            fail "private or secret path in archive: $entry"
            ;;
    esac
done <<< "$entries"

for required in extension.json composer.json dist/client.js; do
    if ! printf '%s\n' "$entries" | grep -Fxq -- "$required"; then
        fail "required package file is missing: $required"
    fi
done

if [ "$failed" -ne 0 ]; then
    echo "Package content audit failed: $ARCHIVE" >&2
    exit 1
fi

unzip -q "$ARCHIVE" -d "$WORK"

if find "$WORK" -type l -print -quit | grep -q .; then
    fail "the archive contains a symbolic link"
fi

scan_patterns() {
    local label="$1"
    shift

    local file relative status
    while IFS= read -r -d '' file; do
        relative="${file#"$WORK"/}"
        for pattern in "$@"; do
            status=0
            grep -aqEi -e "$pattern" -- "$file" || status=$?
            if [ "$status" -eq 0 ]; then
                fail "secret-like content ($label) in archive file: $relative"
                break
            fi
            if [ "$status" -gt 1 ]; then
                fail "the package-content scanner failed while checking $relative"
                break
            fi
        done
    done < <(find "$WORK" -type f -print0)
}

scan_patterns "private key or certificate" \
    '-----BEGIN[[:space:]]+(RSA |EC |DSA |OPENSSH |ENCRYPTED )?PRIVATE KEY-----' \
    '-----BEGIN CERTIFICATE-----'

scan_patterns "provider token" \
    '(^|[^A-Za-z0-9])(sk|rk)_(live|test)_[A-Za-z0-9]{16,}' \
    '(^|[^A-Za-z0-9])sk-[A-Za-z0-9_-]{20,}' \
    '(^|[^A-Za-z0-9])gh[pousr]_[A-Za-z0-9]{20,}' \
    '(^|[^A-Za-z0-9])glpat-[A-Za-z0-9_-]{16,}' \
    '(^|[^A-Za-z0-9])AKIA[0-9A-Z]{16}' \
    '(^|[^A-Za-z0-9])xox[baprs]-[A-Za-z0-9-]{10,}' \
    'eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}'

scan_patterns "secret assignment" \
    '(OPENAI_API_KEY|CLOUDFLARE_API_TOKEN|CF_ACCESS_CLIENT_SECRET|AGENT_KEY_SECRET|AGENT_HMAC_SECRET|SECRET_KEY|API_KEY)["]?[[:space:]]*[:=][[:space:]]*["]?[A-Za-z0-9_./+=-]{16,}' \
    '(^|[^A-Za-z0-9_])(SECRET|TOKEN|PASSWORD|PRIVATE_KEY|ACCESS_KEY|CLIENT_SECRET)["]?[[:space:]]*[:=][[:space:]]*["]?[A-Za-z0-9_./+=-]{16,}' \
    '(^|[^A-Za-z0-9_])([A-Z][A-Z0-9_]*(SECRET|TOKEN|PASSWORD|KEY))["]?[[:space:]]*[:=][[:space:]]*["]?[A-Za-z0-9_./+=-]{16,}'

scan_patterns "database dump or seeded service rows" \
    'INSERT[[:space:]]+INTO[[:space:]]+[`"]?ext_nulaunchpad_services' \
    'DB::table\([^)]*ext_nulaunchpad_services[^)]*\)->insert\(\[' \
    'CREATE[[:space:]]+TABLE'

scan_json_service_rows() {
    local file relative status lower
    while IFS= read -r -d '' file; do
        lower="$(printf '%s' "${file##*/}" | tr '[:upper:]' '[:lower:]')"
        case "$lower" in
            *.json | *.jsonl) ;;
            *) continue ;;
        esac

        relative="${file#"$WORK"/}"
        for pattern in \
            '"label"[[:space:]]*:[[:space:]]*"[^"]+"[^}]*"kind"[[:space:]]*:[[:space:]]*"(link|pterodactyl|agent)"' \
            '"kind"[[:space:]]*:[[:space:]]*"(link|pterodactyl|agent)"[^}]*"label"[[:space:]]*:[[:space:]]*"[^"]+"'
        do
            status=0
            tr '\n' ' ' < "$file" | grep -aqEi -e "$pattern" || status=$?
            if [ "$status" -eq 0 ]; then
                fail "seeded service rows in JSON archive file: $relative"
                break
            fi
            if [ "$status" -gt 1 ]; then
                fail "the package-content scanner failed while checking $relative"
                break
            fi
        done
    done < <(find "$WORK" -type f -print0)
}

scan_json_service_rows

if [ "$failed" -ne 0 ]; then
    echo "Package content audit failed: $ARCHIVE" >&2
    exit 1
fi

echo "Package content audit passed: $ARCHIVE ($(printf '%s\n' "$entries" | wc -l | tr -d ' ') entries)"
