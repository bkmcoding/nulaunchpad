# NuLaunchpad

NuLaunchpad is a Pterodactyl 2.0 extension that adds a small home-lab launchpad to the account area and a root-admin catalog editor.

It is the **canonical standalone repository**. The Panel extension, macOS host
agent, public gateway templates, documentation, tests and CI live together
here. The repository root is the extension root: the PHP provider, database
migrations, and the SDK-native frontend are installed and packaged from this
directory.

## Repository layout

```text
src/                 PHP provider, models, controllers, services
routes/              Panel client and admin routes
database/            Extension migrations
tests/               Frontend, docs, and framework-free PHP tests
host-agent/          Go macOS host agent and packaging
  cmd/               Agent entry point
  internal/          Auth, API, health, launchd, operations, replay
  packaging/         Installer, LaunchAgent plist, archive builder
deploy/gateway/      Cloudflare tunnel, Caddy, LiteLLM, ComfyUI templates
docs/                Contracts and deployment/verification plans
types/               Local Panel SDK ambient contract for typechecking
dist/                Built native frontend (ignored)
.github/workflows/   Node, PHP, host-agent, and gateway CI
```

It is deliberately narrow in what it can change:

- **Read-only** for catalog links, health checks, Pterodactyl state, and resource usage.
- **Explicit writes only** for `start` and `stop` power signals on existing Pterodactyl servers, or `start`/`stop` of allowlisted per-user macOS LaunchAgents through the optional host agent.
- No server creation/deletion, deployment, console commands, file changes, backups, orchestration, or host metrics. The host agent cannot create plists, run arbitrary commands, deploy service code, or change public routing.
- The native dashboard card is a shortcut and compact quick-link strip, not a second full dashboard.

## Screens

| Screen | Path | Access |
| --- | --- | --- |
| Native dashboard section | `dashboard.after` slot | Signed-in users |
| Launchpad | `/account/launchpad` | Signed-in users |
| Launchpad links | `/panel/launchpad-links` | Root administrators |

The account screen groups curated external links, Pterodactyl servers, and host-agent services, shows HTTP health, and displays Pterodactyl CPU/memory/disk/uptime. Pterodactyl Start/Stop controls appear when the signed-in user has `control.start` or `control.stop`. LaunchAgent Start/Stop controls appear only for root administrators when host-agent control is enabled, the agent advertises the action, the service is in a state that permits it, and no control operation is unresolved.

The normal Panel dashboard gets a compact **Launchpad** card in its `dashboard.after` slot. It shows up to four visible shortcuts and links straight to the full Launchpad; root administrators also get a direct Manage link. The card keeps the shortcut visible when no services are configured.

Power controls use a confirmation dialog and the signed-in user's Panel session through the SDK `http` client. There is no service-account key. The Panel enforces permissions again and records the action in its activity log.

## Catalog model

Catalog rows live in `ext_nulaunchpad_services`:

- `link`: label, URL, optional icon/group/sort order, optional health URL and expected HTTP status.
- `pterodactyl`: label/icon and a server UUID. The URL and health are derived from the Panel server.
- `agent`: label/icon and an `agent_service_id` discovered from the private host agent. The agent mapping is unique, requires `agent_enabled`, and has no URL or power fields. Advertised `health`, `start`, and `stop` actions come from the agent allowlist; the browser never receives the agent URL, label, plist path, or key.

Regular users see all visible external links, but only Pterodactyl entries for servers they can access as owner, subuser, or root administrator. Unavailable/server-deleted entries are filtered out by the backend.

## Health checks

Health probes are backend-only. The browser never supplies an arbitrary URL.

