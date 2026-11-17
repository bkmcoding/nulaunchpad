#!/usr/bin/env bash
set -euo pipefail

PANEL_DIR="${PANEL_DIR:-/var/www/pterodactyl}"
if [ "$#" -ne 1 ]; then
    echo "Usage: PANEL_DIR=/var/www/pterodactyl $0 /path/to/nulaunchpad.pteroext" >&2
    exit 2
fi

PACKAGE="$1"
BACKUP_FILE="${BACKUP_FILE:-$(mktemp /tmp/nulaunchpad-before-reinstall.XXXXXX)}"

if [ ! -f "$PACKAGE" ]; then
    echo "Package not found: $PACKAGE" >&2
    exit 2
fi

cd "$PANEL_DIR"

echo "Backing up NuLaunchpad data to $BACKUP_FILE"
php artisan nulaunchpad:backup --path="$BACKUP_FILE"

if ! php artisan p:extension:install "$PACKAGE" --replace --enable; then
    echo "Install failed. The encrypted backup remains at $BACKUP_FILE." >&2
    exit 1
fi

echo "Restoring NuLaunchpad data from $BACKUP_FILE"
php artisan nulaunchpad:restore --path="$BACKUP_FILE"

echo "NuLaunchpad reinstall complete."
