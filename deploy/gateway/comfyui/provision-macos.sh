#!/bin/bash
set -euo pipefail

# Run this script with sudo on the Mac that hosts ComfyUI:
#   sudo deploy/gateway/comfyui/provision-macos.sh
#
# It creates a hidden, non-admin, non-login service account and the directory
# layout used by the launchd jobs. It does not download ComfyUI or models and
# does not start the services.

if [[ "${EUID}" -ne 0 ]]; then
  echo "error: run this script with sudo" >&2
  exit 1
fi

if [[ "$(uname -s)" != "Darwin" ]]; then
  echo "error: this provisioning script is macOS-only" >&2
  exit 1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

SERVICE_USER="${COMFYUI_USER:-comfyui}"
SERVICE_GROUP="${COMFYUI_GROUP:-comfyui}"
SERVICE_UID="${COMFYUI_UID:-550}"
SERVICE_GID="${COMFYUI_GID:-550}"
SERVICE_HOME="${COMFYUI_HOME:-/Users/comfyui}"
ROOT="${COMFYUI_ROOT:-/opt/nulaunchpad/comfyui}"
DATA="${COMFYUI_DATA:-$SERVICE_HOME/Library/Application Support/ComfyUI}"
MODELS="${COMFYUI_MODELS:-/Users/Shared/nulaunchpad/comfyui/models}"
LOG_DIR="$SERVICE_HOME/Library/Logs/ComfyUI"
RUN_DIR="${COMFYUI_RUN_DIR:-/Users/Shared/nulaunchpad/comfyui/run}"
ENV_FILE="${COMFYUI_ENV_FILE:-/Users/Shared/nulaunchpad/comfyui/comfyui.env}"

fail() {
  echo "error: $*" >&2
  exit 1
}

command -v dscl >/dev/null || fail "dscl is required"
command -v install >/dev/null || fail "install is required"
command -v plutil >/dev/null || fail "plutil is required"

[[ -f "$ROOT/ComfyUI/main.py" ]] ||
  fail "ComfyUI is not installed at $ROOT/ComfyUI; install it there first"
[[ -x "$ROOT/venv/bin/python" ]] ||
  fail "the ComfyUI virtualenv is missing at $ROOT/venv"

if ! dscl . -read "/Groups/$SERVICE_GROUP" >/dev/null 2>&1; then
  if dscl . -list /Groups PrimaryGroupID |
    awk -v gid="$SERVICE_GID" '$2 == gid { found = 1 } END { exit found ? 0 : 1 }'; then
    fail "group GID $SERVICE_GID is already in use"
  fi
  dscl . -create "/Groups/$SERVICE_GROUP"
  dscl . -create "/Groups/$SERVICE_GROUP" PrimaryGroupID "$SERVICE_GID"
  dscl . -create "/Groups/$SERVICE_GROUP" RealName "ComfyUI Service"
  dscl . -create "/Groups/$SERVICE_GROUP" GeneratedUID "$(uuidgen)"
fi

actual_gid="$(dscl . -read "/Groups/$SERVICE_GROUP" PrimaryGroupID | awk '{print $2}')"
[[ "$actual_gid" == "$SERVICE_GID" ]] ||
  fail "group $SERVICE_GROUP has GID $actual_gid, expected $SERVICE_GID"

if id "$SERVICE_USER" >/dev/null 2>&1; then
  actual_uid="$(id -u "$SERVICE_USER")"
  actual_gid="$(id -g "$SERVICE_USER")"
  actual_shell="$(dscl . -read "/Users/$SERVICE_USER" UserShell | awk '{print $2}')"
  [[ "$actual_uid" == "$SERVICE_UID" ]] ||
    fail "user $SERVICE_USER has UID $actual_uid, expected $SERVICE_UID"
  [[ "$actual_gid" == "$SERVICE_GID" ]] ||
    fail "user $SERVICE_USER has primary GID $actual_gid, expected $SERVICE_GID"
  [[ "$actual_shell" == "/usr/bin/false" ]] ||
    fail "user $SERVICE_USER must have /usr/bin/false as its shell"
else
  if dscl . -list /Users UniqueID |
    awk -v uid="$SERVICE_UID" '$2 == uid { found = 1 } END { exit found ? 0 : 1 }'; then
    fail "user UID $SERVICE_UID is already in use"
  fi

  dscl . -create "/Users/$SERVICE_USER"
  dscl . -create "/Users/$SERVICE_USER" RealName "ComfyUI Service"
  dscl . -create "/Users/$SERVICE_USER" GeneratedUID "$(uuidgen)"
  dscl . -create "/Users/$SERVICE_USER" UniqueID "$SERVICE_UID"
  dscl . -create "/Users/$SERVICE_USER" PrimaryGroupID "$SERVICE_GID"
  dscl . -create "/Users/$SERVICE_USER" NFSHomeDirectory "$SERVICE_HOME"
  dscl . -create "/Users/$SERVICE_USER" UserShell /usr/bin/false
  dscl . -create "/Users/$SERVICE_USER" IsHidden 1
  dscl . -create "/Users/$SERVICE_USER" Password "*"
  dscacheutil -flushcache
fi

if dscl . -read /Groups/admin GroupMembership 2>/dev/null |
  grep -qw "$SERVICE_USER"; then
  fail "user $SERVICE_USER must not be a member of the admin group"
fi

