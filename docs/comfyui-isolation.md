# ComfyUI Isolation Runbook

**Status:** deployment template. The NuLaunchpad extension and host agent do not
create users, install ComfyUI, or apply these settings automatically.

**Scope:** run ComfyUI as a dedicated macOS service account, expose only its
dedicated hostname through Cloudflare Access and Caddy, constrain its writable
directories, cap uploads and queue depth, and prune generated outputs.

## 1. Trust boundary

```text
Internet client
  |  Cloudflare Access application for comfy.example.com
  |  Access service token or human SSO
  v
Cloudflare edge
  |  outbound-only Tunnel
  v
cloudflared -> Caddy 127.0.0.1:18081 (Host: comfy.example.com)
  |  Caddy Basic key "comfyui"; Caddy runs as comfyui
  |
  |-- /upload/*  (32 MB) ---------------------------> Unix socket
  |-- /prompt    (4 MB) -> queue guard Unix socket
  |                         |  lock: GET /queue, running + pending < 8
  |                         `--------------------------> ComfyUI socket /prompt
  |-- /ws       (WebSocket upgrade) -----------------> Unix socket
  |   /comfy/ws (compatibility alias -> /ws) -------> Unix socket
  `-- everything else (8 MB) ------------------------> Unix socket

Unix socket: /Users/Shared/nulaunchpad/comfyui/run/comfyui.sock
  owner/mode: comfyui:comfyui, 0600; parent directory 0700
  There is no TCP listener on 8188.
```

The ComfyUI hostname is intentionally separate from `gateway.example.com`:

- It has its own Cloudflare Access application.
- It has its own Access service token, `comfyui`.
- It has its own Caddy Basic key, `COMFYUI_BCRYPT_HASH`.
- The gateway `client-a`/`client-b` keys do not work on this host.
- `gateway.example.com/comfy/*` is not a route; the old shared path is removed.
  The separate ComfyUI listener accepts `/comfy/ws` only as a compatibility
  alias for `/ws`; it strips `/comfy` before proxying.
- Ordinary local accounts cannot open the Unix socket, so they cannot bypass
  Caddy, Access, upload limits, or the queue guard by connecting directly.

This is isolation of the ComfyUI process and files, not a complete OS sandbox.
ComfyUI custom nodes execute arbitrary Python as the `comfyui` user and can make
outbound network connections. Only install reviewed custom nodes as root.

## 2. macOS account and filesystem

| Path | Owner/mode | Purpose |
| --- | --- | --- |
| `/opt/nulaunchpad/comfyui/ComfyUI` | `root:wheel`, `755` dirs, `644` files | Reviewed application code; read-only to `comfyui` |
| `/opt/nulaunchpad/comfyui/venv` | `root:wheel`, read-only | Python environment; executable by `comfyui` |
| `/opt/nulaunchpad/comfyui/bin` | `root:wheel`, `755` | `run-caddy.sh`, `queue_guard.py`, and `prune.py` |
| `/opt/nulaunchpad/comfyui/comfyui_unix.py` | `root:wheel`, `755` | Launches ComfyUI with a Unix-socket listener |
| `/opt/nulaunchpad/comfyui/Caddyfile` | `root:wheel`, `644` | ComfyUI-only Caddy listener on `127.0.0.1:18081` |
| `/Users/Shared/nulaunchpad/comfyui/run` | `comfyui:comfyui`, `700` | Parent of the Unix socket |
| `/Users/Shared/nulaunchpad/comfyui/run/comfyui.sock` | `comfyui:comfyui`, `600` | ComfyUI HTTP/WebSocket socket |
| `/Users/Shared/nulaunchpad/comfyui/run/queue-guard.sock` | `comfyui:comfyui`, `600` | Queue guard admission socket |
| `/Users/Shared/nulaunchpad/comfyui/comfyui.env` | `comfyui:comfyui`, `600` | ComfyUI-only Caddy Basic hash |
| `/Users/Shared/nulaunchpad/comfyui/models` | `root:comfyui`, dirs `550`, files `440` | Admin-managed model files; read-only to `comfyui` |
| `/Users/comfyui/Library/Application Support/ComfyUI` | `comfyui:comfyui`, `700` | Private data root |
| `.../output` | `comfyui:comfyui`, `700` | Generated files; retention target |
| `.../input` | `comfyui:comfyui`, `700` | Uploaded inputs |
| `.../temp` | `comfyui:comfyui`, `700` | Temporary files; retention target |
| `.../user` | `comfyui:comfyui`, `700` | ComfyUI user state |
| `/Users/comfyui/Library/Logs/ComfyUI` | `comfyui:comfyui`, `700` | Daemon logs |

