# NuLaunchpad macOS Host-Agent Implementation Plan

**Status:** discovery, health, and launchd start/stop are implemented. This
includes the Go agent under `host-agent/`, signed Panel client/transport, schema
and settings, admin discovery, catalog mapping, durable operations and audit,
root-admin controls, and lazy recovery. mTLS, source-IP allowlists, rate limiting,
and a queue-backed recovery backstop remain deployment work.

**Contract:** [`host-agent-contract.md`](host-agent-contract.md), contract
`1.1`, wire revision `2`.

**Spike status:** the launchd lifecycle and delayed recovery job were validated
on 2026-11-15; see Task 0.5. The agent and Panel adapter now implement the
control slice; the status route and new-control recovery path do not depend on
the delayed job.

**Scope:** run the Mac LLM, image and voice services as per-user `launchd`
LaunchAgents, expose a private authenticated control API from a macOS agent, and
add the NuLaunchpad adapter that starts, stops and health-checks those services.

This plan does **not** expose the agent to the public internet, move the services
into Pterodactyl, run the services as root, install models automatically, or add
stack-level orchestration. The administrator selects and installs model files
during preflight; the agent never downloads models.

Paths in the task sections are relative to the repository root unless a path
starts with `host-agent/` or `docs/`.

### Delivered control slice

The control slice is implemented:

- `host-agent/` serves `GET /v1/host`, `GET /v1/services`,
  `POST /v1/services/{id}/health`, `POST /v1/services/{id}/start`,
  `POST /v1/services/{id}/stop`, and `GET /v1/operations/{id}` with HMAC
  contract 1.1 / wire revision 2, request-ID echo, persistent replay protection,
  durable operations, strict pre-dispatch audit, and launchd start/stop.
- The Panel registers server-only agent settings, signs and bounds every agent
  request, verifies discovery compatibility, maps unique `agent_service_id`
  catalog rows, merges at most 25 agent health results, and stores control
  audit rows with dispatch leases and lazy recovery.
- Root administrators can start or stop an allowlisted stopped/error/running
  LaunchAgent from the Launchpad. The UI never reports success for `accepted`,
  surfaces `unknown` distinctly, and requires acknowledgement before another
  action.

Deferred deployment work: mTLS/client certificates, source-IP allowlists,
rate limiting beyond health reuse, and a queue-backed recovery job. The
LaunchAgent packaging and a disposable install smoke test are present; the live
Panel-to-agent TLS path and a real service/LLM LaunchAgent deployment remain
unverified on a macOS host.

---

## 1. Decision summary

| Decision | Choice | Reason |
| --- | --- | --- |
| launchd domain | Per-user `gui/$UID` LaunchAgents | No root, same session as the GPU/Metal services, and the agent can manage sibling jobs with the user's own `launchctl` domain |
| Agent location | `~/Library/LaunchAgents/com.nulaunchpad.agent.plist` | Starts at login, restarts on failure, and does not need a privileged helper |
| Agent language | Go, one universal macOS binary | Standard-library HTTP/TLS/HMAC, a single signed binary, and no Swift/Xcode runtime dependency |
| Agent state | File-backed nonce and operation journals | A single-user agent needs atomic, durable claims without a database daemon; broader multi-worker agent deployments would need a shared store |
| Service state source | `/bin/launchctl print gui/$UID/$LABEL` | The supported way to observe a loaded job, its state and PID |
| Start | `launchctl bootstrap` if unloaded, then `launchctl kickstart` | Works for `RunAtLoad=false` on-demand jobs and avoids restarting an already-running process |
| Stop | `launchctl bootout gui/$UID/$LABEL` | Unloads the job and sends `SIGTERM`, escalating to `SIGKILL` after `ExitTimeOut`; `KeepAlive` cannot restart an unloaded job |
| Agent network | Private VPN/Tailscale or loopback only | The Panel backend calls the agent; the browser never does |
| NuLaunchpad mapping | New `agent` catalog kind | Existing `link` and `pterodactyl` kinds remain unchanged |
| Control authorization | Root administrator only in the first release | Matches the contract and avoids inventing a per-user host permission model |
| Rollout | `agent_enabled=false` and `agent_control_enabled=false` by default | Health discovery can be enabled without enabling control |

### 1.1 Why not a system LaunchDaemon

A system LaunchDaemon with `UserName` can start before login and can reach Metal
on current macOS, but controlling it requires root or a privileged helper. That
turns a small home-lab launcher into a root service with a network API.

The first release deliberately uses a logged-in user session:

- The LLM and voice services, and image once a backend is selected, need the same user's model files, caches, and GPU access.
- The agent can `bootstrap`, `bootout`, `kickstart` and `print` jobs in its own
  `gui/$UID` domain without `sudo`.
- No privileged helper, no `sudoers`, and no root-owned agent config.
- A stolen agent credential is bounded by the fixed LaunchAgent allowlist and
  the user's existing permissions.

The cost is explicit: **the service user must be logged in**. For a headless Mac
mini or Mac Studio, configure automatic login and disable sleep, and understand
the FileVault trade-off. If boot-before-login is mandatory, that is a separate
system-daemon profile with a privileged helper and is out of scope for this
plan.

---

## 2. Topology

```text
Browser
  │  Panel session, CSRF/same-origin, root-admin check
  ▼
NuLaunchpad backend (Pterodactyl Panel)
  │  HTTPS + HMAC; optional mTLS; private VPN/Tailscale address
  ▼
nulaunchpad-agent (LaunchAgent, gui/501)
  │  fixed service IDs; fixed actions; no shell
  ├── launchctl print/bootstrap/kickstart/bootout
  ▼
com.nulaunchpad.llm      llama.cpp llama-server; LM Studio is health-only if used
com.nulaunchpad.image    no backend selected; no plist until preflight
com.nulaunchpad.voice    whisper.cpp whisper-server
```

The Panel may run on a remote Linux host. In that case the Mac and Panel join the
same Tailscale/WireGuard network; the agent binds to the Mac's private VPN
address, and the firewall/ACL allows only the Panel's address. If the Panel runs
on the same Mac, bind the agent to `127.0.0.1`.

The agent must never bind `0.0.0.0` or be port-forwarded to the internet. The
browser must never receive the agent URL, HMAC key ID, secret, plist path,
launchd label, or target command.

---

## 3. macOS service layer

### 3.1 Labels and files

Use one label and one plist per service:

| Service ID | launchd label | Plist |
| --- | --- | --- |
| `llm` | `com.nulaunchpad.llm` | `~/Library/LaunchAgents/com.nulaunchpad.llm.plist` |
| `image` | `com.nulaunchpad.image` | `~/Library/LaunchAgents/com.nulaunchpad.image.plist` |
| `voice` | `com.nulaunchpad.voice` | `~/Library/LaunchAgents/com.nulaunchpad.voice.plist` |
| agent | `com.nulaunchpad.agent` | `~/Library/LaunchAgents/com.nulaunchpad.agent.plist` |

The agent config stores the exact label and plist path. The agent must reject:

- the agent's own label or plist;
- a path outside `~/Library/LaunchAgents`;
- a symlink, non-regular file, or file not owned by the agent user;
- a plist whose `Label` does not match the configured label;
- duplicate labels or duplicate service IDs;
- a service ID that does not match `^[a-z0-9][a-z0-9-]{0,63}$`.

The control slice validates the label shape and absolute plist path, then reads
the administrator-owned plist to check its ownership, mode, exact `Label`, and
an optional `ExitTimeOut` of 20–25 seconds before dispatch. Health-only launchd
services do not need these control checks.

The plist is administrator-owned configuration, not request data. The agent
never writes a plist, never accepts a plist path from the network, and never
constructs a command from request values. Pre-create the two log files with
mode `0600` in a `0700` directory; launchd opens them in append mode and does not
fix permissions for you.

### 3.2 Preflight stack inventory

**This is a gate, not a documentation step.** Do not create, bootstrap or
kickstart a service plist until every field below has been observed on the
target Mac and recorded in the deployment inventory. If a field is unknown, that
service is not ready for launchd: leave it health-only or out of the first
release. Never fill a gap with an example from this plan.

For each `llm`, `image` and `voice` row, capture:

| Field | Evidence to record |
| --- | --- |
| Executable | Absolute real path, version, architecture, owner and signature/notarization where applicable. Do not record a `PATH` lookup or a shell alias. |
| Launch mode | Whether it stays in the foreground. Run it manually, compare parent/child processes, and confirm it does not fork and exit. |
| Arguments | Exact argument vector, config file, model selection and `WorkingDirectory`. A plist cannot expand `~`, globs or shell variables. |
| Listener | Host and port, plus `lsof -nP -iTCP:<port> -sTCP:LISTEN` and a probe from the same user/network namespace. |
| Readiness | Method, URL, expected status and what the response proves. Probe during model load and after unload; an open port is not readiness. |
| Models | Absolute path, format/quantization, size and whether another app (such as LM Studio) may move or evict it. |
| Environment | Every non-default variable, its source and whether it contains a secret. Secrets belong in a `0600` config or keychain, never the plist. |
| Logs | Absolute stdout/stderr paths, directory ownership and mode. |
| Stop | `SIGTERM` behavior, child processes, GPU/Metal cleanup, port release and worst-case time against `ExitTimeOut`. |
| Rollback | The exact foreground command that reproduces the service without launchd. |

#### Observed stack on the current Mac (2026-11-15)