- HTTP and HTTPS only; credentials in health URLs are rejected.
- 3-second default timeout (configurable 500–10000 ms), no redirects.
- Configured expected status, otherwise 2xx is `up`, 3xx/4xx (and 1xx) is `degraded`, and 5xx is `down`.
- Results are cached for 30 seconds by default with a 10-request pool concurrency cap.
- At most 50 visible link services are probed per refresh. Successive refreshes rotate the batch through all health-enabled links using a server-side cursor, so services beyond the first 50 are checked on later refreshes; links omitted from the current batch are returned as explicit `unknown` results, not dropped from the response.
- A server-side batch lock admits one probe pool at a time. Concurrent requests return the last completed probe results, or per-target cached results when no snapshot exists, instead of starting a duplicate pool. The probing request still observes the same refresh deadline.
- Loopback, link-local/metadata, unspecified, multicast, and reserved addresses are always blocked.
- Private/ULA targets require **both** the global `allow_private_targets` setting and the per-entry `allow_private` opt-in.
- Health probes require PHP's cURL extension and use a cURL-only transport. The resolved address is pinned with `CURLOPT_RESOLVE`, Guzzle's stream transport is disabled, and fallback probes use Guzzle's `CurlHandler`. If cURL, `CURLOPT_RESOLVE`, or `curl_exec` is unavailable, affected services are reported as `unknown` and no probe is sent.
- DNS failures, timeouts, TLS verification failures, and blocked targets are `unknown`, not `down`; connection refused, resets, and 5xx responses are `down`.
- If the HTTP pool fails or returns a partial batch, missing targets are retried individually only within a bounded fallback window: at most one probe timeout, capped at 3 seconds, and never past the refresh deadline. Targets that cannot be retried are returned individually as `unknown`, not collapsed into one result or marked `down`.
- Health refresh work is bounded by the configured frontend refresh interval minus one second, with a 20-second hard deadline; pooled request timeouts are reduced when needed to reserve the fallback window.
- The Panel runtime image includes PHP cURL. Custom deployments must provide it; the extension refuses to install without the cURL extension.
- If the Panel host cannot route to a LAN target, the result is reported as `unknown` with a diagnostic message; that is the point where a host agent would be needed.

The complete status matrix and the required unknown/down UI distinction are in [docs/health-status-contract.md](docs/health-status-contract.md).

## Settings

Extension settings are registered by the provider and appear in the Panel's extension settings UI:

| Setting | Default | Purpose |
| --- | --- | --- |
| `health_timeout_ms` | `3000` | Health probe timeout |
| `health_cache_seconds` | `30` | Health result cache |
| `refresh_seconds` | `30` | Frontend refresh interval |
| `allow_private_targets` | `false` | Global private-target gate |
| `agent_enabled` | `false` | Enable signed agent discovery, health, and operation polling |
| `agent_control_enabled` | `false` | Allow root-admin LaunchAgent start/stop |
| `agent_base_url` | empty | Private HTTPS origin, no path or credentials |
| `agent_key_id` | empty | Active HMAC key ID |
| `agent_key_secret` | empty | Base64url HMAC secret; server-side only and never sent to the frontend |
| `agent_ca_certificate` | empty | Optional readable CA bundle path; empty uses system trust |
| `agent_public_key_pin` | empty | Optional 64-character lowercase hex SPKI pin |
| `agent_timeout_ms` | `5000` | Signed agent request timeout, 1000–10000 ms |
| `agent_control_lease_ms` | `15000` | Dispatch lease, 10000–30000 ms and at least timeout + 2000 ms |
| `agent_max_response_bytes` | `65536` | Agent response cap, 1 KiB–1 MiB |

Each link entry also has its own private-target opt-in and expected-status field. Agent entries never receive the agent URL, key ID, secret, label, plist path, or target command; the browser only sees the catalog label and the health result.

## Backend routes

Client:

- `GET /api/client/extensions/nulaunchpad/services`
- `POST /api/client/extensions/nulaunchpad/health/refresh`
- `POST /api/client/extensions/nulaunchpad/services/{service}/action` (root admin only; `{"action":"start"}` or `{"action":"stop"}`)
- `GET /api/client/extensions/nulaunchpad/operations/{publicId}` (root admin only)

Admin (root only):

- `GET /api/admin/extensions/nulaunchpad/services`
- `POST /api/admin/extensions/nulaunchpad/services`
- `PUT /api/admin/extensions/nulaunchpad/services/{service}`
- `DELETE /api/admin/extensions/nulaunchpad/services/{service}`
- `POST /api/admin/extensions/nulaunchpad/agent/discover` (read-only agent discovery)
- `POST /api/admin/extensions/nulaunchpad/operations/{publicId}/acknowledge` (acknowledge a terminal unknown)