The service account is `comfyui` (UID/GID 550 by default), a hidden standard
user with `/usr/bin/false` as its shell. It is not an administrator and has no
usable password. The provisioning script refuses to continue if the account is
in the admin group.

The application tree and model tree are root-owned. Add models as root:

```bash
sudo install -d -o root -g comfyui -m 550 \
  /Users/Shared/nulaunchpad/comfyui/models/checkpoints
sudo install -o root -g comfyui -m 440 model.safetensors \
  /Users/Shared/nulaunchpad/comfyui/models/checkpoints/
```

Do not create a writable `custom_nodes` directory for the service user. If a
custom node is required, review it, install it as root into the application
tree, and restart the daemon.

## 3. Install prerequisites

Install ComfyUI at `/opt/nulaunchpad/comfyui/ComfyUI` and create its virtualenv at
`/opt/nulaunchpad/comfyui/venv` before provisioning. The current ComfyUI
`main.py` must support:

- `--models-directory`
- `--output-directory`
- `--input-directory`
- `--temp-directory`
- `--user-directory`
- `--max-upload-size`

Run `python main.py --help` after upgrading ComfyUI. The startup flags change
over time; do not assume an older install supports the same set.

The service account needs only read/execute access to the application and
virtualenv. Do not install Python packages as `comfyui`; update the venv as root
and restart the daemon.

## 4. Provision the account and directories

From the repository root, on the host:

```bash
sudo deploy/gateway/comfyui/provision-macos.sh
```

The script:

1. creates the `comfyui` group and hidden service user;
2. makes the application and venv root-owned and read-only to the service user;
3. creates the private data/log tree owned by `comfyui`;
4. creates the model tree root-owned with group read/execute;
5. installs the Unix-socket launcher, Caddy config/wrapper, queue guard, and retention scripts;
6. creates the `0700` socket directory and the `0600` ComfyUI Caddy env file;
7. validates and installs the four launchd plists.

If the UID/GID or paths are already in use, it exits with an error rather than
taking over an existing account. Override paths only before the first run:

```bash
sudo env COMFYUI_UID=560 COMFYUI_GID=560 \
  COMFYUI_MODELS=/Users/Shared/models/comfyui \
  deploy/gateway/comfyui/provision-macos.sh
```

The launchd plists contain the default paths. If you override them, edit the
plists before bootstrapping, or keep the defaults.

## 5. Start and verify the daemons

```bash
# Fill in comfyui.env (owner comfyui, mode 0600) before this.
sudo launchctl bootstrap system /Library/LaunchDaemons/com.nulaunchpad.comfyui.plist
sudo launchctl bootstrap system /Library/LaunchDaemons/com.nulaunchpad.comfyui-queue-guard.plist
sudo launchctl bootstrap system /Library/LaunchDaemons/com.nulaunchpad.comfyui-caddy.plist
sudo launchctl bootstrap system /Library/LaunchDaemons/com.nulaunchpad.comfyui-prune.plist

sudo launchctl print system/com.nulaunchpad.comfyui
sudo launchctl print system/com.nulaunchpad.comfyui-queue-guard
sudo launchctl print system/com.nulaunchpad.comfyui-caddy
sudo launchctl print system/com.nulaunchpad.comfyui-prune
```

Verify there is no TCP ComfyUI listener and that the socket permissions are
correct:

```bash
lsof -nP -iTCP:8188 -sTCP:LISTEN
# Expected: no output.
lsof -nP -iTCP:8189 -sTCP:LISTEN
# Expected: no output; the guard uses a Unix socket.
ls -ld /Users/Shared/nulaunchpad/comfyui/run
# drwx------ comfyui comfyui
ls -l /Users/Shared/nulaunchpad/comfyui/run/comfyui.sock \
  /Users/Shared/nulaunchpad/comfyui/run/queue-guard.sock
# Both sockets: srw------- comfyui comfyui
sudo -u comfyui /usr/bin/curl --unix-socket \
  /Users/Shared/nulaunchpad/comfyui/run/comfyui.sock \
  -fsS http://localhost/system_stats
# The admin account cannot open the 0600 socket; run the check as comfyui.
curl --unix-socket /Users/Shared/nulaunchpad/comfyui/run/comfyui.sock \
  -fsS http://localhost/queue  # expected: Permission denied as admin
```