| Role | Observation | Preflight status |
| --- | --- | --- |
| LLM | Homebrew `llama.cpp 0.9.0` at `/opt/homebrew/opt/llama.cpp/bin/llama-server`; four LM Studio models under `~/.lmstudio/models`, including a Q5_K_M GGUF under `~/.lmstudio/models/DavidAU/`. LM Studio `0.4.28+2` is installed at `/Applications/LM Studio.app` with CLI `~/.lmstudio/bin/lms`. | Candidate: `llama-server`; exact GGUF and `/health` behavior must be verified. |
| Image | No image-generation backend was found installed or listening. | **Blocked:** no plist. |
| Voice | Homebrew `whisper.cpp 1.9.5` at `/opt/homebrew/opt/whisper.cpp/bin/whisper-server`; routes include `/health`, `/inference` and `/load`. No GGML model file was found in the bounded search. | **Blocked:** model path and free port required. |

LM Studio is not a foreground launchd job on this Mac. `lms server start --bind
127.0.0.1 --port 1234` returned success immediately; the listener belonged to
the running LM Studio.app process, not to the CLI. `GET /v1/models` returned 200
with four models while `/api/v0/models` reported `"state": "not-loaded"`;
`lms server stop` stopped the server. A plist whose `ProgramArguments` are
`lms server start` would be seen as `stopped` by launchd while the server remains
up, and `bootout` would not stop it. `GET /v1/models` is also not a sufficient
readiness check: it returned 200 while every model was `not-loaded`. If LM
Studio is health-only, add a wrapper that returns a non-200 status unless the
selected model is loaded, or document the weaker health semantics explicitly.

For launchd control, use `llama-server` after verifying it with the GGUF model:
it stays in the foreground and owns the model and health endpoint. If LM Studio
must be the LLM runtime, make `llm` health-only (no start/stop), or add an
administrator-owned wrapper that starts the app server and stops it on
`SIGTERM`. Do not reuse an earlier illustrative plist.

At inventory time `127.0.0.1:1234` and `127.0.0.1:9931` were free, while `8080`
and `8081` were already bound by an SSH forward. Those are observations, not
allocations. Re-check ports immediately before assigning them, and give every
service an explicit host and port.

The image row is intentionally unresolved. The installed `llama.cpp` keg also
contains `llama-diffusion-cli`, but no diffusion model was found and it is a CLI,
not an HTTP service; do not treat it as the image backend. Do not substitute a
generic image backend from an earlier draft. Select and install a backend only
if image generation is in scope; then inventory its foreground command, model
path, port and readiness endpoint. The first release may ship without `image`.

`whisper-server` is the actual voice executable. Its default port `8080`
conflicts with the observed SSH listener. `-m` must point at an absolute GGML
model path; the relative default `models/ggml-base.en.bin` is not suitable.
`GET /health` is the readiness route; `/inference` is the workload endpoint.
Neither `llama-server` nor `whisper-server` requires a service-specific
environment variable in the observed commands. Set `HOME` and `PATH`, pass the
model and port as arguments, and verify under `env -i`. Any Hugging Face token
stays in a `0600` file or keychain, never in the plist.

Use this sequence for every candidate, with the executable, argument array,
port and health URL from the inventory. Record the output in the runbook.

```bash
EXE=/absolute/path/to/server
PORT=9931   # replace with the port selected in the inventory
ARGS=(--host 127.0.0.1 --port "$PORT")
HEALTH_URL="http://127.0.0.1:${PORT}/health"

"$EXE" "${ARGS[@]}" &
pid=$!
sleep 2
ps -o pid=,ppid=,command= -p "$pid"
lsof -nP -iTCP:"$PORT" -sTCP:LISTEN
curl -sS -o /dev/null -w 'HTTP %{http_code}\n' "$HEALTH_URL"
kill -TERM "$pid"
wait "$pid"
lsof -nP -iTCP:"$PORT" -sTCP:LISTEN
```

If the command exits before the probe, the service is not a launchd
foreground candidate. If `kill` has no process to signal, it forked; fix that
before writing a plist. Repeat the probe while the model is loading and again
when it is ready, and record both status codes.

Before writing a plist, all of these must be true:

- [ ] The command stays in the foreground for at least one minute and the PID
      launchd will own is the process serving health.
- [ ] The chosen host/port is free; the readiness URL returns the expected
      status when ready, and a non-success state is observable while loading.
- [ ] The model path is absolute, readable by the service user, and not a glob
      or a symlink into a cache that another app may evict.
- [ ] `SIGTERM` exits within `ExitTimeOut`, releases the port and leaves no
      orphan child process.
- [ ] Every environment variable is listed; no secret appears in
      `ProgramArguments` or `EnvironmentVariables`.
- [ ] The same command works after `launchctl bootout`/`bootstrap`, not only
      from an interactive shell.
- [ ] The exact executable and model versions are recorded; upgrades trigger a
      new inventory.

Record the completed inventory in the deployment runbook or a local `0600`
file. Keep secrets and full home paths out of a public repository; the plan
contains only sanitized observations.

### 3.3 Service plists

Start from these rules for every confirmed service:

- `RunAtLoad` **false**. The agent decides when to start the service.
- `KeepAlive` **false** for on-demand jobs. A crash leaves the job loaded but
  stopped, and the next start is explicit. `KeepAlive=true` is allowed, but
  `bootout` still stops it because the job is removed from the domain.
- `ProcessType` `Interactive` so macOS does not apply background throttling to
  an inference service.
- `ExitTimeOut` 20–25 seconds. This is the grace period between `SIGTERM` and
  `SIGKILL` when the job is stopped. It must stay below the agent's 30-second
  operation deadline; a 60-second model unload would make every stop report
  `unknown`. If a service genuinely needs longer, the contract deadline must be
  raised deliberately, not hidden in the plist.
- `ThrottleInterval` 10 seconds.
- `WorkingDirectory` must exist and contain no secrets in its name.
- `ProgramArguments` must use absolute paths. No shell wrapper is required; if
  one is used, it is still the administrator's plist, not agent input.
- `StandardOutPath` and `StandardErrorPath` under
  `~/Library/Logs/NuLaunchpad/`, mode `0600`.
- Set `HOME`, `PATH` (`/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin`),
  model-cache variables, and `PYTHONUNBUFFERED=1` where relevant.
- Do **not** put API keys or tokens in the plist. LaunchAgent plists are not a
  secret store. Use a `0600` application config file or the app's keychain
  support.

Post-preflight LLM plist template. Do not write this file until §3.2 is
complete and the GGUF path, port and readiness behavior are confirmed.

```xml
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN"
  "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>com.nulaunchpad.llm</string>

    <key>ProgramArguments</key>
    <array>
        <string>/opt/homebrew/opt/llama.cpp/bin/llama-server</string>
        <string>--model</string>
        <string>/Users/REPLACE_ME/.lmstudio/models/.../model.gguf</string>
        <string>--host</string>
        <string>127.0.0.1</string>
        <string>--port</string>
        <string>9931</string>
        <string>--no-webui</string>
    </array>

    <key>WorkingDirectory</key>
    <string>/Users/REPLACE_ME</string>

    <key>RunAtLoad</key>
    <false/>
    <key>KeepAlive</key>
    <false/>
    <key>ProcessType</key>
    <string>Interactive</string>
    <key>ExitTimeOut</key>
    <integer>25</integer>
    <key>ThrottleInterval</key>
    <integer>10</integer>

    <key>EnvironmentVariables</key>
    <dict>
        <key>HOME</key>
        <string>/Users/REPLACE_ME</string>
        <key>PATH</key>
        <string>/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin</string>
    </dict>

    <key>StandardOutPath</key>
    <string>/Users/REPLACE_ME/Library/Logs/NuLaunchpad/llm.out.log</string>
    <key>StandardErrorPath</key>
    <string>/Users/REPLACE_ME/Library/Logs/NuLaunchpad/llm.err.log</string>
</dict>
</plist>
```

Use the equivalent confirmed foreground command for the other services:

| Service | Foreground command after preflight confirmation | Readiness |
| --- | --- | --- |
| LLM | `/opt/homebrew/opt/llama.cpp/bin/llama-server -m <GGUF> --host 127.0.0.1 --port <LLM_PORT> --no-webui` | `GET /health` |
| Image | none; blocked until a real backend is selected and inventoried | none |
| Voice | `/opt/homebrew/opt/whisper.cpp/bin/whisper-server -m <GGML> --host 127.0.0.1 --port <VOICE_PORT>` | `GET /health` |

Do not use a command until its row is confirmed. The administrator owns the
plist and the model paths. If the service daemonizes or forks into the
background, launchd will see the parent exit; run the foreground server mode,
use an explicit wrapper with cleanup, or leave that service health-only. LM
Studio is the concrete example: `lms server start` returns while the app keeps
the listener.

### 3.4 State model

Read state with:

```bash
/bin/launchctl print gui/$(id -u)/com.nulaunchpad.llm
```

The internal state reader returns both a mapped state and a `loaded` boolean.
`launchctl print` exit 0 means loaded; “Could not find service” means not loaded.
Both a loaded idle job and an unloaded job map to the public state `stopped`, but
the control path needs the boolean: an unloaded job needs `bootstrap`, while a
loaded idle job needs only `kickstart`.

Mapping:

| `launchctl print` observation | Agent service state | Health when no HTTP probe |
| --- | --- | --- |
| exit 0, `state = running`, `pid` present | `running` | `up` |
| exit 0, `state = waiting` | `stopped` | `down` |
| exit 0, `state = not running`, last exit 0 or `(never exited)` | `stopped` | `down` |
| exit 0, `state = not running`, last exit non-zero or terminating signal | `error` | `down` |
| exit 0, `state = spawn scheduled`, `xpcproxy`, or `starting` | `starting` | `degraded` |
| exit 0, `state = exiting` | `stopping` | `degraded` |
| exit 0, `state = throttled` | `error` | `down` |
| exit non-zero with “Could not find service” | `stopped` | `down` |
| any other read/parse/permission failure | `unknown` | `unknown` |

`launchctl print` output is human-readable and can change between macOS
releases. Parse only the known `state`, `pid`, `last exit code` and `last
terminating signal` lines; if the state line is absent or unrecognized, return
`unknown`. Keep fixtures for macOS 14, 15, 26 and 27.2 and run them in CI.