Client routes use the Panel's client API middleware. Admin routes use its admin API middleware. Power signals go to the native `POST /api/client/servers/{uuid}/power` endpoint, not through an extension-specific bypass.

## Build and test

The frontend is an SDK-native extension with a Tailwind prefix `nlp`. It is its
own npm project with its own lockfile. Build and test with Node.js 24 or newer.

```bash
npm ci
npm run typecheck
npm test
npm run test:docs
npm run test:gateway
npm run build
```

`npm run check` runs the typecheck, frontend tests, documentation tests,
gateway tests and build. `npm run check:all` additionally runs the PHP and Go
checks when those toolchains are installed. CI runs them separately in
[`.github/workflows/php.yml`](.github/workflows/php.yml) and
[`.github/workflows/host-agent.yml`](.github/workflows/host-agent.yml); the PHP
job also runs `php -l` on the PHP sources. With PHP 8.3+ and the cURL extension
available, run the PHP checks locally with:

```bash
npm run test:php
```

That command runs the shared HMAC vectors, the PHP signer and client checks, the agent health mapping test, the framework-free policy tests, and the controller health integration test. They can also be run individually:

```bash
php tests/php/agent_hmac_vectors.php
php tests/php/agent_signer_test.php
php tests/php/agent_client_test.php
php tests/php/agent_operation_test.php
php tests/php/agent_health_test.php
php tests/php/policy.php
php tests/php/controller_health_integration.php
```

The HMAC verifier uses `tests/fixtures/agent-hmac-vectors.json`; the client and health tests use in-memory transport/cache doubles, and the controller test uses in-memory query and cache doubles. None needs a Panel runtime or a live agent. The Go agent has its own tests in `host-agent/` and is not part of the extension archive.

The SDK is not installed from npm. TypeScript resolves it through the repository-local
ambient declaration file, `types/pterodactyl-sdk.d.ts`, and the
Vite build externalizes `@pterodactyl/sdk`, React, React DOM, the JSX runtime and
React Query. The built `dist/client.js` and lazy screen chunks therefore load the
Panel's own instances from its import map; they are not bundled. The local
`src/client/panel-theme.css` mirrors the SDK's `theme-tokens.css` so the prefixed
Tailwind utilities can resolve Panel tokens without the SDK package on disk.

This repository uses Tailwind 4 through `@tailwindcss/vite` and disables
inherited PostCSS processing in its Vite config. The CSS remains scoped by the
`nlp` prefix.

## Packaging

Build first, then package only runtime files:

```bash
npm run package
# writes nulaunchpad.pteroext in this directory
```

The archive contains `extension.json`, `composer.json`, `routes/`, `database/`,
the PHP source under `src/Models`, `src/Http`, `src/Services` and the provider,
the built `dist/` directory, `README.md`, and `package.json`. Frontend source,
`node_modules`, tests, source maps, and local env files stay out. To install from
the repository root release directory, copy the archive to
`release/nulaunchpad.pteroext` (that directory is gitignored).

The macOS host agent is packaged separately and is never included in
`nulaunchpad.pteroext`. From the repository root, `npm run package:agent`
builds `host-agent/dist/nulaunchpad-agent-darwin-universal.tar.gz` on macOS
(requires `lipo`). `npm run test:agent` runs the disposable LaunchAgent install
smoke test.

## Releases

Tag-driven releases are built and published by
[`.github/workflows/release.yml`](.github/workflows/release.yml). The tag must
match both `package.json` and `extension.json` versions:

```bash
git tag v1.0.0
git push origin v1.0.0
```

The workflow runs the frontend and documentation checks, builds and verifies
`nulaunchpad.pteroext` on Linux, builds and tests the universal macOS host agent
on macOS, and publishes both files as assets on a GitHub Release:

- `nulaunchpad.pteroext`
- `nulaunchpad-agent-darwin-universal.tar.gz`

Re-running the workflow for an existing release uploads the artifacts again
with replacement enabled.

After enabling the extension, the Panel runs the migration automatically. The account screen is available to signed-in users and the catalog editor is available to root administrators.

## Host agent control