As a non-`comfyui` account, the socket connect must be denied:

```bash
sudo -u _www /usr/bin/python3 -c \
  'import socket; socket.socket(socket.AF_UNIX).connect("/Users/Shared/nulaunchpad/comfyui/run/comfyui.sock")'
# PermissionError: [Errno 13] Permission denied
```

Verify the service account's effective identity and the read-only boundary:

```bash
sudo -u comfyui id
sudo -u comfyui test ! -w /opt/nulaunchpad/comfyui/ComfyUI
sudo -u comfyui test ! -w /Users/Shared/nulaunchpad/comfyui/models
sudo -u comfyui test -w "/Users/comfyui/Library/Application Support/ComfyUI/output"
```

A successful `test` is silent; a failing `test` exits non-zero.

## 6. Caddy hostname route and Cloudflare

### Caddy

The ComfyUI listener has its own Caddyfile,
[`deploy/gateway/comfyui/Caddyfile`](../deploy/gateway/comfyui/Caddyfile). It is
not part of the gateway Caddyfile. The checked-in file uses the literal
`comfy.example.com`; replace it before installing if your hostname differs:

```bash
COMFY_HOSTNAME='comfy.example.com'
sed "s/comfy.example.com/$COMFY_HOSTNAME/g" \
  deploy/gateway/comfyui/Caddyfile > /tmp/comfyui-Caddyfile
sudo install -o root -g wheel -m 644 /tmp/comfyui-Caddyfile \
  /opt/nulaunchpad/comfyui/Caddyfile

COMFY_ENV=/Users/Shared/nulaunchpad/comfyui/comfyui.env
if [[ ! -e "$COMFY_ENV" ]]; then
  sudo install -o comfyui -g comfyui -m 600 \
    deploy/gateway/comfyui/comfyui.env.example "$COMFY_ENV"
fi
sudo chown comfyui:comfyui "$COMFY_ENV"
sudo chmod 600 "$COMFY_ENV"
```

The ComfyUI listener:

- binds only `127.0.0.1:18081`, with `admin off`;
- runs as `comfyui`, because the ComfyUI socket is mode `0600`;
- requires Basic user `comfyui` and `COMFYUI_BCRYPT_HASH` from `comfyui.env`;
- proxies to `unix//Users/Shared/nulaunchpad/comfyui/run/comfyui.sock`;
- forwards WebSocket upgrades for `/ws` and `/comfy/ws` with buffering disabled;
- strips `/comfy` from `/comfy/ws` before proxying, preserving the query string;
- caps `/upload/*` at 32 MB;
- caps `/prompt` at 4 MB and forwards it to the queue guard's mode-0600 Unix socket, which performs the atomic admission check and then forwards to ComfyUI;
- caps other ComfyUI request bodies at 8 MB;
- strips client `Authorization`, cookies, and Cloudflare Access headers upstream.

Generate the ComfyUI Basic key separately from the gateway keys:

```bash
read -rsp 'comfyui key: ' COMFYUI_KEY; echo
printf '%s' "$COMFYUI_KEY" | caddy hash-password --bcrypt-cost 12
```

Put the hash in `COMFYUI_BCRYPT_HASH` in `comfyui.env`, not `gateway.env`.
Store the plaintext key only in the client password manager. Do not reuse
`client-a` or `client-b`. The Caddy launchd job runs `bin/run-caddy.sh`, which
sources `comfyui.env` as `comfyui` and starts `/opt/homebrew/bin/caddy` (or
`/usr/local/bin/caddy`).

### Tunnel

The checked-in `cloudflared/config.yml` has both `gateway.example.com` and
`comfy.example.com` ingress rules; `comfy.example.com` points at the dedicated
listener on `127.0.0.1:18081`. Replace both placeholders:

```bash
TUNNEL_ID='<uuid>'
GATEWAY_HOSTNAME='gateway.example.com'
COMFY_HOSTNAME='comfy.example.com'
sed \
  -e "s/00000000-0000-0000-0000-000000000000/$TUNNEL_ID/g" \
  -e "s/comfy.example.com/$COMFY_HOSTNAME/g" \
  -e "s/gateway.example.com/$GATEWAY_HOSTNAME/g" \
  deploy/gateway/cloudflared/config.yml > /tmp/cloudflared-config.yml
cloudflared tunnel --config /tmp/cloudflared-config.yml ingress validate
```