### 3.5 Health with a readiness endpoint

A running launchd job is not necessarily ready. LLM and image models can take
minutes to load. For a `running` job, the launchd state is context, not an
override of the HTTP result; configure `health.mode = "http"` for the confirmed
services and run the probe from the agent:

- A `stopped`, `error` or `throttled` job is `down`.
- A `starting` or `stopping` job is `degraded`.
- A state read or parser failure is `unknown`.
- A `running` job with no HTTP probe configured is `up`.
- A `running` job with an HTTP probe follows the normal HTTP mapping below.

A running launchd job does not change the HTTP result. Connection refused,
connection reset, an empty reply or send failure after connecting, and HTTP 5xx
are `down`. Connect/read timeout, DNS failure, and TLS verification failure are
`unknown`. Another reachable but unexpected HTTP status is `degraded`. A launchd
job in `starting` or `stopping` is `degraded`.

A process that is running but has not opened its readiness port is therefore
`down` when the socket refuses the connection, not `degraded` merely because the
model is still loading. If the probe times out or cannot verify DNS/TLS, it is
`unknown`; NuLaunchpad could not tell whether the service is ready. The control
API may separately show an operation as `starting`; that is operation state, not
health.

<!-- launchd-health-table:start -->
| launchd state | probe observation | health |
| --- | --- | --- |
| `running` | expected HTTP status | `up` |
| `running` | another reachable HTTP status | `degraded` |
| `running` | HTTP 5xx | `down` |
| `running` | connection refused or reset | `down` |
| `running` | empty reply or send failure after connecting | `down` |
| `running` | connect/read timeout | `unknown` |
| `running` | DNS failure | `unknown` |
| `running` | TLS verification failure | `unknown` |
| `running` | unclassified transport failure | `unknown` |
| `running` | no HTTP probe configured | `up` |
| `starting` or `stopping` | any | `degraded` |
| `stopped`, `error`, or `throttled` | any | `down` |
| state unreadable | any | `unknown` |
<!-- launchd-health-table:end -->

The health response keeps the contract's `state`, `http_status`, `latency_ms`,
`checked_at` and sanitized `message` shape. It never includes the URL, plist,
label or model path.

### 3.6 Start and stop commands

Start, in order:

1. Read state and `loaded`.
2. `running` -> return `200 noop`.
3. `starting` or `stopping` -> `409 state_conflict`.
4. `stopped` or `error`:
   - If the job is loaded in `error`, `bootout` it first to clear the crash
     state; re-read `loaded`.
   - `bootstrap gui/$UID /path/to/plist` if `loaded` is false. If bootstrap
     returns the ambiguous `Bootstrap failed: 5: Input/output error`, re-read
     `launchctl print`; continue only if the job is now loaded, otherwise fail.
   - `kickstart gui/$UID/label` (without `-k`; never kill a running process).
5. Poll until `state = running` or the 30-second operation deadline.
6. If the process exits or the state remains `starting`, record `failed` or
   `unknown` according to the contract; never report `succeeded` from a successful
   command exit alone.

Stop, in order:

1. Read state.
2. `stopped` -> return `200 noop`.
3. `starting` or `stopping` -> `409 state_conflict`.
4. `bootout gui/$UID/label`.
5. Poll until the job is no longer loaded or is in a stopped state.
6. If `bootout` says “No such process”, treat it as a no-op.
7. If the job is still loaded at the deadline, return `unknown` with
   `operation_timeout`.

`bootout` sends `SIGTERM` and escalates to `SIGKILL` after the plist's
`ExitTimeOut`. The service should handle `SIGTERM` and flush model state. Do not
use `launchctl kill SIGTERM` as the stop primitive: with `KeepAlive=true`,
launchd can immediately restart the job.

---

## 4. Agent design

### 4.1 Repository layout

```text
host-agent/
├── go.mod
├── cmd/nulaunchpad-agent/main.go
├── internal/
│   ├── api/              # HTTP handlers, middleware, response envelopes
│   ├── audit/            # append-only JSONL audit
│   ├── auth/             # key loading, HMAC, nonce store, rate limits
│   ├── config/           # TOML loading and strict validation
│   ├── launchd/          # command runner, state parser, start/stop
│   ├── operation/        # state machine, idempotency, service locks
│   ├── store/            # SQLite schema and transactions
│   └── tlsutil/          # TLS/mTLS, CA, SPKI pin
├── testdata/
│   ├── launchctl/        # captured `launchctl print` fixtures
│   └── plists/           # dummy test jobs
├── packaging/
│   ├── com.nulaunchpad.agent.plist
│   └── install-agent.sh
└── README.md
```

The `.pteroext` packaging script already lists runtime paths explicitly, so the
Go agent, its tests and `packaging/` are not shipped inside the Panel extension
archive. Build a separate `nulaunchpad-agent-darwin-universal.tar.gz` artifact
for the Mac.

The delivered control slice contains `auth`, `audit`, `api`, `config`,
`health`, `launchd` state parsing and control commands, the file-backed `replay`
and `operations` stores, and the `packaging/` installer/smoke-test scripts. The
`tlsutil/` mTLS path remains deferred deployment work.

Use Go 1.24+, `github.com/BurntSushi/toml` for config, and the file-backed
nonce/operation journals. `modernc.org/sqlite` (pure Go, no CGO) remains an
option if a future multi-worker agent needs shared state. The binary is built for
`darwin/arm64` and `darwin/amd64`, then combined with `lipo` if a universal
binary is wanted. Sign and notarize distribution builds with a Developer ID;
local development builds can run unsigned.

### 4.2 Agent configuration

The current control profile is in
[`host-agent/config.example.toml`](../host-agent/config.example.toml): it has
`nonce_file` and `operation_file` instead of SQLite state, no mTLS/source-IP
fields, and service actions may be `health`, `start`, and `stop`. The illustrative
block below still shows the future SQLite/mTLS profile; use the example file as
the authoritative current configuration.

```toml
listen = "100.64.0.5:9443"          # Tailscale/WireGuard address, or 127.0.0.1
require_mtls = false
tls_cert_file = "/Users/REPLACE_ME/Library/Application Support/NuLaunchpad/agent/agent.crt"
tls_key_file = "/Users/REPLACE_ME/Library/Application Support/NuLaunchpad/agent/agent.key"
client_ca_file = "/Users/REPLACE_ME/Library/Application Support/NuLaunchpad/agent/client-ca.crt"
allowed_source_ips = ["100.64.0.10"]
audit_file = "/Users/REPLACE_ME/Library/Logs/NuLaunchpad/agent-audit.jsonl"
state_file = "/Users/REPLACE_ME/Library/Application Support/NuLaunchpad/agent/agent.sqlite3"

[[keys]]
id = "nlp-prod-1"
secret_file = "/Users/REPLACE_ME/Library/Application Support/NuLaunchpad/agent/keys/nlp-prod-1"

[[services]]
id = "llm"
name = "Local LLM (llama.cpp)"
kind = "launchd"
label = "com.nulaunchpad.llm"
plist = "/Users/REPLACE_ME/Library/LaunchAgents/com.nulaunchpad.llm.plist"
actions = ["health", "start", "stop"]

[services.health]
mode = "http"
url = "http://127.0.0.1:9931/health"   # replace with the confirmed LLM port
expected_status = 200
timeout_ms = 3000

# Image is intentionally omitted until §3.2 selects and inventories a real
# backend. Its preflight row is currently blocked; do not add a placeholder
# service with an invented port or readiness URL.

[[services]]
id = "voice"
name = "Voice services (whisper.cpp)"
kind = "launchd"
label = "com.nulaunchpad.voice"
plist = "/Users/REPLACE_ME/Library/LaunchAgents/com.nulaunchpad.voice.plist"
actions = ["health", "start", "stop"]

[services.health]
mode = "http"
url = "http://127.0.0.1:8082/health"   # replace with the confirmed voice port
expected_status = 200
timeout_ms = 3000
```

Validation rules:

- `listen` must be a loopback or private address. Reject `0.0.0.0`, `::`,
  link-local, multicast, and public addresses unless an explicit future
  configuration escape hatch is added. The contract's private-binding rule wins.
- If `listen` is not loopback, `allowed_source_ips` is required and must contain
  only the Panel's private address(es).
- The domain is derived from `os.Getuid()` as `gui/<uid>`. It is not configurable.
- Every `plist` must resolve under `~/Library/LaunchAgents`, be a regular file,
  be owned by the agent user, not be group/world writable, and have a matching
  `Label`.
- A service with `start` or `stop` must be `kind = "launchd"`.
- A service with `health` must have a valid `[services.health]` block; a
  models-only HTTP service may omit it. HTTP targets may be loopback or
  private; reject credentials, non-HTTP schemes, metadata/link-local
  destinations and the agent's own listener.
- `actions` is an explicit subset of `health`, `start`, `stop`.
- The agent's own label and plist are rejected.
- At least one active key is required; at least two key IDs are supported for
  rotation.
- The config file, key files, TLS key, SQLite state file and audit directory are
  `0600`/`0700` and owned by the agent user. Invalid configuration exits before
  the listener is opened.
- The agent's own plist sets `HOME`, `PATH`, `WorkingDirectory` and both log
  paths; launchd jobs do not inherit a login shell environment.

### 4.3 Durable state

The control slice persists accepted nonces in the append-only JSONL store
configured by `nonce_file` and operations/idempotency claims in the atomic JSON
journal configured by `operation_file`. It has no SQLite tables and no rate-limit
store. The SQLite schema below remains a future design for a multi-worker agent:

```text
nonces(key_id, nonce, accepted_at)                 PRIMARY KEY(key_id, nonce)
operations(id, service_id, action, state, key_id,
           request_id, idempotency_sha256, accepted_at,
           started_at, finished_at, error_code, message)
idempotency(key_id, idempotency_key, operation_id) UNIQUE(key_id, idempotency_key)
service_locks(service_id, operation_id, expires_at) PRIMARY KEY(service_id)
rate_limits(bucket, window_start, count)           PRIMARY KEY(bucket, window_start)
```

- Open SQLite with WAL, `busy_timeout`, foreign keys and `synchronous=FULL`.
- Claim nonce, idempotency and service lock in one `BEGIN IMMEDIATE`
  transaction before dispatch.
- Prune nonces older than 10 minutes; retain operations/idempotency for at least
  7 days.
- On startup, any `running` operation becomes terminal `unknown` with
  `operation_interrupted`. A `queued` operation may resume only if the service
  lock is still valid and no dispatch was recorded.
- The agent holds no lock across a 30-second action deadline. Poll in small
  increments and release on terminal state.

### 4.4 API additions to the contract

The existing `/v1` paths stay unchanged. The macOS profile adds:

- `capabilities` values `health.launchd` and `control.launchd`.
- `kind: "launchd"` services in `GET /v1/services`.
- The state mapping in §3.4.
- The combined launchd/HTTP health behavior in §3.5.
- `X-NLP-Request-Id` echoed on every response so NuLaunchpad can verify it is
  reading the response to its own request.
- The launchd allowlist block in §4.2; labels and plist paths are never returned
  by the API.

`GET /v1/services` still returns only `id`, `name`, `kind`, `actions`, `state`
and sanitized `last_health`. It must not return `label`, `plist`, `ProgramArguments`,
`WorkingDirectory`, model paths or environment variables.

### 4.5 Audit and security

- Append-only JSONL audit at `~/Library/Logs/NuLaunchpad/agent-audit.jsonl`,
  mode `0600`, parent directory `0700`.
- Open with `O_APPEND|O_CREAT|O_NOFOLLOW`, write one complete line, and `fsync`
  before accepting a control request.
- Log request ID, key ID, source IP, service ID, action, result, operation ID,
  state, duration and hashed idempotency key. Never log secrets, signatures, raw
  keys, URLs, plists or command output.
- Audit failure on control is fail-closed (`503 unavailable`).
- TLS: `tls.Config` minimum TLS 1.2, TLS 1.3 preferred, AEAD suites only,
  certificate verification, optional mTLS, optional SPKI pin (64 lowercase
  hex).
- HMAC verification happens before service lookup. Unknown key, bad signature,
  stale timestamp, replayed nonce and missing mTLS certificate all return the
  same `401 authentication_failed`.
- Rate limits: 60 authenticated requests/minute/key/IP, 10 authentication
  failures/minute, one health probe per service per second, one non-terminal
  operation per service, 10 accepted controls/key/minute.
- The agent does not enable CORS, does not accept cookies or Panel sessions, and
  does not proxy arbitrary paths or methods.
- The agent runs as the logged-in user, not root. Its strongest local capability
  is loading a plist as that user; the config file is the trust boundary.

---

## 5. NuLaunchpad adapter

### 5.1 Database changes

Agent mapping migration
`2026_11_15_000001_add_agent_service_id_to_ext_nulaunchpad_services_table.php`:

```text
ext_nulaunchpad_services
+ agent_service_id  varchar(64) nullable, unique
```

Rules:

- `agent_service_id` is required when `kind = "agent"`, null otherwise.
- A duplicate `agent_service_id` fails validation.
- Existing `link` and `pterodactyl` rows are untouched.
- The catalog reads advertised actions from signed agent discovery; it does not
  store an action snapshot. Control actions are exposed only for root admins
  when `agent_control_enabled` is on.

Control migration `2026_11_15_000002_create_ext_nulaunchpad_agent_actions_table.php`:

```text
id                     bigint primary key
public_id              uuid unique
user_id                bigint nullable
catalog_service_id     bigint nullable
agent_service_id       varchar(64)
action                 varchar(8)          # start | stop
agent_key_id           varchar(64)
idempotency_key        uuid unique
request_id             uuid
claim_token            varchar(64) nullable
claim_expires_at       timestamp nullable
dispatch_started_at    timestamp nullable
agent_operation_id     varchar(64) nullable
state                  varchar(16)         # requested|accepted|succeeded|failed|noop|unknown
http_status            smallint nullable
error_code             varchar(64) nullable
acknowledged_at        timestamp nullable
acknowledged_by        bigint nullable
created_at             timestamp
updated_at             timestamp
finished_at            timestamp nullable
```

Indexes: `public_id`, `(catalog_service_id, state)`,
`(agent_key_id, state)`, `(state, claim_expires_at)`. Retain rows for 90 days.
`catalog_service_id` and `user_id` may use `nullOnDelete` so audit survives
catalog/user deletion. The browser only receives `public_id`, never the agent
operation ID, idempotency key, claim token or target.

### 5.2 Settings

Register these through `ExtensionSettingDefinition`. Agent settings are
server-side only: **no `frontend()`** on any agent setting. The control slice
implements `agent_enabled`, `agent_control_enabled`, base URL, key ID/secret,
CA bundle path, SPKI pin, timeout, control lease, and response cap. Client
certificate/key fields remain deferred with mTLS.

| Key | Default | Field | Secret | Purpose |
| --- | --- | --- | --- | --- |
| `agent_enabled` | `false` | toggle | no | Master switch; must be true before discovery, health or control |
| `agent_control_enabled` | `false` | toggle | no | Start/stop switch; health remains available when false |
| `agent_base_url` | empty | text | no | Private HTTPS origin, no path/query/credentials |
| `agent_key_id` | empty | text | no | Active HMAC key ID |
| `agent_key_secret` | empty | password/secret | server-side | Base64url HMAC secret; the current implementation uses a password field and does not claim application-key encryption |
| `agent_ca_certificate` | empty | text | no | Absolute path to a readable CA bundle; empty uses system trust |
| `agent_public_key_pin` | empty | text | no | Optional SPKI SHA-256 pin: exactly 64 lowercase hex characters; empty disables |
| `agent_client_certificate` | empty | password/secret | yes | Optional base64-encoded mTLS client certificate PEM (deferred) |
| `agent_client_key` | empty | password/secret | yes | Optional base64-encoded mTLS client key PEM (deferred) |
| `agent_timeout_ms` | `5000` | number | no | Connect/read timeout, 1000–10000 |
| `agent_control_lease_ms` | `15000` | number | no | 10000–30000 and at least timeout + 2000 |
| `agent_max_response_bytes` | `65536` | number | no | Response cap, 1 KiB–1 MiB |

`HostAgentConfig::fromSettings()` is the single validation point. Invalid
settings disable agent features and return a sanitized configuration error to
the admin; they must not take down the Panel. The current implementation uses a
server-side `password` field for the HMAC secret and never includes it in
`ctx.config`; `->secret()` handling for client key and certificate belongs to
the deferred mTLS work.

The current implementation uses an absolute readable CA bundle path for
`agent_ca_certificate`, matching the Panel container's filesystem. mTLS client
certificate/key settings and their private material handling remain deferred
mTLS work.

### 5.3 Contract amendments required before coding

These are not optional implementation details; the draft contract must be
updated first.

1. **Public-key pin instead of certificate DER pin.** The draft originally
   pinned the SHA-256 of the certificate DER. PHP cURL exposes
   `CURLOPT_PINNEDPUBLICKEY`, which pins the SPKI, not the certificate. The
   contract must use an SPKI SHA-256 pin encoded as exactly 64 lowercase
   hexadecimal characters (32 bytes). Empty disables pinning. The value has no
   `sha256//` prefix, `0x`, colons, whitespace, base64 or uppercase. Validate it
   with `^[0-9a-f]{64}$` and reject everything else during settings validation;
   do not normalize or repair a malformed pin.

   At the cURL boundary only, decode the 32 bytes and convert them to standard
   base64 (not base64url), then prefix it:
   `sha256//` . `base64_encode(hex2bin($pin))`.

   Test vector: the pin
   `9f86d081884c7d659a2feaa0c55ad015a3bf4f1b2b0b822cd15d6c15b0f00a08`
   becomes
   `sha256//n4bQgYhMfWWaL+qgxVrQFaO/TxsrC4Is0V1sFbDwCgg=`.

   A DER pin would require a custom TLS stack or a second unpinned connection,
   both worse. This changes only the optional pin setting; it does not change
   the HTTP paths or HMAC canonical string.
2. **Echo the request ID.** Add `X-NLP-Request-Id` to every response after a
   syntactically valid request ID, including success and error responses. The
   error envelope's `request_id` must match the header. A missing or malformed
   request ID has no echo and is rejected. The client must reject a missing,
   duplicated, or mismatched response header, not just compare the body field.
3. **Launchd additions.** Add `kind = "launchd"`, `health.launchd` and
   `control.launchd` capabilities, the §3.4 state mapping, and the §3.5 combined
   health semantics. Add `label` and `plist` to the allowlist but never to the
   API response.
4. **Recovery cadence.** The draft requires a 5-second sweeper. Pterodactyl
   extensions cannot register a 5-second daemon. Replace that with:
   - recovery on every operation status request and every new control request;
   - a delayed queued job at the 60-second absolute deadline;
   - a documented backstop: if the Panel queue is unavailable, the next status
     poll or control request performs the same recovery.
   Task 0.5 validated delayed dispatch on Pterodactyl `v2.0.0-beta.2` with
   Redis. A persistent worker is required; the job must use the Panel's
   configured default queue or the worker must explicitly consume its queue.
   The 15-second lease, 60-second deadline, same-key retry and terminal `unknown`
   rules stay unchanged.
5. **Headless scope.** The first profile is a per-user LaunchAgent. A system
   LaunchDaemon profile with a privileged helper is explicitly out of scope.