The optional host agent covers services the Panel host cannot reach and can start/stop **existing, allowlisted per-user LaunchAgents**. It lives in [`host-agent/`](host-agent/) and exposes signed `GET /v1/host`, `GET /v1/services`, `POST /v1/services/{id}/health`, `POST /v1/services/{id}/start`, `POST /v1/services/{id}/stop`, and `GET /v1/operations/{id}`. Start/stop require a UUIDv4 `Idempotency-Key`, are limited to configured `launchd` services, and return queued operations that are persisted in `operation_file` and audited before dispatch.

Before control, the agent re-reads `launchctl print`, validates that the plist is a regular non-symlink file directly under `~/Library/LaunchAgents`, owned by the agent user, not group/world writable, and contains the configured `Label`. It never writes a plist, runs a shell, uses `sudo`, or accepts a target from a request. A running operation that is interrupted by restart becomes terminal `unknown`; it is never re-dispatched. Operations and idempotency claims are retained for at least 7 days.

The Panel side signs every request with HMAC-SHA256 contract 1.1 / wire revision 2, verifies the request-ID echo, and stores its own durable audit/operation rows in `ext_nulaunchpad_agent_actions`. Root-admin actions are gated by both agent switches, deduplicated per service, bounded by a dispatch lease and a 60-second absolute deadline, and poll the agent operation to a terminal state. Expired or ambiguous rows are recovered lazily on status or a new control request; an unresolved outcome must be acknowledged before another action.

Deployment and public exposure remain separate: the agent controls launchd lifecycle only, and neither the agent nor this extension deploys service code or changes public routes. The architecture and full contract are in [docs/host-agent-contract.md](docs/host-agent-contract.md) and [docs/macos-host-agent-plan.md](docs/macos-host-agent-plan.md).

## Public AI gateway templates

The public gateway templates are separate from the extension archive and the host agent. [`deploy/gateway/`](deploy/gateway/) contains the Cloudflare Tunnel ingress, Access application/policy JSON, loopback Caddy config, LiteLLM config, and non-secret environment templates. Caddy presents the standard audio paths, rewrites whisper.cpp transcription to `/inference`, enforces per-client Basic keys, and applies per-IP/per-client rate and rolling request quotas plus route body caps; LiteLLM provides LLM and TTS model routing on loopback. The production Caddyfile, custom rate-limit build, client-key generation/rotation helper, TLS assumptions, and health checks are in [`deploy/gateway/caddy/`](deploy/gateway/caddy/). ComfyUI runs on a separate hostname with a dedicated macOS user, read-only model/app trees, a Unix-socket listener, its own loopback Caddy proxy, upload/queue limits, and a daily output-retention job; see [docs/comfyui-isolation.md](docs/comfyui-isolation.md).

Do not enable public routing through the host agent. The agent controls local LaunchAgents only. The full provisioning, acceptance-test, key-rotation, and rollback sequence is in [docs/gateway-deployment.md](docs/gateway-deployment.md), and the concrete public-route failure matrix is in [docs/gateway-verification-plan.md](docs/gateway-verification-plan.md).

## Limitations

- No manual Panel integration has been run in this workspace: there is no local Pterodactyl database, Panel runtime, or PHP/Composer installation. The PHP checks here are syntax checks plus framework-free policy and controller integration tests.
- `p:extension:doctor` was not run for the same reason; use it in the target Panel checkout before installing.
- Health latency is measured around the pooled request and can include time waiting for a pool slot.
- The health refresh lock requires a cache store with atomic lock support, and the rotation cursor and stale snapshot require that cache to persist between requests.
- `control.restart`, `control.kill`, console commands, file operations, backups, deployment, public routing, and system LaunchDaemons are intentionally out of scope.
- The host-agent has unit/integration coverage and a disposable macOS install smoke test (`npm run test:agent`), but no live Panel-to-agent TLS test and no mTLS/source-IP enforcement. The smoke test uses dummy services, not a real LLM deployment. The agent must be reachable only over loopback or a private VPN.
- The Panel control path is framework-tested only through syntax checks and framework-free client tests in this workspace; no live Panel queue worker, live HMAC control request, or real LaunchAgent has been exercised here. Recovery is lazy and does not require a queue worker, but the UI polls the status route while a browser is open.