Create the DNS route only after the Access application exists:

```bash
cloudflared tunnel route dns nulaunchpad-gateway "$COMFY_HOSTNAME"
```

### Access

Create a dedicated service token named `comfyui` in the Zero Trust dashboard or
with the API. Put its `result.id` in `COMFYUI_TOKEN_ID`. The checked-in
application template is
[`deploy/gateway/cloudflare/access-comfyui-application.json`](../deploy/gateway/cloudflare/access-comfyui-application.json).

Build and create it:

```bash
set -a
. deploy/gateway/cloudflare/cloudflare.env
set +a

IDP_ID='<identity-provider-id>'
ADMIN_EMAIL='admin@example.com'
COMFYUI_TOKEN_ID='<comfyui result.id>'

jq \
  --arg domain "$COMFY_HOSTNAME" \
  --arg idp "$IDP_ID" \
  --arg email "$ADMIN_EMAIL" \
  --arg token "$COMFYUI_TOKEN_ID" \
  '.domain = $domain
   | .allowed_idps = [$idp]
   | .policies[0].include[0].email.email = $email
   | .policies[1].include[0].service_token.token_id = $token' \
  deploy/gateway/cloudflare/access-comfyui-application.json \
  > /tmp/access-comfyui.json

curl -sS -X POST \
  "https://api.cloudflare.com/client/v4/accounts/$CF_ACCOUNT_ID/access/apps" \
  -H "Authorization: Bearer $CF_API_TOKEN" \
  -H 'Content-Type: application/json' \
  --data @/tmp/access-comfyui.json |
  tee /tmp/access-comfyui-response.json
```

The application uses `session_duration: 8h`, an email policy for humans, and a
`non_identity` policy for the dedicated `comfyui` service token. It does not
include the gateway client tokens. Because it is a dedicated hostname, there is
no path-precedence ambiguity with the general gateway Access application.

Do not create the DNS record until this application exists. Otherwise
`comfy.example.com` is briefly reachable with only the Caddy Basic key.

## 7. Limits

### Uploads

- Caddy: `request_body max_size 32MB` on `/upload/*`.
- ComfyUI: `--max-upload-size 32` (MB).

Caddy rejects an oversized `Content-Length` immediately with 413, before the
request reaches ComfyUI. ComfyUI's own limit is a second line of defense for
chunked or direct loopback requests. The Caddy limit is intentionally not higher
than the ComfyUI limit.

### Queue

ComfyUI has no native maximum queue length. `queue_guard.py` is a loopback-only
service that performs admission and submission for every public `/prompt`:

1. Caddy sends `POST /prompt` to the guard, not directly to ComfyUI;
2. the guard reads the body (maximum 4 MB) before taking its lock;
3. under one process-wide lock, it reads ComfyUI `GET /queue` and counts
   `queue_running + queue_pending`;
4. it returns 429 with `Retry-After: 5` when the count is at least 8;
5. if the count is below the limit, it forwards the original body to ComfyUI
   `/prompt` and returns ComfyUI's status/body;
6. it returns 503 if the queue state cannot be read and 502 if the upstream
   submission fails.

The lock is held across both the queue read and the upstream `/prompt`
response. Concurrent requests therefore cannot all observe the pre-submission
queue depth. The concurrent test is
[`deploy/gateway/comfyui/test_queue_guard.py`](../deploy/gateway/comfyui/test_queue_guard.py).

This is atomic for the **single guard process and the Caddy path**. It does not
cover prompts submitted inside ComfyUI by custom nodes, and multiple guard
processes must not be run against the same ComfyUI instance. `GET /check`
remains a diagnostic endpoint and is intentionally approximate; Caddy does not
use it for admission. Keep the limit below the GPU's practical concurrency and
monitor 429/502/503 responses.

### Output and temp retention

The daily launchd job runs at 03:30 as `comfyui`:

```bash
/opt/nulaunchpad/comfyui/venv/bin/python \
  /opt/nulaunchpad/comfyui/bin/prune.py \
  --output-dir "/Users/comfyui/Library/Application Support/ComfyUI/output" \
  --temp-dir "/Users/comfyui/Library/Application Support/ComfyUI/temp" \
  --max-age-days 7 \
  --max-output-gb 20 \
  --temp-max-age-days 1 \
  --max-temp-gb 2
```

It deletes regular files older than the age limit, removes empty directories,
then deletes the oldest remaining files until the directory is under the size
cap. It does not follow or delete symlinks. It only sees the service user's
private directories.