### 5.4 Backend classes

```text
src/Services/Agent/HostAgentConfig.php
src/Services/Agent/HostAgentSigner.php
src/Services/Agent/HostAgentClient.php
src/Services/Agent/AgentTransport.php
src/Services/Agent/CurlAgentTransport.php
src/Services/Agent/AgentMaterialStore.php
src/Services/Agent/AgentDiscoveryService.php
src/Services/Agent/AgentStateCache.php
src/Services/Agent/AgentHealthService.php
src/Services/Agent/AgentControlService.php
src/Services/Agent/AgentOperationPresenter.php
src/Services/Agent/AgentException.php
src/Jobs/RecoverAgentOperation.php
src/Http/Controllers/Agent/AgentActionController.php
src/Http/Controllers/Agent/AgentOperationController.php
src/Http/Controllers/Admin/AgentDiscoveryController.php
src/Http/Controllers/Admin/AgentAcknowledgementController.php
```

`HostAgentSigner` builds exactly the eight-field canonical string from contract
§3.2, including `X-NLP-Key-Id` and the empty `Idempotency-Key` line for GET and
health. It uses `hash_hmac('sha256', $canonical, $secret, true)` and unpadded
base64url. `hash_equals` is mandatory.

`CurlAgentTransport` uses cURL directly, not the Panel's general HTTP client:

- `CURLOPT_PROTOCOLS` / `CURLOPT_REDIR_PROTOCOLS` HTTPS only;
- `CURLOPT_FOLLOWLOCATION=false`;
- `CURLOPT_PROXY=''`, `CURLOPT_NOPROXY='*'`;
- `CURLOPT_SSL_VERIFYPEER=true`, `CURLOPT_SSL_VERIFYHOST=2`;
- TLS 1.2 minimum;
- `CURLOPT_CAINFO` for the configured CA;
- client cert/key options for mTLS;
- `CURLOPT_PINNEDPUBLICKEY` receives `sha256//` .
  `base64_encode(hex2bin($pin))` for the optional SPKI pin. This transport-only
  conversion is the sole encoding used at the cURL boundary.
- connect/total timeouts and a write callback that aborts above
  `agent_max_response_bytes`;
- no automatic retries; the control service owns same-key retry.

`HostAgentClient` methods:

```php
host(): AgentHost
services(): array
health(string $serviceId): AgentHealth
start(string $serviceId, string $idempotencyKey, string $requestId): AgentOperation
stop(string $serviceId, string $idempotencyKey, string $requestId): AgentOperation
operation(string $operationId, string $requestId): AgentOperation
```

Every call signs the exact method/path/body and returns a typed result. Any
transport ambiguity after dispatch is surfaced as `AgentException` with a
`possiblyDispatched` flag; it is never converted to a successful operation.

### 5.5 Routes

Client routes:

```text
GET  /api/client/extensions/nulaunchpad/services
POST /api/client/extensions/nulaunchpad/health/refresh
POST /api/client/extensions/nulaunchpad/services/{service}/action
GET  /api/client/extensions/nulaunchpad/operations/{publicId}
```

Admin routes:

```text
POST /api/admin/extensions/nulaunchpad/agent/discover
POST /api/admin/extensions/nulaunchpad/operations/{publicId}/acknowledge
```

Action body:

```json
{"action":"start"}
```

Reject extra fields, unknown actions, non-JSON bodies and bodies over 1 KiB.
The route is root-admin-only, same-origin/CSRF protected, and server-side gated
by `agent_enabled` and `agent_control_enabled`. A disabled switch returns
`403 control_disabled` without contacting the agent.

The status route authorizes by `public_id` plus `user_id` (or root admin), and
returns only:

```json
{
  "operation": {
    "id": "uuid",
    "service_id": 7,
    "action": "start",
    "state": "accepted",
    "message": null,
    "created_at": "2026-11-15T12:00:00Z",
    "finished_at": null
  }
}
```

Never return the agent operation ID, agent URL, key ID, request signature,
idempotency key, claim token or target.

### 5.6 Catalog and health behavior

`LaunchpadController@index`:

- Keep existing link and Pterodactyl filtering unchanged.
- Include `agent` rows that are visible.
- If agent is enabled and any agent rows exist, call `GET /v1/services` once and
  cache the result for 10 seconds. Map by `agent_service_id`.
- Add to each agent catalog item:
  - `actions` from the stored snapshot;
  - `state` from the agent, or `unknown` if unavailable;
  - `can_control` = root admin && control enabled && action advertised;
  - `health_enabled` = `health` action advertised.
- If the agent is unreachable, return the catalog with state `unknown`; do not
  fail the whole Launchpad. Sanitize the diagnostic.

`POST /health/refresh`:

- Keep the existing 50-link limit and rotation for Panel-host probes.
- Add a separate bounded agent pool (maximum 25 visible agent services,
  concurrency 5, 20-second deadline).
- `AgentHealthService` calls `POST /v1/services/{id}/health`; respects 429 and
  `Retry-After`; caches per service for `health_cache_seconds`; merges results
  into the same `health` map keyed by local catalog ID.
- Agent unreachable or malformed -> `unknown`, never `down`.
- Agent services omitted by the 25-service cap are explicit `unknown` results,
  not dropped and not `down`.
- Preserve each result's own `checked_at`; the response's top-level `checked_at`
  is the newest completed probe time.

### 5.7 Control and recovery flow

Follow contract §7.4 and §7.4.1, with these concrete boundaries:

1. Root admin, same-origin, gates, action validation.
2. Find visible `agent` catalog row; 404 otherwise.
3. Recover expired local rows for that catalog service before deduplication.
4. Deduplicate an active `requested` or `accepted` row and return it.
5. Create the local audit row and claim in one transaction. If it cannot commit,
   do not call the agent.
6. Set `dispatch_started_at` atomically before the call.
7. Call the agent with the persisted idempotency key and request ID.
8. Persist the agent operation ID and `accepted` state; `200 noop` becomes a
   terminal `noop`; never report `202` as success.
9. Poll the agent operation on the status route until terminal or the 60-second
   UI deadline. On a transport timeout, retry once with the same key.
10. If the agent may have acted but no dependable result exists, persist
    `unknown`; require an explicit root-admin acknowledgement before a new
    attempt.

Recovery:

- The status route performs lease recovery before polling.
- A new action performs recovery for that service before claiming.
- Dispatch `RecoverAgentOperation` with a 60-second delay on the Panel's
  configured queue when a row is created. Do not set a custom queue unless the
  worker's `--queue` list includes it.
  The job first polls the agent operation if an agent operation ID exists; a
  terminal success or failure wins. If no operation ID exists but dispatch may
  have happened, it re-sends the same request once with the same key. It never
  creates a new operation and never retries a terminal `unknown`.
- If recovery still has no dependable outcome at the deadline, mark `unknown`.
  Do not mark unknown merely because the local UI stopped polling.
- There is no 5-second daemon. The UI polls every 2 seconds, so a live operation
  is recovered promptly; the delayed job is the backstop when the browser
  closes. The Panel queue worker is a deployment prerequisite, not an optional
  optimization; keep the status/control recovery fallback if it is absent.

### 5.8 Frontend changes

Types:

- `ServiceKind` adds `agent`.
- `LaunchpadService` adds `actions?: AgentAction[]`, `state?: AgentServiceState`,
  `can_control?: boolean`.
- `HealthResult` unchanged.
- Admin service adds `agent_service_id`, `agent_actions`.
- Agent operation types: `requested|accepted|succeeded|failed|noop|unknown`.

Components:

- `AgentServiceCard.tsx`: service name, launchd state badge, health badge,
  action buttons, last-checked text, operation status.
- `AgentControls.tsx`: confirmation dialog, start/stop only, disabled while an
  operation is non-terminal or when `can_control` is false.
- `useAgentOperation.ts`: polls the local status route every 2 seconds while
  `requested` or `accepted`; stops at terminal or 60 seconds; exposes
  `unknown` distinctly.
- `AdminLinksScreen.tsx`: add “Host agent service” type; fetch discovery; choose
  an agent service; show advertised actions; do not ask for a URL or health URL.
- `DashboardLaunchpad.tsx`: agent entries route to the Launchpad screen instead
  of rendering a null quick link.
- `logic.ts`: include `agent` in `mergeVisibleServices`; map agent state labels
  and tones; do not use Pterodactyl `control.start` permissions for agent
  services.
- `LaunchpadScreen.tsx`: include agent health IDs in the health query, render
  `AgentServiceCard` for `kind=agent`, and keep the existing link/Pterodactyl
  cards unchanged.

UI copy must not say “Started” when the operation is only `accepted`. Use
“Starting…”, “Started” only after `succeeded`, and “Outcome unknown” for
`unknown`, with a root-admin acknowledgement action.

### 5.9 Browser isolation

- The browser never knows `agent_base_url`, key ID, secret, label or plist path.
- The browser calls only NuLaunchpad routes.
- No agent URL is placed in `ctx.config`.
- No error response passes through the agent's raw body, headers or target.
- Agent health messages are sanitized before caching and display.

---

## 6. Implementation tasks

### Task 0: Capture the real stack inventory (blocking)

**Files:**
- Modify: `docs/macos-host-agent-plan.md` §3.2 with sanitized observations
- Record exact paths, arguments and environment in the deployment runbook or a
  local `0600` inventory; do not commit secrets or personal home paths

**Steps:**
- [ ] Complete every field in §3.2 for `llm`, `image` and `voice`: executable,
      launch mode, exact argv, working directory, host/port, readiness URL and
      expected status, absolute model paths, environment variables, logs and
      stop behavior.
- [ ] Confirm the foreground process is the one launchd will own. Reject a
      command that forks and exits while another process keeps the listener.
