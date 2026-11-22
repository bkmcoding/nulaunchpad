# NuLaunchpad host agent

This is the macOS host agent. It exposes signed service discovery, health checks,
and start/stop for existing allowlisted per-user LaunchAgents.

## Scope

- Go HTTP server, HTTPS only.
- HMAC-SHA256 verification with the contract 1.1 / wire revision 2 canonical
  string.
- Persistent nonce file so a restart does not re-accept a replayed request.
- Allowlisted `http` services and `launchd` services with explicit `health`,
  `models`, `load`, `unload`, `start`, and/or `stop` actions. HTTP services
  cannot be started or stopped; `load` and `unload` are HTTP-only.
- A models-only `http` service may omit `[services.health]`; the `health`
  action still requires a valid health block.
- An opt-in read-only `models` action for `http` services. It only calls the
  configured `/api/v0/models` path, returns allowlisted fields (`id`, `type`,
  `state`, `quantization`, `max_context_length`, and the loaded instance's
  `context_length`), and advertises `inventory.http` in `/v1/host`. The
  response also includes `load_timeout_ms`, the service's effective
  `models.load_timeout_ms`, so the Panel can show the agent's actual load and
  unload budget. It sends no credential, so the target must accept
  unauthenticated reads.
- The same inventory adds `size_bytes` from the LM Studio CLI index
  (`~/.lmstudio/bin/lms ls --json`), which is the only local source of model
  sizes. A missing CLI or index leaves sizes null without failing the read.
- Opt-in `load` and `unload` actions for the same `http` service. They post a
  bounded identifier in a signed JSON body to LM Studio's fixed
  `/api/v1/models/load` and `/api/v1/models/unload` paths and advertise
  `models.control`. A load may also carry `context_length` (1 to 10000000),
  `flash_attention`, `eval_batch_size` (at least 1), `num_experts` (at least 1),
  and `offload_kv_cache_to_gpu`, which are forwarded to LM Studio unchanged.
- `POST /v1/services/{id}/models/swap` for a safe model swap on a host that
  can hold only one model at a time. The signed body carries the target
  `model`, the current `instance_id`, and the same optional load settings. The
  agent unloads the current instance first, then loads the target, in one
  background operation with one operation ID. A failed unload stops the swap
  before the load. A service configured with both `load` and `unload`
  advertises `models.swap`; the operation gets twice the configured load budget
  plus a small buffer for the two LM Studio calls.
- `POST /v1/services/{id}/models/estimate` runs the local
  `lms load --estimate-only` command for one bounded model identifier and an
  optional `context_length`, and returns LM Studio's GPU/total memory estimate,
  echoed context length, confidence, and message. It never loads the model and
  is requested only on demand. LM Studio 0.4.0 or newer is required; a 404 becomes a clear
  version message instead of a silent failure. The model id never enters a URL,
  so the action cannot become a general proxy. The agent queues the operation,
  answers `202` immediately, runs the LM Studio call in the background, and
  reports the result through `GET /v1/operations/{id}`.
- `GET /v1/host/metrics`, a cached reading of the Mac's CPU, memory, and GPU
  load. It is always advertised as `metrics.host` and needs no configuration.
  CPU comes from `top`; memory pressure from
  `kern.memorystatus_vm_pressure_level`, available memory from `vm_stat`, and
  swap from `sysctl`; GPU utilization comes from `ioreg`, which needs no root.
  Unreadable values stay null rather than 0.
- `GET /v1/host`, `GET /v1/services`, `POST /v1/services/{id}/health`,
  `GET /v1/services/{id}/models`, `POST /v1/services/{id}/models/load`,
  `POST /v1/services/{id}/models/unload`, `POST /v1/services/{id}/models/swap`,
  `POST /v1/services/{id}/start`,
  `POST /v1/services/{id}/stop`, and `GET /v1/operations/{id}`.
- A durable file-backed operation/idempotency store, per-service lock, strict
  pre-dispatch audit, launchd bootstrap/kickstart/bootout, a 30-second operation
  deadline, and restart recovery (`running` becomes terminal `unknown`, never
  re-dispatched). Model load/unload/swap operations share the store and the
  per-service lock, so a second control request for the same service is
  rejected while one is running.