# The application and venv are root-owned and read-only to the service user.
install -d -o root -g wheel -m 755 "$ROOT" "$ROOT/bin"
chown -R root:wheel "$ROOT/ComfyUI" "$ROOT/venv"
chmod -R u+rwX,go+rX,go-w "$ROOT/ComfyUI" "$ROOT/venv"

install -m 755 "$SCRIPT_DIR/queue_guard.py" "$ROOT/bin/queue_guard.py"
install -m 755 "$SCRIPT_DIR/prune.py" "$ROOT/bin/prune.py"
install -m 755 "$SCRIPT_DIR/comfyui_unix.py" "$ROOT/comfyui_unix.py"
install -m 755 "$SCRIPT_DIR/run-caddy.sh" "$ROOT/bin/run-caddy.sh"
install -m 644 "$SCRIPT_DIR/Caddyfile" "$ROOT/Caddyfile"
chown root:wheel "$ROOT/bin/queue_guard.py" "$ROOT/bin/prune.py" \
  "$ROOT/comfyui_unix.py" "$ROOT/bin/run-caddy.sh" "$ROOT/Caddyfile"

# The service user owns only its private data and log directories.
install -d -o "$SERVICE_USER" -g "$SERVICE_GROUP" -m 700 \
  "$SERVICE_HOME" "$DATA" "$DATA/output" "$DATA/input" "$DATA/temp" \
  "$DATA/user" "$LOG_DIR" "$(dirname "$ENV_FILE")" "$RUN_DIR"
if [[ ! -e "$ENV_FILE" ]]; then
  install -m 600 -o "$SERVICE_USER" -g "$SERVICE_GROUP" \
    "$SCRIPT_DIR/comfyui.env.example" "$ENV_FILE"
fi
chown "$SERVICE_USER:$SERVICE_GROUP" "$ENV_FILE"
chmod 600 "$ENV_FILE"
chown -R "$SERVICE_USER:$SERVICE_GROUP" "$SERVICE_HOME"
find "$SERVICE_HOME" -type d -exec chmod 700 {} +
find "$SERVICE_HOME" -type f -exec chmod 600 {} +

# Models are admin-managed and read-only to ComfyUI. Add files with:
#   sudo install -o root -g comfyui -m 440 model.safetensors \
#     /Users/Shared/nulaunchpad/comfyui/models/checkpoints/
install -d -o root -g "$SERVICE_GROUP" -m 550 "$MODELS"
for subdir in checkpoints loras vae controlnet clip clip_vision unet \
  diffusion_models embeddings upscale_models; do
  install -d -o root -g "$SERVICE_GROUP" -m 550 "$MODELS/$subdir"
done
chown -R root:"$SERVICE_GROUP" "$MODELS"
find "$MODELS" -type d -exec chmod 550 {} +
find "$MODELS" -type f -exec chmod 440 {} +

# launchd runs these as the service user; the plists are root-owned.
install -d -o root -g wheel -m 755 /Library/LaunchDaemons
for plist in \
  com.nulaunchpad.comfyui.plist \
  com.nulaunchpad.comfyui-queue-guard.plist \
  com.nulaunchpad.comfyui-caddy.plist \
  com.nulaunchpad.comfyui-prune.plist; do
  source="$SCRIPT_DIR/launchd/$plist"
  [[ -f "$source" ]] || fail "missing launchd template: $source"
  plutil -lint "$source" >/dev/null
  install -m 644 "$source" "/Library/LaunchDaemons/$plist"
  chown root:wheel "/Library/LaunchDaemons/$plist"
done

cat <<EOF

ComfyUI isolation layout is provisioned.

  service user:  $SERVICE_USER (UID $SERVICE_UID, GID $SERVICE_GID, hidden, no shell)
  app:           $ROOT (root-owned, read-only to $SERVICE_USER)
  models:        $MODELS (root:$SERVICE_GROUP, directories 550, files 440)
  private data:  $DATA (owner $SERVICE_USER, mode 700)
  socket dir:    $RUN_DIR (owner $SERVICE_USER, mode 700)
  Caddy env:     $ENV_FILE (owner $SERVICE_USER, mode 600)
  logs:          $LOG_DIR

Start the jobs after installing the app and models, then fill in
COMFYUI_BCRYPT_HASH in $ENV_FILE (use comfyui.env.example):

  sudo launchctl bootstrap system /Library/LaunchDaemons/com.nulaunchpad.comfyui.plist
  sudo launchctl bootstrap system /Library/LaunchDaemons/com.nulaunchpad.comfyui-queue-guard.plist
  sudo launchctl bootstrap system /Library/LaunchDaemons/com.nulaunchpad.comfyui-caddy.plist
  sudo launchctl bootstrap system /Library/LaunchDaemons/com.nulaunchpad.comfyui-prune.plist

Then verify (there is no TCP listener on 8188):
  sudo launchctl print system/com.nulaunchpad.comfyui
  sudo launchctl print system/com.nulaunchpad.comfyui-caddy
  lsof -nP -iTCP:8188 -sTCP:LISTEN
  sudo -u $SERVICE_USER /usr/bin/curl --unix-socket \
    $RUN_DIR/comfyui.sock http://localhost/system_stats
  sudo -u $SERVICE_USER /usr/bin/curl --unix-socket \
    $RUN_DIR/queue-guard.sock -fsS http://localhost/check

Do not add custom nodes as the comfyui user. Install reviewed custom nodes as
root and leave the application tree read-only to the service account.
EOF