- [ ] Choose the LLM runtime from the observed stack. Use `llama-server` for a
      launchd-controlled service, or make LM Studio health-only and remove its
      start/stop actions; do not wrap the app server without a tested SIGTERM
      cleanup path.
- [ ] Resolve the image backend or explicitly omit `image` from the first
      release. Do not create an image plist from a placeholder command.
- [ ] Select/install a GGML model for `whisper-server`, choose a free port, and
      record both absolute paths.
- [ ] Probe readiness during model load and after the model is ready; record
      the status codes actually observed. Do not infer readiness from an open
      TCP port or from `GET /v1/models` alone.
- [ ] Send `SIGTERM`, confirm exit within `ExitTimeOut`, confirm the port is
      released and no child process survives.
- [ ] Re-check existing listeners, launchd labels and file ownership immediately
      before writing a plist.

**Verification:** every service that will be installed has a reproducible
foreground command, a free host/port, an observed readiness response, an
absolute readable model path and a clean stop. Every unresolved row has no
plist. No secret appears in `ProgramArguments` or `EnvironmentVariables`.

### Task 0.5: Prove launchd control and delayed recovery (blocking)

Run this disposable spike after Task 0 and before any agent code. If either
half fails, stop and revise the design; do not start Task 2.

**launchd half**

1. As the logged-in service user (no `sudo`), create two throwaway plists in
   `~/Library/LaunchAgents` with unique labels (`com.nulaunchpad.spike.agent`
   and `com.nulaunchpad.spike.service`), `ProgramArguments` `/bin/sleep 300`,
   `RunAtLoad=false` and `KeepAlive=false`.
2. Run `plutil -lint` and `launchctl bootstrap gui/$(id -u) <plist>` for both.
3. `launchctl print` the idle service, `kickstart` it, then `print` again and
   capture `state`, `pid`, `runs` and the process parent.
4. `launchctl bootout` the service and then the agent. `launchctl print` must
   return not-found, and `ps -p <pid>` must fail for the stopped process.
5. Remove both plists and logs; confirm neither label remains in the domain.

**recovery half**

1. Use a real Pterodactyl 2.0 Panel with Redis and a queue worker. For the
   spike, a one-off worker is enough; production needs a persistent worker.
2. Install a disposable server-only extension with a `ShouldQueue` job class
   under its autoload path; enable it and verify `class_exists` from tinker.
3. Dispatch the job to a dedicated queue with `delay(now()->addSeconds(3))`.
   Wait past the delay, process the queue once, and confirm the job's `handle()`
   marker was written.
4. Check `queue:monitor` for pending/delayed/reserved jobs, remove the
   temporary extension, and confirm no job or extension remains.
5. Use three seconds only for a short spike. Production uses the 60-second
   deadline; verify the real worker consumes the queue the actual job uses.

**Recorded results (2026-11-15)**

| Check | Observed result |
| --- | --- |
| Target | macOS 27.2 (build 26B123), uid 501, no `sudo` |
| Bootstrap two sibling jobs | both exit `0` |
| Print idle service | exit `0`; `state = not running`, `path`, `program = /bin/sleep`, `runs = 0` |
| Kickstart service | exit `0` |
| Print running service | exit `0`; `state = running`, `pid = 35453`, `runs = 1`; `ps` parent PID `1` |
| Bootout service and agent | both exit `0` |
| Print after bootout | exit `113` (not found) for both labels |
| Process after bootout | `ps` exit `1`; no process |
| Cleanup | temporary labels absent; plists and logs removed |
| Panel | Pterodactyl `v2.0.0-beta.2`, Laravel `13.34.0`, PHP `8.4.27`, Redis queue |
| Extension autoload | `class_exists` returned `true` for `Spike\Jobs\RecoverAgentOperationSpike` |
| Delayed dispatch | job queued with a 3-second delay; worker executed it at `2026-11-15T05:11:01+00:00` and wrote the marker |
| Queue after execution | pending `0`, delayed `0`, reserved `0` |
| Cleanup | temporary extension removed; Panel containers remained healthy |

**Adjustments from the results**

- Add a captured `launchctl print` fixture for macOS 27.2; keep fixtures for
  macOS 14, 15 and 26.
- Keep the per-user `gui/$UID` domain and the `bootstrap`/`kickstart`/`bootout`
  sequence. The spike confirms `print` exposes the required `state`, `pid` and
  `runs` lines, and that `bootout` makes the label and process disappear.
- The delayed job mechanism works on `v2.0.0-beta.2` with Redis. Use the same
  `ShouldQueue` job shape for `RecoverAgentOperation`; it must not be a closure.
- A persistent Panel queue worker is now a deployment prerequisite. The local
  Panel had no persistent worker, so the spike used a one-off worker; that is
  not sufficient for the 60-second backstop.
- Use the Panel's configured default queue (`standard` in the observed stack) or
  add the custom queue to the worker's `--queue` list. A job dispatched to a new
  queue is not picked up by a stock worker.
- Keep the status/control-request recovery as the fallback. If the queue worker
  is absent, the delayed job cannot be the only path to terminal state.

### Task 1: Freeze the contract amendments and fixtures

**Files:**
- Modify: `docs/host-agent-contract.md`
- Create: `tests/fixtures/agent-hmac-vectors.json`
- Create: `tests/php/agent_hmac_vectors.php`
- Create: `tests/docs/agent-hmac-contract.test.mjs`
- Create: `host-agent/testdata/launchctl/*.txt`
- Create: `host-agent/testdata/launchctl/README.md`

**Steps:**
- [x] Apply the five amendments in §5.3: SPKI pin (64 lowercase hex), request
      ID echo, launchd profile, recovery cadence, headless scope.
- [x] Add the launchd state mapping and combined health semantics to the
      contract.
- [x] Capture running, idle, not running with exit 0, not running with non-zero
      exit, spawn scheduled, and not found on macOS 27.2.
- [x] Document a deliberate exception for `waiting` and `throttled`: targeted
      27.2 jobs produced `not running` or `spawn scheduled`, never either state.
      No synthetic fixture is permitted; see the fixture README.
- [x] Add HMAC vectors for GET, health, start and stop, including the existing
      N1/N2/N3 negative vectors, in a shared JSON fixture consumed by Node and
      PHP.
- [ ] Run `git diff --check` and review the contract for contradictions.

**Verification:** the contract and fixtures agree on the eight-field canonical
string, response request ID, launchd states, and recovery timing. `waiting` and
`throttled` remain defensive contract mappings only; there is no captured or
synthetic fixture for them on 27.2, and older-OS behavior stays unverified.

### Task 2: Scaffold the agent and installation layout

**Files:**
- Create: `host-agent/go.mod`
- Create: `host-agent/cmd/nulaunchpad-agent/main.go`
- Create: `host-agent/internal/config/config.go`
- Create: `host-agent/README.md`
- Create: `host-agent/packaging/com.nulaunchpad.agent.plist`
- Create: `host-agent/packaging/install-agent.sh`
- Create: `host-agent/packaging/build-agent.sh`
- Create: `host-agent/Makefile`

**Steps:**
- [x] Create the Go module and a `main` that loads config, validates it and
      exits non-zero on invalid config.
- [x] Implement TOML parsing and all §4.2 validation.
- [x] Add the agent LaunchAgent plist with `RunAtLoad=true`, `KeepAlive=true`,
      `ProcessType=Background`, `ExitTimeOut=10`, logs under
      `~/Library/Logs/NuLaunchpad/`, and no secrets.
- [x] Add an install script that creates the directories with `0700`, copies the
      binary, installs the plist, and bootstraps the agent as the current user.
- [x] Add a script for `go test ./...`, `go vet ./...`, and universal binary
      assembly; keep the agent archive outside `nulaunchpad.pteroext`.

**Verification:** `go test ./...` passes; invalid config exits before opening a
socket; `launchctl bootstrap gui/$(id -u) ...` loads the agent.

### Task 3: Implement authentication, state and the API skeleton

**Files:**
- Create: `host-agent/internal/auth/*.go`
- Create: `host-agent/internal/store/*.go`
- Create: `host-agent/internal/api/*.go`
- Create: `host-agent/internal/audit/*.go`

**Steps:**
- [ ] Implement HMAC verification with the exact canonical string and constant-time
      comparison.
- [ ] Implement durable nonce claims and ±300-second timestamp validation.
- [ ] Implement key loading and two-active-key rotation.
- [ ] Implement the SQLite schema, WAL settings and transactional claims.
- [ ] Implement `GET /v1/host`, `GET /v1/services`, and the request-ID response
      header.
- [ ] Implement strict header/path/body validation, duplicate-header rejection,
      body limits, method/path routing, rate limits and the JSON error envelope.
- [ ] Add audit append/flush and fail-closed control behavior.

**Verification:** all contract HMAC vectors pass; a replay, stale timestamp,
wrong key ID, wrong secret, trailing LF and duplicate header are rejected; a
restart does not accept a previously accepted nonce.

### Task 4: Implement the launchd provider

**Files:**
- Create: `host-agent/internal/launchd/runner.go`
- Create: `host-agent/internal/launchd/state.go`
- Create: `host-agent/internal/launchd/control.go`
- Create: `host-agent/internal/launchd/*_test.go`

**Steps:**
- [ ] Implement a runner that executes `/bin/launchctl` with an argument vector,
      no shell, bounded output and a context timeout.
- [ ] Implement `print`, `bootstrap`, `kickstart` and `bootout`.
- [ ] Parse the state fixture outputs and map them to the §3.4 table.
- [ ] Implement start/stop with the operation deadline, state polling and the
      no-op/transitional rules.
- [ ] Implement combined launchd + HTTP health, with sanitized messages.
- [ ] Reject the agent's own label/plist and validate plist path/owner/mode/Label.