- No queue worker, configuration-write endpoint, plist creation, shell, or
  arbitrary command action.

The HTTP service is the simplest LLM slice: point it at LM Studio or a
`llama-server` readiness endpoint. A `launchd` entry can combine the per-user
job state with the same HTTP probe.

## Build

```bash
cd host-agent
go test ./...
go vet ./...
go build -o nulaunchpad-agent ./cmd/nulaunchpad-agent
```

## Configuration

Copy `config.example.toml` to a local `0600` file and replace every
`REPLACE_ME` path. Create the TLS certificate/key, the nonce file directory,
the operation file directory, the audit directory, and each key file as the
service user. A key file contains
unpadded base64url secret material without a trailing newline and must contain
at least 32 decoded bytes.

Service IDs are unique. When a launchd entry already uses `lmstudio`, give the
inventory entry a distinct ID such as `lmstudio-inventory`.

The agent binds to one explicit private or loopback address. Do not bind
`0.0.0.0` or expose it to the public internet. It does not enable CORS and the
browser never talks to it.

## Run

```bash
./nulaunchpad-agent -config "$HOME/Library/Application Support/NuLaunchpad/agent/config.toml"
```

The configured certificate and key are passed to Go's TLS server; TLS 1.2 is
the minimum. This implementation does not yet add mTLS or source-IP allowlisting.

## Install as a per-user LaunchAgent

Run as the service user, never as root:

```bash
./packaging/install-agent.sh \
  --binary ./nulaunchpad-agent \
  --config ./agent-config.toml
```

Pass the source config, not the installed copy. The installer refuses the
installed config as its source so a failed validation cannot leave the running
agent stopped.

The installer creates `~/Library/Application Support/NuLaunchpad/agent`,
`~/Library/Logs/NuLaunchpad`, and `~/Library/LaunchAgents` with owner-only
permissions, copies the binary and config, renders the plist template with the
current `HOME`, and bootstraps `gui/$(id -u)/com.nulaunchpad.agent`. It does not
generate certificates, keys, or secrets, and it refuses configs that still
contain `REPLACE_ME`.

The install is transactional. Before stopping the running agent, the new
binary must validate the source config, key files, TLS pair, and launchd
targets with `-validate-config`. The installer renders and lints the plist,
backs up the current binary, config, and plist, and only then stops the agent.
After bootstrapping it runs `-verify-host`, which makes a signed `GET /v1/host`
and checks the protocol fields. If bootstrap or verification fails, the
installer restores the backup and restarts the previous agent automatically.

The signed check uses `https://<listen>` from the installed config and trusts
the system roots plus the configured TLS certificate. Pass `--verify-url` when
the advertised origin is a DNS name rather than the listen address, and `--ca`
for a private CA bundle. Use `--no-start` to replace files without touching a
running agent or running the signed check.

Build a separate universal macOS archive with `npm run package:agent` from the
repository root (or `./packaging/build-agent.sh` from this directory). The
archive is `dist/nulaunchpad-agent-darwin-universal.tar.gz` and is independent
of `nulaunchpad.pteroext`.

## Install smoke test

From the repository root, run:

```bash
npm run test:agent
```

The test requires macOS, Go, OpenSSL, curl, Perl, `launchctl`, `plutil`, and
`lsof`. It builds a dummy HTTP service and a signed client, generates a
disposable certificate,
installs the agent with `packaging/install-agent.sh` under a temporary `HOME`,
and uses unique `com.nulaunchpad.agent.smoke.<pid>` labels. It verifies an
unsigned request is rejected, then checks `GET /v1/host`, `GET /v1/services`,
and signed health for both `http` and `launchd` services. It also checks that an
invalid replacement config is rejected before the running agent is stopped, and
that a replacement which never answers the signed host check is rolled back and
the previous agent is restarted. Control dispatch has Go unit/integration
coverage but is not part of the disposable smoke script. The temporary plists,
logs, and labels are removed on exit; the real agent label is not touched.