Run a dry run before changing limits:

```bash
sudo -u comfyui /opt/nulaunchpad/comfyui/venv/bin/python \
  /opt/nulaunchpad/comfyui/bin/prune.py \
  --output-dir "/Users/comfyui/Library/Application Support/ComfyUI/output" \
  --temp-dir "/Users/comfyui/Library/Application Support/ComfyUI/temp" \
  --max-age-days 7 --max-output-gb 20 \
  --temp-max-age-days 1 --max-temp-gb 2 --dry-run
```

Retention applies to files under `output/` and `temp/`, not to ComfyUI's queue
history database, workflow metadata, or any files copied elsewhere.

## 8. End-to-end checks

The public-route failure matrix, including no credentials, oversized uploads,
WebSocket upgrade, and image retrieval, is in
[`gateway-verification-plan.md`](gateway-verification-plan.md). The checks below
are the quick local/public smoke test.

Use the dedicated Access token and the dedicated Caddy key:

```bash
COMFY_HOSTNAME='comfy.example.com'
CF_ACCESS_CLIENT_ID='<comfyui client_id>'
CF_ACCESS_CLIENT_SECRET='<comfyui client_secret>'
COMFYUI_KEY='<comfyui plaintext Basic key>'

# Access only, no Caddy key: expected 401.
curl -sS -o /dev/null -w '%{http_code}\n' \
  -H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" \
  -H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET" \
  "https://$COMFY_HOSTNAME/system_stats"

# Both layers: expected 200.
curl -sS -o /dev/null -w '%{http_code}\n' \
  -H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" \
  -H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET" \
  -u "comfyui:$COMFYUI_KEY" \
  "https://$COMFY_HOSTNAME/system_stats"

# A gateway client key must not work on the ComfyUI host: expected 401.
curl -sS -o /dev/null -w '%{http_code}\n' \
  -H "CF-Access-Client-Id: $CF_ACCESS_CLIENT_ID" \
  -H "CF-Access-Client-Secret: $CF_ACCESS_CLIENT_SECRET" \
  -u "client-a:$CLIENT_A_KEY" \
  "https://$COMFY_HOSTNAME/system_stats"
```

Local Caddy checks, before DNS:

```bash
curl -sS -o /dev/null -w '%{http_code}\n' \
  -H 'Host: comfy.example.com' \
  http://127.0.0.1:18081/system_stats
# 401

curl -sS -H 'Host: comfy.example.com' -u "comfyui:$COMFYUI_KEY" \
  http://127.0.0.1:18081/system_stats
# 200

# The old shared path is not a ComfyUI route.
curl -sS -o /dev/null -w '%{http_code}\n' \
  -H 'Host: gateway.example.com' \
  http://127.0.0.1:18080/comfy/system_stats
# 404 (the gateway Caddyfile has no ComfyUI route)
```

Oversized upload:

```bash
dd if=/dev/zero of=/tmp/oversize.bin bs=1m count=35
curl -sS -o /dev/null -w '%{http_code}\n' \
  -H 'Host: comfy.example.com' -u "comfyui:$COMFYUI_KEY" \
  --data-binary @/tmp/oversize.bin \
  -H 'Content-Type: application/octet-stream' \
  http://127.0.0.1:18081/upload/image
# 413
```

Queue full:

```bash
# Inspect the queue first (no TCP 8188 listener).
sudo -u comfyui /usr/bin/curl --unix-socket \
  /Users/Shared/nulaunchpad/comfyui/run/comfyui.sock \
  -sS http://localhost/queue

# The diagnostic guard check. This does not reserve a queue slot.
sudo -u comfyui /usr/bin/curl --unix-socket \
  /Users/Shared/nulaunchpad/comfyui/run/queue-guard.sock \
  -sS -i http://localhost/check
# 200 below the limit, 429 at/above it, 503 if ComfyUI is unreachable.

# The admission path goes through the guard and holds the lock across submit.
sudo -u comfyui /usr/bin/curl --unix-socket \
  /Users/Shared/nulaunchpad/comfyui/run/queue-guard.sock \
  -sS -i -X POST -H 'Content-Type: application/json' \
  -d '{"prompt":{"1":{"class_type":"Test"}}}' \
  http://localhost/prompt
# 200 accepted or 429 at the limit; the body is forwarded to ComfyUI.
```

WebSocket handshake:

```bash
for WS_PATH in /ws '/comfy/ws?clientId=local-alias'; do
  curl -i --http1.1 --max-time 5 \
    -H 'Host: comfy.example.com' \
    -u "comfyui:$COMFYUI_KEY" \
    -H 'Connection: Upgrade' \
    -H 'Upgrade: websocket' \
    -H 'Sec-WebSocket-Version: 13' \
    -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' \
    "http://127.0.0.1:18081$WS_PATH"
  # HTTP/1.1 101 Switching Protocols for both paths.
done
```

`/comfy/ws` is a compatibility alias: Caddy strips `/comfy` before forwarding,
so ComfyUI receives `/ws`. The query string is preserved.

The handshake check proves Caddy forwarded the upgrade. A real ComfyUI client
should still verify that progress events arrive and that reconnect works after
Caddy or ComfyUI restarts.

### Local mock WebSocket rewrite test

The checked-in mock test starts a temporary Unix-socket WebSocket origin and a
temporary Caddy copy, then drives both paths through Caddy. It verifies the
`101` upgrade, Basic auth, the `/comfy` rewrite, query preservation, and a
WebSocket frame from the origin:

```bash
CADDY_BIN=/path/to/caddy \
  python3 deploy/gateway/comfyui/test_ws_rewrite.py
```

Expected output from Caddy 2.11.9:

```text
PASS /comfy/ws -> 101; upstream path=/ws, query=clientId=prefixed, frame=hello
PASS /ws -> 101; upstream path=/ws, query=clientId=native, frame=hello
```

This test uses a mock origin, so it proves the Caddy rewrite and upgrade path,
not live ComfyUI event delivery.

## 9. Rotation and operations

### Rotate the ComfyUI Basic key

1. Generate a new `comfyui` key and bcrypt hash.
2. Replace `COMFYUI_BCRYPT_HASH` in `comfyui.env` as `comfyui`.
3. Restart `com.nulaunchpad.comfyui-caddy`.
4. Verify the new key; remove the old key from clients.

### Rotate the ComfyUI Access token

1. Create a replacement `comfyui` service token.
2. Add its `result.id` to the ComfyUI application policy.
3. Update the client's `CF-Access-Client-Id`/`Secret`.
4. Remove and revoke the old token.

### Change limits

- Upload: edit `request_body` in the Caddyfile and `--max-upload-size` in the
  ComfyUI plist; restart Caddy and ComfyUI.
- Queue: edit `--max-queue` in the queue-guard plist; restart the guard.
- Retention: edit the arguments in the prune plist; run the job manually with
  `--dry-run` first.

### Stop and roll back

```bash
sudo launchctl bootout system/com.nulaunchpad.comfyui
sudo launchctl bootout system/com.nulaunchpad.comfyui-queue-guard
sudo launchctl bootout system/com.nulaunchpad.comfyui-prune
```

Stop the tunnel/access route before removing the account. Do not delete the
private output tree as part of a rollback unless the user explicitly wants the
generations removed. Removing the `comfyui` account while leaving files owned
by UID 550 creates orphaned data; reassign ownership first if preserving it.

## 10. Known limitations

- **Not a sandbox.** A dedicated user and read-only application/model trees
  limit filesystem damage, but do not block outbound network access, GPU use, or
  arbitrary code in reviewed custom nodes. Add a macOS sandbox, network egress
  controls, or a separate VM if the threat model requires it.
- **Queue admission scope.** The guard is atomic for the single Caddy-routed
  guard process. Custom-node submissions inside ComfyUI and additional guard
  processes bypass or break that guarantee; do not run more than one guard per
  ComfyUI instance.
- **No origin JWT validation.** Caddy trusts the tunnel and the Basic key; it
  does not verify `Cf-Access-Jwt-Assertion`. Keep Caddy loopback-only.
- **Basic auth.** Clients send an HTTP Basic key, not a Bearer token. Browser
  users see a Basic prompt after Access.
- **Upload caps are two layers, not content validation.** Caddy limits bytes;
  ComfyUI handles the file type. Do not treat a successful upload as safe.
- **Retention is file-based.** It does not prune ComfyUI history, workflow
  metadata, or output copied outside the configured directory. The size cap can
  delete recent files when a directory is over budget; run it when the queue is
  idle and keep the cap above normal working output.
- **Model writes are administrative.** The service user cannot download models
  into the model tree. Add models as root with the documented ownership.
- **Custom nodes are code.** A reviewed custom node can still read anything the
  service user can read and make network calls. Review and pin custom nodes.