**Verification:** fixture tests cover every state row; a dummy LaunchAgent starts,
serves health, stops and is unloaded; a job that ignores `SIGTERM` is stopped
after `ExitTimeOut` and reported as stopped, not unknown.

### Task 5: Prove the Mac installation end to end

**Files:**
- Create: `host-agent/testdata/plists/com.nulaunchpad.test.*.plist`
- Create: `host-agent/testdata/dummy/main.go`
- Create: `host-agent/testdata/smoke/main.go`
- Create: `host-agent/packaging/test-agent.sh`

**Delivered smoke slice:** `packaging/test-agent.sh` builds a dummy HTTP
service and a signed client, installs the agent under a temporary `HOME` with a
unique label, and checks `GET /v1/host`, `GET /v1/services`, and `health` for
both `http` and `launchd` entries. Start/stop and operation recovery have Go
unit/integration coverage but are not part of the disposable smoke script. Real
service plists and the private-network/mTLS path remain deployment work.

**Steps:**
- [ ] Build a small dummy HTTP server as a LaunchAgent.
- [ ] Install `llm`, `image` and `voice` test jobs with `RunAtLoad=false` and
      `KeepAlive=false`.
- [ ] Bootstrap the agent and call `GET /v1/host`, `GET /v1/services`,
      `POST health`, `POST start`, `GET /v1/operations/{id}`, `POST stop`.
- [ ] Stop and restart the agent mid-operation; verify `unknown` recovery.
- [ ] Verify no secrets, signatures, plist paths or commands appear in the audit
      log or API responses.
- [ ] Run the same flow over the chosen private VPN/Tailscale address with mTLS
      and source-IP allowlisting.

**Verification:** real `launchctl` state matches the API; every confirmed service
can be started and stopped independently; wrong source IP, wrong key and replay
are rejected before any action.

### Task 6: Add schema, settings and admin discovery

**Files:**
- Create: `database/migrations/2026_11_15_000001_add_agent_service_id_to_ext_nulaunchpad_services_table.php`
- Delivered: `database/migrations/2026_11_15_000002_create_ext_nulaunchpad_agent_actions_table.php`
- Modify: `src/Models/LaunchpadService.php`
- Delivered: `src/Models/AgentAction.php`
- Modify: `src/NuLaunchpadProvider.php`
- Create: `src/Services/Agent/HostAgentConfig.php`
- Create: `src/Services/Agent/AgentDiscoveryService.php`
- Create: `src/Http/Controllers/Admin/AgentDiscoveryController.php`
- Modify: `routes/admin.php`

**Steps:**
- [x] Add `agent_service_id` with a unique index and model casts.
- [x] Add the control audit table and model.
- [x] Register agent settings server-side with no frontend exposure,
      including the control switch and lease.
- [x] Implement `HostAgentConfig` validation, including the URL rules,
      unpadded base64url secret, readable CA bundle path and the exact SPKI pin
      format.
- [x] Validate `agent_public_key_pin` with `^[0-9a-f]{64}$`; empty disables
      pinning. Reject uppercase, 63/65 characters, `sha256//`, `0x`, base64,
      colons and whitespace.
- [x] Implement discovery: signed `GET /v1/host` and `/v1/services`, version and
      capability checks, sanitized response.
- [x] Add the root-admin discovery route and UI data.
- [x] Validate `kind=agent` and `agent_service_id` in the existing admin CRUD.
      Action snapshots remain fixed to `["health"]` until control.

**Verification:** duplicate agent IDs fail; the agent mapping is covered by
the PHP tests; the migration has not been run on MariaDB here. Discovery rejects
a 1.0 agent, missing `signing_revision: 2`, or no health capability. Secret
encryption and blank-on-reopen behavior belong to the deferred secret-storage
work; the current field is server-side and absent from frontend config.

### Task 7: Implement `HostAgentClient` and signing

**Files:**
- Create: `src/Services/Agent/HostAgentSigner.php`
- Create: `src/Services/Agent/HostAgentClient.php`
- Create: `src/Services/Agent/AgentTransport.php`
- Create: `src/Services/Agent/CurlAgentTransport.php`
- Create: `src/Services/Agent/AgentMaterialStore.php`
- Create: `tests/php/agent_signer_test.php`
- Create: `tests/php/agent_client_test.php`

**Steps:**
- [ ] Implement exact-body signing, UUIDv4 request IDs and idempotency keys.
- [ ] Implement unpadded base64url and constant-time comparison.
- [ ] Implement the cURL transport with TLS 1.2+, CA, mTLS, SPKI pin, no
      redirects, no proxy, timeout and response-size cap.
- [ ] Add deterministic pin tests using the §5.3 vector: accept the 64-character
      lowercase hex value; reject 63/65 characters, uppercase, `sha256//`, `0x`,
      base64/base64url, colons and whitespace; assert the cURL value is
      `sha256//n4bQgYhMfWWaL+qgxVrQFaO/TxsrC4Is0V1sFbDwCgg=`.
- [ ] Validate response content type, JSON shape, the echoed
      `X-NLP-Request-Id` header and bounded errors.
- [ ] Implement typed exceptions with `possiblyDispatched`.
- [ ] Add test doubles so controller tests need no network.

**Verification:** all vectors pass in PHP; a redirect, HTTP URL, wrong CA, wrong
or malformed pin, oversized body, missing request-ID echo and 1.0 response are
rejected; the cURL value matches the §5.3 vector; no secret appears in exception
messages.

### Task 8: Add catalog and health integration

**Files:**
- Modify: `src/Http/Controllers/LaunchpadController.php`
- Create: `src/Services/Agent/AgentStateCache.php`
- Create: `src/Services/Agent/AgentHealthService.php`
- Modify: `src/Services/HealthResultSet.php` only if a shared helper is needed
- Modify: `routes/client.php`
- Modify: `tests/php/controller_health_integration.php`
- Add: `tests/php/agent_health_test.php`

**Steps:**
- [x] Include visible agent rows in the catalog without changing link/Pterodactyl
      filtering.
- [x] Fetch and cache `GET /v1/services` for state; degrade to `unknown` on
      failure.
- [x] Add a bounded agent health pool and merge results into the existing health
      response.
- [x] Preserve the 50-link cap/rotation and add a separate 25-agent cap.
- [x] Return `can_control` only for root admins when control is enabled.
- [x] Ensure `Cache-Control: no-store` and sanitized diagnostics.

**Verification:** with the agent offline, the catalog still loads and all agent
health results are `unknown`; with it online, link and agent results coexist;
one slow agent does not block the whole refresh beyond the deadline.

### Task 9: Add control, audit and recovery

**Files:**
- Create: `src/Services/Agent/AgentControlService.php`
- Create: `src/Http/Controllers/Agent/AgentActionController.php`
- Create: `src/Http/Controllers/Agent/AgentOperationController.php`
- Modify: `routes/client.php`, `routes/admin.php`
- Add: `tests/php/agent_operation_test.php`

**Steps:**
- [x] Implement root-admin and same-origin checks, gates and strict body
      validation.
- [x] Implement local audit claim before dispatch, deduplication, dispatch lease
      and same-key retry.
- [x] Serialize the control-gate check and dispatch under a named cache lock,
      with a durable requested row and claim token.
- [x] Persist `accepted`, `noop`, `succeeded`, `failed` and `unknown` without
      collapsing `unknown`.
- [x] Implement status polling and lazy recovery. The local Panel has no
      persistent worker, so no delayed job is dispatched.
- [x] Implement root-admin acknowledgement for terminal `unknown`.
- [x] Never expose agent operation IDs, keys or signatures to the browser.

**Verification:** duplicate concurrent requests create one operation; a timeout
retries with the same key; a never-dispatched lease becomes `failed`; a
possibly-dispatched row becomes `unknown` at 60 seconds; a new action after
`unknown` requires acknowledgement; no secret appears in responses or logs.

### Task 10: Build the UI and finish the release

**Files:**
- Create: `src/client/components/AgentServiceCard.tsx`
- Modify: `src/client/types.ts`, `src/client/logic.ts`, `src/client/api.ts`
- Modify: `src/client/screens/LaunchpadScreen.tsx`
- Modify: `src/client/screens/AdminLinksScreen.tsx`
- Modify: `src/client/components/ServiceForm.tsx`
- Modify: `src/client/components/DashboardLaunchpad.tsx`
- Modify: `README.md`
- Add: `tests/agentServiceCard.test.tsx`, `tests/logic.test.ts`

**Steps:**
- [x] Add the agent card and controls with operation polling and explicit
      unknown state.
- [x] Include agent services in the Launchpad health query and render the agent
      card from `LaunchpadEntry`.
- [x] Add the admin discovery/selection flow and remove URL/health fields for
      agent entries.
- [x] Add agent entries to dashboard quick links without rendering null.
- [x] Update README with install, settings, the control boundary, and the headless/auto-login
      caveat.
- [x] Run `npm run check` at the repository root and the PHP tests.
- [x] Run `npm run package`; confirm the archive includes the control routes,
      models and services, excludes `host-agent/`, docs, tests, maps and secrets,
      and remains separate from the agent archive.

**Verification:** the Launchpad shows agent services alongside existing cards;
Start/Stop shows accepted, then succeeds or fails; an unknown outcome is not
shown as success; the browser payload contains no agent URL, key, label or
plist.

---

## 7. Test matrix

### Agent unit and integration

