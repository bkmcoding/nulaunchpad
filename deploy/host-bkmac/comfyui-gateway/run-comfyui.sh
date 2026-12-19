#!/bin/bash
set -euo pipefail

COMFY_DIR="/Users/bkmac/Documents/Coding/ComfyUI"
PYTHON="$COMFY_DIR/.venv/bin/python"

# Prune warm-up placeholders (>1 day) and stale generated/uploaded media (>14 days)
find "$COMFY_DIR/output" -maxdepth 2 -type f -name 'comfy_warm*' -mtime +1 -delete 2>/dev/null || true
find "$COMFY_DIR/output" -maxdepth 2 -type f -mtime +14 -delete 2>/dev/null || true
find "$COMFY_DIR/input" -maxdepth 2 -type f -mtime +14 -delete 2>/dev/null || true

cd "$COMFY_DIR"
exec "$PYTHON" main.py --listen 127.0.0.1 --port 8188 --reserve-vram 8
