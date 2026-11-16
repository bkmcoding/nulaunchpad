# Isolated ComfyUI origin

This directory implements a dedicated ComfyUI trust boundary. It is separate
from the general AI gateway hostname and does not use the gateway client keys.

## Layout

| Path | Purpose |
| --- | --- |
| `provision-macos.sh` | Creates the hidden `comfyui` user/group, private data/socket tree, read-only model tree, helper scripts, Caddy config, and launchd plists |
| `comfyui_unix.py` | Launches ComfyUI with an aiohttp `UnixSite` instead of a TCP listener |
| `Caddyfile` | ComfyUI-only Caddy listener on `127.0.0.1:18081`, proxying to the Unix socket |
| `run-caddy.sh` | Sources `comfyui.env` and runs Caddy as `comfyui` |
| `comfyui.env.example` | ComfyUI-only Caddy Basic hash template |
| `queue_guard.py` | Loopback admission proxy that serializes `/queue` + `/prompt`, returning 429 at the limit; uses the Unix socket |
| `test_queue_guard.py` | Concurrent-submission test that proves the admission lock does not over-admit |
| `prune.py` | Age- and size-based output/temp retention, run as the service user |
| `launchd/com.nulaunchpad.comfyui.plist` | ComfyUI daemon on the Unix socket; no TCP 8188 |
| `launchd/com.nulaunchpad.comfyui-caddy.plist` | ComfyUI-only Caddy on `127.0.0.1:18081` |
| `launchd/com.nulaunchpad.comfyui-queue-guard.plist` | Queue guard on its mode-0600 Unix socket, limit 8 |
| `launchd/com.nulaunchpad.comfyui-prune.plist` | Daily retention job at 03:30 |

The full design and operations guide is
[`docs/comfyui-isolation.md`](../../../docs/comfyui-isolation.md).

## Filesystem contract

```text
/opt/nulaunchpad/comfyui/                 root:wheel, read-only to comfyui
  ComfyUI/                                reviewed application code
  venv/                                   Python environment
  comfyui_unix.py                         Unix-socket launcher
  Caddyfile                               ComfyUI-only Caddy config
  bin/run-caddy.sh
  bin/queue_guard.py
  bin/prune.py

/Users/Shared/nulaunchpad/comfyui/run/    comfyui:comfyui, 700
  comfyui.sock                            comfyui:comfyui, 600
  queue-guard.sock                        comfyui:comfyui, 600
/Users/Shared/nulaunchpad/comfyui/comfyui.env  comfyui:comfyui, 600
/Users/Shared/nulaunchpad/comfyui/models/ root:comfyui, dirs 550, files 440
/Users/comfyui/Library/Application Support/ComfyUI/
  output/ input/ temp/ user/              comfyui:comfyui, 700
/Users/comfyui/Library/Logs/ComfyUI/      comfyui:comfyui, 700
```

The service user cannot write application code or model files. Custom nodes must
be installed by an administrator and remain root-owned; do not give the service
user a writable `custom_nodes` directory.

## Provision

Install ComfyUI and its virtualenv first, then:

```bash
sudo deploy/gateway/comfyui/provision-macos.sh

# Fill in comfyui.env first (owner comfyui, mode 0600).
sudo launchctl bootstrap system /Library/LaunchDaemons/com.nulaunchpad.comfyui.plist
sudo launchctl bootstrap system /Library/LaunchDaemons/com.nulaunchpad.comfyui-queue-guard.plist
sudo launchctl bootstrap system /Library/LaunchDaemons/com.nulaunchpad.comfyui-caddy.plist
sudo launchctl bootstrap system /Library/LaunchDaemons/com.nulaunchpad.comfyui-prune.plist
```

Add models as the administrator, not as `comfyui`:

```bash
sudo install -o root -g comfyui -m 440 model.safetensors \
  /Users/Shared/nulaunchpad/comfyui/models/checkpoints/
```

The provisioning script does not download ComfyUI, models, or Python packages.
It also does not start the launchd jobs.

## Limits

- Caddy rejects `/upload/*` bodies above 32 MB.
- ComfyUI is started with `--max-upload-size 32`.
- Caddy rejects `/prompt` bodies above 4 MB.
- The queue guard rejects `/prompt` when running + pending is at least 8.
- The guard holds one process-wide lock across the `/queue` check and the
  upstream `/prompt` response; Caddy routes `/prompt` through the guard.
- Output is pruned after 7 days or when it exceeds 20 GB.
- Temp is pruned after 1 day or when it exceeds 2 GB.

Admission is atomic for the single guard process and the Caddy-routed path.
Prompts submitted directly inside ComfyUI by custom nodes are outside this
bound, and multiple guard processes must not share one ComfyUI instance.
`GET /check` is diagnostic and does not reserve a slot.

## Validate

```bash
plutil -lint deploy/gateway/comfyui/launchd/*.plist
bash -n deploy/gateway/comfyui/provision-macos.sh deploy/gateway/comfyui/run-caddy.sh
python3 -m py_compile deploy/gateway/comfyui/queue_guard.py deploy/gateway/comfyui/prune.py deploy/gateway/comfyui/comfyui_unix.py
python3 deploy/gateway/comfyui/test_queue_guard.py
CADDY_BIN=/path/to/caddy \
  python3 deploy/gateway/comfyui/test_ws_rewrite.py

lsof -nP -iTCP:8188 -sTCP:LISTEN  # must be empty
ls -l /Users/Shared/nulaunchpad/comfyui/run/comfyui.sock  # srw------- comfyui
sudo -u comfyui /usr/bin/curl --unix-socket \
  /Users/Shared/nulaunchpad/comfyui/run/comfyui.sock \
  -fsS http://localhost/system_stats
sudo -u comfyui /usr/bin/curl --unix-socket \
  /Users/Shared/nulaunchpad/comfyui/run/queue-guard.sock \
  -fsS http://localhost/check

python3 deploy/gateway/comfyui/prune.py \
  --output-dir "$HOME/Library/Application Support/ComfyUI/output" \
  --temp-dir "$HOME/Library/Application Support/ComfyUI/temp" \
  --dry-run
```

The Caddy hostname route, Access application, and end-to-end checks are in the
full guide.