| Area | Cases |
| --- | --- |
| HMAC | GET/health/start/stop vectors; empty, absent and non-empty idempotency; key ID in canonical string; trailing LF; N1/N2/N3 |
| Replay | nonce reuse; restart persistence; concurrent duplicate requests |
| Paths | encoded slash, `..`, trailing slash, query string, wrong method, duplicate headers, oversized body |
| launchd parser | running, not running 0, not running non-zero, spawn scheduled, not found, unknown output; waiting/throttled are contract-only mappings with no synthetic 27.2 fixture |
| Control | start no-op, stop no-op, transitional conflict, error recovery, timeout, `SIGTERM`-ignoring job |
| Spike | launchd bootstrap/kickstart/print/bootout sibling jobs; not-found after bootout; delayed extension job executes on Redis; queue empty after cleanup |
| Preflight | executable/argv/port/model/env recorded; foreground no-fork; free port; health during load and ready; SIGTERM releases the port; no secret in argv/env |
| Health | running + expected -> `up`; running + other reachable -> `degraded`; running + 5xx/refused/reset/empty reply/send failure -> `down`; running + timeout/DNS/TLS -> `unknown`; starting/stopping -> `degraded`; stopped/error/throttled -> `down`; state unreadable -> `unknown` |
| Security | wrong key, wrong secret, missing mTLS, wrong source IP, rate limit, audit failure, oversized response |
| Recovery | agent restart with `running` operation, `queued` resume, service lock release |

### NuLaunchpad

| Area | Cases |
| --- | --- |
| Signer | exact canonical string; request ID echo; no secret in errors |
| Settings | missing secret, invalid URL, short lease, bad PEM, bad pin, feature flags |
| Discovery | 1.0 agent rejected; missing capability rejected; sanitized list |
| Catalog | agent offline -> `unknown`; state mapping; root-only `can_control` |
| Health | merge with 50-link cap; 25-agent cap; 429/Retry-After; unknown vs down |
| Control | dedupe, claim, dispatch, noop, timeout, same-key retry, 60-second unknown, acknowledgement |
| UI | start/stop disabled correctly; accepted not success; unknown message; admin discovery; dashboard null guard |

### End-to-end on a Mac

1. Install the agent and one dummy LaunchAgent per confirmed service.
2. Configure TLS, HMAC, source IP and optional mTLS.
3. From the Panel, discover, map and health-check every confirmed service.
4. Start each service; verify `launchctl print`, PID and readiness endpoint.
5. Stop each service; verify the job is unloaded and no process remains.
6. Kill the agent during a start; restart it; verify the operation is `unknown`
   and cannot be retried without acknowledgement.
7. Verify a second Panel user cannot call the action route or read another
   user's operation.
8. Verify the browser network panel never contains the agent URL, key ID, label
   or plist path.

---

## 8. Install and operations runbook

### 8.1 Mac setup

```bash
# As the service user, not root.
mkdir -p "$HOME/Library/LaunchAgents"
mkdir -p "$HOME/Library/Application Support/NuLaunchpad/agent/keys"
mkdir -p "$HOME/Library/Logs/NuLaunchpad"
chmod 700 "$HOME/Library/Application Support/NuLaunchpad" \
          "$HOME/Library/Application Support/NuLaunchpad/agent" \
          "$HOME/Library/Application Support/NuLaunchpad/agent/keys" \
          "$HOME/Library/Logs/NuLaunchpad"
```

1. Complete the §3.2 inventory before writing a plist. On the current Mac the
   observed stack is `llama.cpp` for a launchd-controlled LLM, `whisper.cpp`
   for voice, and no image backend. LM Studio is app-managed and must be
   health-only or replaced by `llama-server` if start/stop is required.
2. Create one plist per **confirmed** service with `RunAtLoad=false`,
   `KeepAlive=false` and the observed readiness endpoint. Do not create an
   image plist while its preflight row is blocked.
3. Test each plist manually:
   ```bash
   LLM_PORT=9931   # replace with the port recorded in the inventory
   launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/com.nulaunchpad.llm.plist"
   launchctl kickstart "gui/$(id -u)/com.nulaunchpad.llm"
   curl -fsS "http://127.0.0.1:${LLM_PORT}/health" >/dev/null
   launchctl bootout "gui/$(id -u)/com.nulaunchpad.llm"
   ```
4. Generate a 32-byte HMAC secret:
   ```bash
   openssl rand -base64 32 | tr '+/' '-_' | tr -d '=' > \
     "$HOME/Library/Application Support/NuLaunchpad/agent/keys/nlp-prod-1"
   chmod 600 "$HOME/Library/Application Support/NuLaunchpad/agent/keys/nlp-prod-1"
   ```
5. Issue the agent TLS certificate. Prefer `tailscale cert` for a Tailscale
   hostname, or a private CA/mkcert certificate with the correct SAN. Restrict
   the key to `0600`.
6. If using mTLS, generate a client certificate with `clientAuth` extended key
   usage and install the client CA on the agent.
7. Install the agent config at
   `~/Library/Application Support/NuLaunchpad/agent/config.toml`, mode `0600`.
8. Install and start the agent:
   ```bash
   launchctl bootstrap "gui/$(id -u)" "$HOME/Library/LaunchAgents/com.nulaunchpad.agent.plist"
   launchctl print "gui/$(id -u)/com.nulaunchpad.agent"
   ```
9. Confirm the agent is reachable from the Panel host:
   ```bash
   curl --cacert panel-ca.pem https://mac.tailnet.example:9443/v1/host
   # 401 is expected without a signature; a TLS failure is not.
   ```

### 8.2 Panel setup

1. Set `agent_base_url`, `agent_key_id`, `agent_key_secret`, CA/pin and optional
   mTLS material in **Admin → Extensions → NuLaunchpad**.
2. Enable `agent_enabled`; leave `agent_control_enabled=false`.
3. Run **Discover agent**; confirm hostname, API `1.1`, signing revision `2` and
   `health.launchd`/`control.launchd`.
4. Map `llm`, `image` and `voice` to catalog entries; verify health in the
   Launchpad.
5. Enable `agent_control_enabled`; verify start/stop on a non-critical service.
6. Confirm a persistent Panel queue worker is running and consumes the queue used
   by `RecoverAgentOperation`; verify a delayed job executes. A one-off worker
   is not sufficient for the 60-second backstop.
7. Rotate the HMAC key using the contract's drain procedure; never rotate while
   an operation is non-terminal.

### 8.3 Headless Mac

- Enable automatic login for the service user.
- Disable sleep (`pmset -a sleep 0`) and enable restart after power loss if
  appropriate.
- Understand that FileVault can block boot-before-login; automatic login requires
  the data volume to be unlocked.
- If boot-before-login is required, stop and design the system LaunchDaemon
  profile separately; do not add `sudo` to this agent.

### 8.4 Uninstall

```bash
launchctl bootout "gui/$(id -u)/com.nulaunchpad.agent"
launchctl bootout "gui/$(id -u)/com.nulaunchpad.llm"
launchctl bootout "gui/$(id -u)/com.nulaunchpad.image"
launchctl bootout "gui/$(id -u)/com.nulaunchpad.voice"
```

Remove the plists, agent binary, config, key files and audit logs. Revoke the
agent key in the Panel settings.

---

## 9. Risks and open questions

1. **`launchctl print` is not a stable machine API.** The parser must fail closed
   to `unknown`, and fixtures must cover macOS 14, 15, 26 and 27.2. The 27.2
   set captures running, idle, exit 0, exit 7, spawn scheduled and not found;
   `waiting` and `throttled` are a documented exception with no synthetic
   fixture, and older-OS behavior remains unverified. If Apple changes the
   output, the agent stops controlling rather than guessing.
2. **Headless login.** Per-user agents need a logged-in user. Auto-login and
   FileVault conflict; this is a deliberate security trade-off for the first
   release.
3. **Metal/GPU access.** The per-user LaunchAgent is the least surprising context
   for MLX/Metal/CoreML. A system LaunchDaemon may work with `UserName`, but it
   is not this plan's supported path.
4. **Model startup is slower than the operation deadline.** The operation
   observes `running`; it does not wait for model readiness. Health follows the
   normal HTTP mapping: refused/reset/5xx -> `down`, timeout/DNS/TLS ->
   `unknown`, and a reachable unexpected status -> `degraded`. The UI must show
   the operation as starting separately; `degraded` is not startup limbo.
5. **PHP pin semantics.** The draft's certificate-DER pin becomes an SPKI pin
   encoded as exactly 64 lowercase hex characters. The transport alone converts
   it to cURL's `sha256//<standard-base64>` form; base64 input is rejected.
6. **No 5-second recovery daemon.** Pterodactyl extensions cannot register one.
   Recovery is lazy plus a delayed job. Task 0.5 proved the delayed mechanism on
   Redis, but the Panel queue worker is a required deployment component; without
   it, only status/control requests provide the fallback.
7. **Agent compromise.** The agent runs as the service user and can load any
   plist that user can read. The config file and LaunchAgents directory are the
   trust boundary. Do not run the agent as root or expose it publicly.
8. **No orchestration.** Starting LLM does not start voice or image. The UI shows
   independent services; a future stack action would need a new contract
   capability and dependency model.
9. **No public API.** This plan does not publish the inference endpoints. Public
   access still needs a reverse proxy/tunnel, TLS, application authentication,
   rate limits and secret management, as described in the evaluation.

## 10. Definition of done

- [ ] Task 0.5 spike passes on the target macOS and Panel queue, with results
      recorded in this plan.
- [ ] Contract amendments applied and reviewed.
- [ ] Agent HMAC, replay, launchd state and control tests pass.
- [ ] Every service confirmed in §3.2 starts and stops through the agent; an
      unresolved `image` row has no plist and is not reported as healthy.
- [ ] NuLaunchpad discovery, catalog, health, start and stop work against the
      Mac over the private network.
- [ ] A persistent Panel queue worker consumes the recovery queue and executes
      the delayed job.
- [ ] Unknown outcomes are persisted, displayed and acknowledged; they are never
      reported as success or failure.
- [ ] No agent URL, key, signature, label, plist or command reaches the browser.
- [ ] `npm run check`, PHP lint, policy, controller and agent tests pass.
- [ ] `npm run package` still produces a runtime archive without `host-agent/`,
      tests, docs or secrets.
