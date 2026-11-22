# NuLaunchpad

NuLaunchpad is a Pterodactyl 2.0 extension that adds a small home-lab launchpad to the account area and a root-admin services workspace.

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
deploy/macos/        Host keep-awake thermal guard and LaunchAgent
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

| Screen | Path | Access | Purpose |
| --- | --- | --- | --- |
| Native dashboard section | `dashboard.after` slot | Signed-in users | Compact shortcuts |
| Launchpad | `/account/launchpad` | Signed-in users | Grouped service overview |
| Launchpad service | `/account/launchpad/$service` | Signed-in users | One viewer-facing service |
| Launchpad services | `/panel/launchpad-links` | Root administrators | Services list and management entry point |
| Launchpad service workspace | `/panel/launchpad-links/$service` | Root administrators | Overview, Gateway, Models, Access, Connect, and a hidden-entry Preview tab |
| Add/edit Launchpad service | `/panel/launchpad-service/$service` | Root administrators | Full-page form; `$service` is `new` or an ID |

Only the Launchpad and Launchpad services screens have sidebar navigation entries. Service pages and the add/edit form are routable but hidden from the sidebar.

The account screen groups curated external links, Pterodactyl servers, and host-agent services, shows HTTP health, and displays Pterodactyl CPU/memory/disk/uptime. Pterodactyl Start/Stop controls appear when the signed-in user has `control.start` or `control.stop`. LaunchAgent controls appear only for root administrators when host-agent control is enabled and the agent advertises the action. Start and Stop remain visible with a disabled reason when the current state or an unresolved operation prevents an action.

The normal Panel dashboard gets a compact **Launchpad** card in its `dashboard.after` slot. It shows up to four visible shortcuts and links straight to the full Launchpad; root administrators also get a direct Manage link. The card keeps the shortcut visible when no services are configured.

Power controls use a confirmation dialog and the signed-in user's Panel session through the SDK `http` client. There is no service-account key. The Panel enforces permissions again and records the action in its activity log.

## Catalog model

Catalog rows live in `ext_nulaunchpad_services`:

- `link`: label, URL, optional public application API base URL, per-entry API authentication mode, and an optional encrypted API key, plus optional icon/group/sort order, optional health URL and expected HTTP status.
- `pterodactyl`: label/icon and a server UUID. The URL and health are derived from the Panel server.
- `agent`: label/icon and an `agent_service_id` discovered from the private host agent. The agent mapping is unique, requires `agent_enabled`, and has no power fields. Advertised `health`, `start`, and `stop` actions come from the agent allowlist; the browser never receives the agent URL, label, plist path, or key. An optional public application API base URL can be attached to expose copyable endpoints: LiteLLM/OpenAI-compatible paths for other agent services, or ComfyUI base/upload/prompt/WebSocket paths for a `comfyui` entry; it is not the private agent URL and must not contain credentials or a query string. Each entry also has an API authentication mode. Setting it to **Cloudflare Access + Caddy Basic** adds the `CF-Access-Client-Id` and `CF-Access-Client-Secret` headers plus Caddy Basic authentication to the copy examples. The current `llm.bkmcoding.com` gateway uses that mode explicitly; no hostname is special-cased. Entries left on the default endpoint-specific mode show generic guidance without assuming an auth scheme. Cloudflare Access and Caddy Basic credentials remain placeholders and are not stored.

The optional API key is stored as ciphertext using the Panel's `APP_KEY`; the database never stores the plaintext. The admin API exposes only `api_key_set` and the fixed mask `••••••••`, never the raw key after saving. Leaving the key field blank while editing keeps the stored key; **Remove stored API key** deletes it. The key is used only by the server-side read-only LiteLLM gateway request (`GET /v1/models`) for an agent entry mapped to `litellm`; it is never sent to the browser, logged, or used for provisioning or power actions. Access-key management uses a separate, scoped LiteLLM management credential from the extension settings; it is never reused as a client key or exposed through this API.

Regular users see all visible external links, but only Pterodactyl entries for servers they can access as owner, subuser, or root administrator. Unavailable/server-deleted entries are filtered out by the backend.

Every card opens a dedicated service page instead of an overloaded dialog. The account page shows sanitized metadata, the latest health result, Pterodactyl resource state, host-agent state and operation information, and the copyable connection block when an application API base URL exists. It never requests admin-only gateway, model, or access-key data. A missing, hidden, deleted, or inaccessible service renders a clear not-found page with a back link.

Root administrators manage entries from **Launchpad services**, a full-width list with Add, Open, Edit, and Delete actions. Real link and agent health results show their relative last-checked age and whether the result came from NuLaunchpad or the host agent's last report. Delete remains a confirmation dialog; when active keys would block removal, the dialog lists the blocking LiteLLM or access-key counts and links to the service's Access tab. The service workspace uses deep-linkable tabs (`?tab=overview`, `gateway`, `models`, `access`, `connect`, or `preview`); unavailable tabs fall back to Overview, and only the active tab's queries run. The **Overview** tab shows metadata, health, the masked API key when stored, server resources or host-agent controls, and the same confirmed Start/Stop controls as the Launchpad. **Gateway** shows LiteLLM readiness, aliases, the alias-to-upstream map, and the root-only Admin UI link. **Models** shows the LM Studio inventory and routing coverage. **Access** manages LiteLLM or ComfyUI access keys. **Connect** shows the copyable endpoint examples. Hidden entries also get a root-admin-only **Preview** tab that renders the viewer-facing service page with a clear admin-preview banner; previewing does not change visibility or add the entry to the account Launchpad. The public Launchpad never receives admin data or either access-key section.

The add/edit form is a separate full page with Basics, Target, Presentation, Health, and API handoff sections and a sticky action bar. Saving returns to the saved service's workspace; validation and one-time secret reveal behavior are unchanged. If a type or host-agent mapping change would be blocked by active keys, the sticky action bar shows the blocking counts and a link to revoke them before saving.

## LiteLLM details

The LiteLLM gateway section is available only in the root-admin service workspace for an `agent` entry whose `agent_service_id` is `litellm`. Its gateway summary is read-only: it does not create services, send chat requests, or change process start/stop behavior. The separate **Access keys** section can create and revoke LiteLLM virtual keys as described below.

- The server calls the configured `litellm_base_url` at `/v1/models` with the decrypted stored key as a Bearer token. That authenticated call provides both the model aliases and gateway readiness.
- LiteLLM's unauthenticated `/health/readiness` and `/ui` routes are not called server-side. The Admin UI link is returned as a browser-only URL to root administrators; the stored key is never included in it.
- A 2xx model list with usable IDs is `up`; 401/403, 404/405, 429, redirects, and other 4xx responses are `degraded`; 5xx responses are `down`; transport, DNS, timeout, TLS, and malformed-response failures are `unknown`. A missing or unreadable stored key is `unknown` and no outbound request is made.
- When a base URL and stored key are present, opening the Gateway tab performs one authenticated read-only request. The **Refresh** action in the section header repeats that same request without leaving the page, so readiness and model aliases can be rechecked on demand. A failed recheck keeps the previous result visible alongside the failure and its original check time. Responses are private and `no-store`; no model data or key is cached server-side.
- The base URL must be an HTTP(S) origin with no path, credentials, query, or fragment. The resolved address is pinned for the request; unspecified, link-local, multicast, and broadcast addresses are rejected. Private/LAN targets are allowed because the default local LiteLLM listener is private, but the setting is administrator-controlled.
- The default base `http://host.docker.internal:4000` is reachable from the local nuframe Panel container. A remote Panel must use an origin it can actually reach. The default Admin UI link `http://127.0.0.1:4000/ui` is opened by the administrator's browser, not by the Panel.
- The LM Studio model inventory is read server-side. When `agent_lmstudio_service_id` is set the Panel calls the signed host agent, whose `models` action reads only the configured `/api/v0/models` path; otherwise the Panel calls `lmstudio_base_url` directly. The agent sends no credential, so LM Studio's server must stay unauthenticated. Only model identifiers, type, state, quantization, size estimates, context limits, and the agent's effective load timeout reach the browser. The Models tab also cross-checks the inventory against LiteLLM's alias-to-upstream map, separating downloaded-and-routed models from downloaded models with no route and routes whose upstream model is not downloaded. Downloaded embedding models without a route are listed in the inventory but excluded from the gap count, since they are often used directly by local apps. Routes to other providers, such as TTS or cloud models, appear as informational entries rather than missing local files. Each unrouted downloaded model has a **Route** action: it opens a confirmation dialog with an alias prefilled from the model ID, creates the alias when it is new, or repairs an existing single-deployment alias so it points at the downloaded model. This uses LiteLLM's database-backed model-management API, so it needs `STORE_MODEL_IN_DB=True` and a management key allowed `/model/new`, `/model/update`, and `/model/info`; a route in `config.yaml` is reported as read-only instead of being overwritten. Each loaded inventory row also has a **Smoke test** button: it sends one fixed, tiny prompt through the first matching LiteLLM alias when the model is routed, or directly to LM Studio when it is not, and shows the reply, latency, HTTP status, route used, and any routing or backend error inline. The test has a 20-second budget and never runs automatically or on inventory load. Direct tests need `lmstudio_base_url` reachable from the Panel; an agent-only LM Studio can still be tested through a LiteLLM alias. Each inventory row also has a **Load** or **Unload** button. A **Load settings** dialog, opened from the sliders button on an unloaded row, holds the optional overrides: `context_length` (capped at the model's reported maximum), flash attention (LM Studio default, on, or off), `eval_batch_size`, `num_experts`, and KV cache placement (LM Studio default, GPU, or RAM). Blank fields and **LM Studio default** choices are omitted from the request, so LM Studio applies its own defaults; each explicit value is forwarded through the agent or to a direct LM Studio origin. An **Estimate** action on an agent-managed row requests LM Studio's own `lms load --estimate-only` result for the drafted context (or its default when blank); the normal inventory never runs the CLI. The same estimate runs automatically when **Load** is clicked: if it fits, the load is queued; if it exceeds usable memory, the row shows a **Memory check** panel and requires **Load anyway**. When exactly one model is loaded, every other row also offers **Swap**: it estimates the target for the drafted context, then queues one agent operation that unloads the current instance before loading the target. The estimate is compared with current usable memory plus the loaded model's file size, capped at total memory minus the reserve, and an unavailable or oversized estimate requires **Swap anyway**. The operation is polled once and refreshes the inventory in the same way as Load or Unload. The result shows total and GPU memory, LM Studio's confidence, and whether that total fits in usable memory. Load and unload call LM Studio 0.4's `POST /api/v1/models/load` and `/unload` endpoints, through the signed agent when `agent_lmstudio_service_id` is set, and refuse with a clear message on an older LM Studio build. Swap uses one host-agent operation that performs the unload and load together; direct mode has no safe atomic swap. Through the agent, a control request is queued and answered immediately with an operation; the Models tab polls `GET /v1/operations/{id}` every two seconds, keeps the row in a **Loading…** or **Unloading…** state, and refreshes the inventory when the operation finishes. The agent reads each downloaded model's size from the LM Studio CLI index for the fast row badge. When an LM Studio estimate is unavailable, a load is still refused with `insufficient_memory` when the model is larger than the host's usable memory after `agent_model_memory_reserve_mb`, and the Models tab offers an explicit **Load anyway** override. The file-size badge ignores the KV cache, which grows with the context length; the LM Studio estimate run by Load includes the drafted context. One control action runs at a time per service: a second load, unload, or swap gets `409 control_in_progress`, and the Models tab shows a **Control in progress** notice instead of starting a duplicate operation. Without an agent, a direct load still runs synchronously, bounded by `agent_model_load_timeout_ms`; a direct unload has a fixed 15-second bound. The Overview tab of an agent service also polls a **Host metrics** section: CPU usage and load average, macOS memory pressure (`kern.memorystatus_vm_pressure_level`) with available memory (`vm_stat`) and swap, and GPU utilization from `ioreg`. Memory pressure is shown instead of raw used percent, because macOS counts reclaimable cache as used. It needs no root privileges, and values the agent could not read stay blank instead of showing zero.

### Model load timeouts

Through the host agent, a load is asynchronous: the agent queues the operation,
answers immediately, and runs LM Studio's call in the background. The Panel
polls the operation every two seconds, so no browser or proxy request waits for
the model and the Panel's web-server timeouts do not need raising.

The host agent's own `models.load_timeout_ms` (180000 ms by default, 600000 ms
maximum) bounds its background load and unload. The Models tab shows the
effective value the agent reports. The Panel's `agent_model_load_timeout_ms`
applies only to direct loads, described below. A timed-out load or unload
reports its own message, so an unload is not described as still loading. A finished operation refreshes the model list; if the agent restarts mid-load, the operation becomes `unknown` and the Models tab shows the real state after a refresh. A swap gets twice the configured load budget plus a small buffer for the unload and load together; if the unload fails, the target is never loaded.

Direct mode (`agent_lmstudio_service_id` empty) still holds one load request
open for up to `agent_model_load_timeout_ms`, so it needs the Panel web server
to allow a request of that length:

```nginx
# Panel site config, in the location block that runs index.php
fastcgi_read_timeout 300s;
fastcgi_send_timeout 300s;
```

```ini
; /etc/php/*/fpm/pool.d/www.conf
request_terminate_timeout = 300s
```

Keep that wait below the tightest hop: nginx `fastcgi_read_timeout`, PHP-FPM
`request_terminate_timeout`, and any reverse proxy in front of the Panel
(Cloudflare's proxy read timeout is 100 s). If a direct request is cut, refresh
the Models tab: LM Studio may have finished the load.

### Local smoke test

The live smoke test runs inside the local Panel container, uses the Panel's configured LiteLLM base and the extension's server-side gateway service, and verifies readiness plus at least one model alias. NuLaunchpad must be installed and enabled in that Panel.

```bash
read -rsp 'LITELLM_API_KEY: ' LITELLM_API_KEY; echo
export LITELLM_API_KEY
npm run test:litellm:smoke
```

The key is passed to the container through its environment, not through command arguments. The test does not write it to the database or include it in output. If `LITELLM_API_KEY` is unset or empty, it prints `SKIP: LITELLM_API_KEY is not set.` and exits successfully. Set `PANEL_CONTAINER` to use a container other than `nuframe-panel-panel-1`.

## LiteLLM access keys

The **Access keys** section appears only on the root-admin service page's Access tab for the mapped LiteLLM agent entry. It lists keys recorded by NuLaunchpad, creates keys with a model allowlist and optional expiry and budget, reveals the plaintext secret exactly once, and revokes keys after confirmation. Existing keys are never revealed. Rotation is create-new then revoke-old; editing a key is not supported.

- Add a dedicated LiteLLM management key in the extension setting `litellm_management_key`. A **Management**-type key owned by a `proxy_admin` user is the supported setup: it receives LiteLLM's management route set, which is sufficient for `/key/list`, `/key/generate`, `/key/delete`, the `/model/info` map shown on the Gateway tab, and the `/model/new` and `/model/update` routes used by the Models tab's **Route** action. LiteLLM's Admin UI has no per-key `allowed_routes` field; where per-key narrowing is available through the API, it can be used, but it is optional. Do not use the LiteLLM master key. The value is encrypted at rest and is never returned to the browser.
- To create the key, open the LiteLLM Admin UI, create or select a `proxy_admin` user, then use **Virtual Keys → Create New Key** and choose the **Management** key type. Save the key as `litellm_management_key` in **NuLaunchpad Settings** (Admin → Extensions → NuLaunchpad → Settings). The Access keys section shows these steps in-app when the credential is missing, rejected, or insufficient.
- When the management credential is missing, rejected, or lacks key-management permission, Access keys shows a setup state with those exact steps instead of a generic failure. A valid Management key is accepted even though it has more management routes than NuLaunchpad calls.

### Management key: broader fallback or scoped API recipe

LiteLLM's Admin UI does not expose per-key `allowed_routes`. Both of these are supported:

1. **Management key (easiest):** create a key owned by a `proxy_admin` user and choose the **Management** key type. This receives LiteLLM's full management route set, including `/key/list`, `/key/generate`, `/key/delete`, `/model/info`, `/model/new`, and `/model/update`. NuLaunchpad accepts this broader key as the documented fallback.
2. **Scoped key via API:** create a temporary Management key, then use it to mint a key with explicit routes. Do not send `key_type: management` in this request because LiteLLM replaces `allowed_routes` with its full management preset.

```bash
curl -sS "$LITELLM_URL/key/generate" \
  -H "Authorization: Bearer $LITELLM_TEMP_MANAGEMENT_KEY" \
  -H 'Content-Type: application/json' \
  -d '{
    "key_alias": "nulaunchpad-management",
    "user_id": "<proxy_admin_user_id>",
    "allowed_routes": ["/key/list", "/key/generate", "/key/delete", "/model/info", "/model/new", "/model/update"]
  }'
```

The response contains the new key once. Save it as `litellm_management_key`, then revoke the temporary Management key. The `user_id` must belong to a `proxy_admin` user; an admin-created key with no owner inherits no management permissions.
- Keys are created with aliases prefixed `nulaunchpad-<service-id>-<label>-<random>` and use LiteLLM's `llm_api` key type, so they are limited to LLM API routes. Only rows with that service prefix and matching local index row can be listed or revoked through NuLaunchpad. The diagnostic key used by the gateway summary is separate and is not revocable from this UI.
- The admin-only local index `ext_nulaunchpad_litellm_keys` records the alias, label, model scope, duration, expiry, budget, creator, and revocation time. It never stores plaintext keys or key hashes used for authentication. LiteLLM remains the authority for the actual key; the index provides ownership and audit history if the remote list is unavailable.
- The management credential is preflighted when the Access tab opens. Missing credentials, rejected permissions, and LiteLLM deployments without database-backed key management produce an explicit setup or unavailable state instead of a generic failure.
- Key responses are private and `no-store`. Plaintext is returned only in the successful create response and is not included in list responses, activity text, logs, or error messages.
- The create request validates that every selected model is currently advertised by the configured gateway; this requires the diagnostic key stored for the service. Missing or unreadable diagnostic credentials therefore block model-scoped key creation even if the management key is valid.
- Removing a service, or changing its `kind` or `agent_service_id`, is refused with a 409 `active_litellm_keys` while it has active managed keys. Delete confirmations and mapping changes show the blocking key count before submission, and the editor's error state still shows **Revoke keys first** if the server rejects the change. Open the service page's Access tab, revoke the managed keys, then retry. Label-only and other non-mapping edits remain allowed. Once every key is revoked, mapping changes and deletion are allowed; revoked-key history is removed with the service.
- A forced service restore is refused for the same reason while any managed access key is active: replacing rows would delete their local tracking and leave remote keys unmanageable. Revoke the keys before restoring.

The outbound management requests, including model-route writes, use the same SSRF policy as the read-only gateway probe: HTTP(S) origin only, no credentials in the URL, DNS result pinned with `CURLOPT_RESOLVE`, redirects rejected, short timeouts, and a 2 MiB response cap. The larger cap accommodates LiteLLM's full `/model/info` deployment entries while still bounding the response.

## ComfyUI access keys

The generic **Access keys** section is available on the root-admin Access tab for an `agent` entry mapped to `comfyui`. It provisions a Cloudflare Access service token and a dedicated non-identity policy on the configured ComfyUI Access application, lists the local ownership record, reveals the client ID and client secret exactly once, revokes the service token after confirmation, and removes its policy as best-effort cleanup. The LiteLLM flow above is unchanged.

- Key creation requires the service's API authentication mode to be **Cloudflare Access + Caddy Basic**. If the mode differs, the section explains the requirement and disables **Create key**, while existing keys remain listed and revocable. The server rejects create requests with `access_auth_mode_required` (422).
- Open **Admin → Extensions → NuLaunchpad → Settings** and save `cloudflare_api_token`, `cloudflare_account_id`, and `cloudflare_access_app_id`. The API token needs **Access: Apps and Policies: Edit** and **Access: Service Tokens: Edit** for the account that owns the ComfyUI application. The token is encrypted at rest and is never returned to the browser. The `PATCH /api/admin/extensions/nulaunchpad/settings` API remains available for automation.
- The application ID is the Cloudflare Access application for the ComfyUI hostname, not the zone or tunnel ID. The existing `comfy.example.com` application is the expected target.
- Each key creates one service token named `nulaunchpad-<service-id>-<label>-<random>` and one app policy with decision `non_identity` and an `include` rule for that token. Deleting the token revokes access; the dedicated policy is removed afterward as best-effort cleanup, so a policy-cleanup failure does not fail the revocation.
- The client receives `CF-Access-Client-Id` and `CF-Access-Client-Secret`. The existing ComfyUI Caddy Basic credential is a separate deployment-wide secret on the Mac; NuLaunchpad does not store, rotate, or reveal it. The key therefore replaces the per-client edge credential, not the origin gate.
- The admin-only local index `ext_nulaunchpad_access_keys` records the service, provider, Cloudflare account ID, Access application ID, external token ID, policy ID, non-secret client ID, label, expiry, creator, and revocation time. It never stores the client secret or the Cloudflare API token.
- Revocation always uses the account and application recorded when the key was created, so changing `cloudflare_account_id` or `cloudflare_access_app_id` does not redirect a revoke to a different application. The service token is deleted first, then its policy is removed as best-effort cleanup. If Cloudflare does not find the token in the recorded account, the key stays active and the request fails with `access_key_not_found` (409) instead of claiming it was revoked.
- Responses are private and `no-store`. The client secret appears only in the successful create response and is never included in list responses, activity text, logs, or error messages.
- Expiry options map to Cloudflare durations: 1 day → `24h`, 7 days → `168h`, 30 days → `720h`, 90 days → `2160h`, 1 year → `8760h`; **Never expires** sends `forever`.
- A key whose expiry has passed is shown as **Expired**, not **Active**, and remains revocable. Expiry does not remove the Cloudflare token, policy, or local ownership row, so expired keys still count as active for the `active_access_keys` mapping, deletion, and forced-restore guards until they are revoked. This is deliberate: the remote objects still exist and the local row is what lets NuLaunchpad revoke them.
- Removing a service, or changing its `kind` or `agent_service_id`, is refused with a 409 `active_access_keys` while it has unrevoked generic access keys, including expired keys. Delete confirmations and mapping changes show the blocking count (and note that expired keys still block) before submission; revoke them on the service page's Access tab first. A forced restore is refused with the same code while any generic key is unrevoked.
- The Cloudflare API requests use HTTPS only to `api.cloudflare.com`, pin the resolved IPv4 address with `CURLOPT_RESOLVE`, reject redirects, use a 4-second timeout, and cap the response at 64 KiB.
- The account service page and the admin Connect tab include a **ComfyUI API access** block for any viewer. It shows the configured base URL, `/upload/image`, `/prompt`, and the `/ws` WebSocket URL (with the `/comfy/ws` alias and `/upload/mask` noted), plus placeholder `CF-Access-Client-Id`, `CF-Access-Client-Secret`, and Caddy Basic headers when the service uses the **Cloudflare Access + Caddy Basic** auth mode. The block uses the same auth-mode switch as the LiteLLM endpoint block, never infers auth from the hostname, and renders no stored secret. If no application API base URL is configured, the admin Overview tab shows the existing setup hint instead.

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

Extension settings are registered by the provider and can be changed in **Admin → Extensions → NuLaunchpad → Settings**. The `PATCH /api/admin/extensions/nulaunchpad/settings` API remains available for automation using a `settings` object:

| Setting | Default | Purpose |
| --- | --- | --- |
| `health_timeout_ms` | `3000` | Health probe timeout |
| `health_cache_seconds` | `30` | Health result cache |
| `refresh_seconds` | `30` | Frontend refresh interval |
| `allow_private_targets` | `false` | Global private-target gate |
| `litellm_base_url` | `http://host.docker.internal:4000` | Server-side LiteLLM origin for the read-only gateway |
| `litellm_admin_url` | `http://127.0.0.1:4000/ui` | Root-admin-only LiteLLM Admin UI link; opened by the browser |
| `litellm_management_key` | empty | LiteLLM Management key or scoped proxy-admin key for `/key/list`, `/key/generate`, `/key/delete`, `/model/info`, `/model/new`, and `/model/update`; encrypted at rest and never sent to the frontend |
| `lmstudio_base_url` | `http://host.docker.internal:1234` | Direct server-side LM Studio origin for the read-only inventory, used only when `agent_lmstudio_service_id` is empty |
| `agent_lmstudio_service_id` | empty | Host agent service ID for the signed inventory and model load/unload. When set, the Panel reads and controls through the agent and LM Studio can stay on `127.0.0.1` |
| `agent_model_load_timeout_ms` | `180000` | How long a direct LM Studio load request waits when no host agent is configured. Agent-routed loads use the agent's `models.load_timeout_ms` instead, and the Models tab shows that effective value. A large local model can take minutes |
| `agent_model_memory_reserve_mb` | `2048` | Memory kept free for macOS and other applications when checking whether an LM Studio model fits. The Models tab uses this reserve for the file-size badge and the LM Studio estimate load gate, and offers an explicit **Load anyway** override |
| `cloudflare_api_token` | empty | Cloudflare API token for ComfyUI access-key provisioning; encrypted at rest and never sent to the frontend |
| `cloudflare_account_id` | empty | Cloudflare account that owns the ComfyUI Access application |
| `cloudflare_access_app_id` | empty | Cloudflare Access application ID for the ComfyUI hostname |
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
- `GET /api/admin/extensions/nulaunchpad/services/{service}/litellm` (read-only models/readiness for the mapped LiteLLM agent)
- `GET /api/admin/extensions/nulaunchpad/services/{service}/model-map` (read-only alias-to-upstream map, root-admin only, loaded separately by the Gateway and Models tabs)
- `POST /api/admin/extensions/nulaunchpad/services/{service}/model-map` (root-admin only; `{"alias":"qwen-local","model":"qwen/qwen3.8-27b"}` creates or repairs one LiteLLM alias; it uses the management key, needs database-backed LiteLLM model management, and never returns credentials)
- `GET /api/admin/extensions/nulaunchpad/services/{service}/lmstudio-models` (read-only LM Studio downloaded-model inventory with load state, root-admin only)
- `POST /api/admin/extensions/nulaunchpad/services/{service}/lmstudio-models/load`, `/unload`, and `/swap` (root-admin only; queues the model or instance id through the agent; `load` accepts `override: true` to bypass the memory fit estimate, plus `context_length`, `flash_attention`, `eval_batch_size`, `num_experts`, and `offload_kv_cache_to_gpu`; `swap` accepts the target `model`, the current `instance_id`, and the same load options and queues one unload-then-load operation; `estimate` accepts `model` and an optional `context_length` and returns LM Studio's own memory estimate), `POST .../lmstudio-models/smoke` (root-admin only; sends one fixed tiny prompt through an optional `alias` or directly to LM Studio and returns the reply, latency, HTTP status, route, and probe error), and `GET .../lmstudio-models/operations/{operation}` (root-admin only; polls the agent operation)
- `GET /api/admin/extensions/nulaunchpad/agent/metrics` (root-admin only; cached CPU, memory, and GPU reading from the host agent)
- `GET /api/admin/extensions/nulaunchpad/services/{service}/keys` (NuLaunchpad-managed keys for the mapped LiteLLM agent)
- `POST /api/admin/extensions/nulaunchpad/services/{service}/keys` (create a model-scoped key; returns the plaintext once)
- `DELETE /api/admin/extensions/nulaunchpad/services/{service}/keys/{alias}` (revoke a managed key)
- `GET /api/admin/extensions/nulaunchpad/services/{service}/access-keys` (NuLaunchpad-managed generic access keys and provider readiness)
- `POST /api/admin/extensions/nulaunchpad/services/{service}/access-keys` (create a Cloudflare Access service token; returns the client secret once)
- `DELETE /api/admin/extensions/nulaunchpad/services/{service}/access-keys/{accessKey}` (revoke a managed access key)
- `POST /api/admin/extensions/nulaunchpad/services`
- `POST /api/admin/extensions/nulaunchpad/services/{service}/health` (targeted read-only health for any configured service, including hidden entries)
- `PUT /api/admin/extensions/nulaunchpad/services/{service}`
- `DELETE /api/admin/extensions/nulaunchpad/services/{service}`
- `GET /api/admin/extensions/nulaunchpad/agent/runtime` (sanitized catalog runtime state and latest operation)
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

That command runs the shared HMAC vectors, the PHP signer and client checks, the agent health mapping test, the framework-free policy tests, the controller health integration test, the API key vault and admin agent runtime tests, the agent control-cache test, the LiteLLM gateway, key-management, mapping-guard, and key-controller tests, the backup access-key round-trip test, and the generic Cloudflare access-key controller tests. They can also be run individually:

```bash
php tests/php/agent_hmac_vectors.php
php tests/php/agent_signer_test.php
php tests/php/agent_client_test.php
php tests/php/agent_operation_test.php
php tests/php/agent_health_test.php
php tests/php/policy.php
php tests/php/controller_health_integration.php
php tests/php/api_key_vault_test.php
php tests/php/admin_agent_runtime_test.php
php tests/php/agent_control_cache_test.php
php tests/php/litellm_test.php
php tests/php/litellm_service_mapping_guard_test.php
php tests/php/data_backup_mapping_guard_test.php
php tests/php/data_backup_access_keys_test.php
php tests/php/litellm_key_controller_test.php
php tests/php/access_key_controller_test.php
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
# builds, writes nulaunchpad.pteroext, and audits its contents
npm run test:package
# audits an already-built archive without rebuilding
npm run test:package-audit
# runs the package-content regression cases
```

The archive contains `extension.json`, `composer.json`, `routes/`, `database/`,
the PHP source under `src/Models`, `src/Http`, `src/Services` and the provider,
the built `dist/` directory, `README.md`, and `package.json`. Frontend source,
`node_modules`, tests, source maps, and local env files stay out. To install from
the repository root release directory, copy the archive to
`release/nulaunchpad.pteroext` (that directory is gitignored).

`scripts/check-package-contents.sh` runs as part of `npm run package` and again
in the Node and release CI workflows. It fails on database dumps, `.env` files,
host-agent or TOML configuration, TLS/private keys, seed/fixture/backup data,
and secret-like contents such as provider tokens or private-key blocks. JSON
service-row detection handles both compact and pretty-printed/multiline rows,
including `label` and `kind` in either order. It also rejects unsafe archive
paths and symlinks. Findings name only the offending file or category, never the
matching secret value. `npm run test:package-audit` exercises the compact,
pretty-printed, and reverse-order regression cases.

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

After enabling the extension, the Panel runs the migration automatically. The account screen is available to signed-in users and the services workspace is available to root administrators.

## Host agent control

The optional host agent covers services the Panel host cannot reach and can start/stop **existing, allowlisted per-user LaunchAgents**. It lives in [`host-agent/`](host-agent/) and exposes signed `GET /v1/host`, `GET /v1/host/metrics`, `GET /v1/services`, `POST /v1/services/{id}/health`, `GET /v1/services/{id}/models`, `POST /v1/services/{id}/models/load`, `POST /v1/services/{id}/models/unload`, `POST /v1/services/{id}/models/swap`, `POST /v1/services/{id}/models/estimate`, `POST /v1/services/{id}/start`, `POST /v1/services/{id}/stop`, and `GET /v1/operations/{id}`. The opt-in `models` action reads only the configured `/api/v0/models` path and returns allowlisted fields; `load`/`unload` post a bounded identifier to LM Studio's fixed v1 paths and advertise `models.control`; a service with both actions also advertises `models.swap`, and `/models/swap` unloads the current instance before loading the target in one operation. `GET /v1/host/metrics` reports CPU, memory pressure/availability, and GPU load for the Mac and is always advertised as `metrics.host`; the `models` inventory also carries each model's `size_bytes` from the LM Studio CLI index, its `max_context_length`, the loaded instance's `context_length` when it has one, and the service's effective `load_timeout_ms`. Start/stop require a UUIDv4 `Idempotency-Key`, are limited to configured `launchd` services, and return queued operations that are persisted in `operation_file` and audited before dispatch. Model `load`/`unload`/`swap` use the same store, per-service lock, and `GET /v1/operations/{id}` endpoint, and also answer `202` immediately.

Before control, the agent re-reads `launchctl print`, validates that the plist is a regular non-symlink file directly under `~/Library/LaunchAgents`, owned by the agent user, not group/world writable, and contains the configured `Label`. It never writes a plist, runs a shell, uses `sudo`, or accepts a target from a request. A running operation that is interrupted by restart becomes terminal `unknown`; it is never re-dispatched. Operations and idempotency claims are retained for at least 7 days.

The Panel side signs every request with HMAC-SHA256 contract 1.1 / wire revision 2, verifies the request-ID echo, and stores its own durable audit/operation rows in `ext_nulaunchpad_agent_actions`. Root-admin actions are gated by both agent switches, deduplicated per service, bounded by a dispatch lease and a 60-second absolute deadline, and poll the agent operation to a terminal state. Expired or ambiguous rows are recovered lazily on status or a new control request; an unresolved outcome must be acknowledged before another action.

Deployment and public exposure remain separate: the agent controls launchd lifecycle only, and neither the agent nor this extension deploys service code or changes public routes. The architecture and full contract are in [docs/host-agent-contract.md](docs/host-agent-contract.md) and [docs/macos-host-agent-plan.md](docs/macos-host-agent-plan.md).

### Host agent unavailable

The root-admin **Launchpad services** screen shows a **Host agent unavailable** warning when the catalog contains an agent entry and the Panel cannot use the host agent. It appears when `agent_enabled` is on but `agent_base_url` is blank or is not a private HTTPS origin without a path, when the key ID or secret is missing or invalid, or when the agent is unreachable. The line below the title names the specific configuration problem.

Clear it by setting `agent_base_url` to the private HTTPS origin, such as `https://mac-mini.tailnet:9443`, entering the matching `agent_key_id` and `agent_key_secret`, and running Discover. A local Docker Panel cannot reach an agent bound only to `127.0.0.1`; bind the agent to an address the Panel can reach. If you do not run the host agent, turn `agent_enabled` off instead: agent entries then stay read-only and the screen shows a neutral disabled note rather than the warning.

## Online setup runbook

Current hosted Panel: `https://oracle.bkmcoding.com` (admin screen: `/panel/launchpad-links`). Both the Panel and the Mac must be on the same tailnet. The values below are non-secret deployment settings; the agent secret and LiteLLM key are entered in the Panel and encrypted at rest, never in this file.

| Setting | Value |
| --- | --- |
| `agent_base_url` | `https://bkmacs-macbook-pro.tail6bde1b.ts.net:9443` |
| `agent_key_id` | `nlp-local-1` |
| `agent_enabled` / `agent_control_enabled` | `true` / `true` |
| `litellm_base_url` | `https://bkmacs-macbook-pro.tail6bde1b.ts.net` |
| `litellm_admin_url` | `https://bkmacs-macbook-pro.tail6bde1b.ts.net/ui` |
| `litellm_management_key` | LiteLLM Management key or scoped proxy-admin key; enter it in Panel settings, never in this file |
| `agent_lmstudio_service_id` | `lmstudio-inventory` — reads the inventory through the signed agent; LM Studio stays bound to `127.0.0.1` |
| `cloudflare_api_token` / `cloudflare_account_id` / `cloudflare_access_app_id` | Optional ComfyUI access-key provisioning: a Cloudflare API token with Access: Apps and Policies Edit and Access: Service Tokens Edit, the account ID, and the ComfyUI Access application ID; enter the token in Panel settings, never in this file |

Set the `agent_*`, `litellm_*`, and `lmstudio_*` settings in **Admin → Extensions → NuLaunchpad → Settings**. The `PATCH /api/admin/extensions/nulaunchpad/settings` API remains available for automation with a `settings` object. Create the management key in LiteLLM with access to `/key/list`, `/key/generate`, `/key/delete`, `/model/info`, `/model/new`, and `/model/update`; do not use the LiteLLM master key. The private `litellm_base_url` is for the server-side gateway check; the catalog entry keeps its public `https://llm.bkmcoding.com/v1` base for app handoff.

On the Mac, with LiteLLM listening on `127.0.0.1:4000`, expose it to the tailnet:

```bash
tailscale serve --bg 4000
tailscale serve status
```

The proxy is `https://bkmacs-macbook-pro.tail6bde1b.ts.net` (tailnet only); the agent remains on `:9443`. Reload Launchpad services (agent discovery runs on load) and use **Refresh** on the service's Gateway tab.

Add a read-only LM Studio inventory entry to the host agent config. Service IDs must be unique, so use a distinct ID such as `lmstudio-inventory`: on the current Mac the launchd entry already uses `lmstudio`. The entry can be models-only — a `[services.health]` block is required only when the service also lists the `health` action. The agent calls the fixed `/api/v0/models` path over loopback and returns only `id`, `type`, `state`, `quantization`, and `size_bytes`, plus the service's effective `load_timeout_ms`; LM Studio stays bound to `127.0.0.1` and nothing new is exposed to the tailnet:

```toml
[[services]]
id = "lmstudio-inventory"
name = "LM Studio inventory"
kind = "http"
actions = ["models"]

[services.models]
url = "http://127.0.0.1:1234/api/v0/models"
```

To probe readiness as well, use `actions = ["health", "models"]` and add a `[services.health]` block pointing at `http://127.0.0.1:1234/v1/models`.

To load, unload, and swap models from the Panel, extend that entry with both control actions (a single table only, not a second copy). They require LM Studio 0.4.0 or newer and reuse the same validated `/api/v0/models` URL to find the origin. Swap needs both actions and an agent build that advertises `models.swap`; it unloads the current instance before loading the target.

```toml
[services.lmstudio-inventory]
id = "lmstudio-inventory"
name = "LM Studio inventory"
kind = "http"
actions = ["models", "load", "unload"]

[services.models]
url = "http://127.0.0.1:1234/api/v0/models"
load_timeout_ms = 180000
```

Restart the agent with `launchctl kickstart -k gui/$(id -u)/com.nulaunchpad.agent`. `GET /v1/host` advertises `inventory.http` once the entry is valid. Set `agent_lmstudio_service_id` to the inventory service ID (`lmstudio-inventory` above); the **LM Studio models** section then reads through the signed agent. Leave it empty to call `lmstudio_base_url` directly, which only works when the Panel can already reach LM Studio. An agent older than the Panel shows an update message rather than a transport error.

### Rotation

- **Agent key:** add a new `[[keys]]` entry in `~/Library/Application Support/NuLaunchpad/agent/config.toml` pointing to a new mode-`0600` file in `~/Library/Application Support/NuLaunchpad/agent/keys/` (unpadded base64url, no trailing newline, at least 32 decoded bytes); restart with `launchctl kickstart -k gui/$(id -u)/com.nulaunchpad.agent`. Keep the old key, update `agent_key_id`/`agent_key_secret` (the new file's contents) in the Panel, and reload Launchpad services to trigger discovery. After the new key works, remove the old entry and restart again.
- **LiteLLM key:** the current key is **All Proxy Models**, so it already includes every registered model; `local-tts` will appear automatically once the TTS upstream is registered, without editing or replacing the key. If the key is later narrowed, include both `local-llm` and `local-tts`. To rotate the key, create a new virtual key with model-list access in the admin UI at `https://bkmacs-macbook-pro.tail6bde1b.ts.net/ui`, replace the LiteLLM entry's API key in Launchpad services, save, and click **Refresh** on the service's Gateway tab. Revoke the old key after the new one shows **Up**.

### Disable

- Set `agent_control_enabled` off to remove start/stop. Set `agent_enabled` off to make agent entries read-only and show the neutral disabled note.
- Remove the Tailscale proxy with `tailscale serve reset` (this clears all Tailscale Serve config; the current setup uses only the LiteLLM proxy).
- Optional: stop the agent with `launchctl bootout gui/$(id -u)/com.nulaunchpad.agent`; re-enable it with `launchctl bootstrap gui/$(id -u) "$HOME/Library/LaunchAgents/com.nulaunchpad.agent.plist"`.
- If decommissioning rather than pausing, remove the stored API key in the LiteLLM entry and revoke the virtual key in LiteLLM.

## Public AI gateway templates

The public gateway templates are separate from the extension archive and the host agent. [`deploy/gateway/`](deploy/gateway/) contains the Cloudflare Tunnel ingress, Access application/policy JSON, loopback Caddy config, LiteLLM config, and non-secret environment templates. Caddy presents the standard audio paths, rewrites whisper.cpp transcription to `/inference`, enforces per-client Basic keys, and applies per-IP/per-client rate and rolling request quotas plus route body caps; LiteLLM provides LLM and TTS model routing on loopback. The production Caddyfile, custom rate-limit build, client-key generation/rotation helper, TLS assumptions, and health checks are in [`deploy/gateway/caddy/`](deploy/gateway/caddy/). ComfyUI runs on a separate hostname with a dedicated macOS user, read-only model/app trees, a Unix-socket listener, its own loopback Caddy proxy, upload/queue limits, and a daily output-retention job; see [docs/comfyui-isolation.md](docs/comfyui-isolation.md).

Do not enable public routing through the host agent. The agent controls local LaunchAgents only. The full provisioning, acceptance-test, key-rotation, and rollback sequence is in [docs/gateway-deployment.md](docs/gateway-deployment.md), and the concrete public-route failure matrix is in [docs/gateway-verification-plan.md](docs/gateway-verification-plan.md).

## Updating an installed extension

Replacing the extension with `p:extension:install --replace --enable` preserves the existing extension tables and `extension_settings`, but take an explicit encrypted snapshot before an upgrade so a failed or partial replacement is recoverable. The backup includes the service rows, every row from `ext_nulaunchpad_access_keys` (account ID, application ID, external token and policy IDs, non-secret client ID, label, expiry, creator, and revocation time), and the complete NuLaunchpad settings set, including encrypted secret values, encrypted again with the Panel's `APP_KEY`; no secret or access-key client secret is printed. NuLaunchpad chooses to preserve this access-key metadata rather than refusing backups while active keys exist, so a reinstall can still revoke the remote Cloudflare tokens. The LiteLLM key table is not included; its existing flow is unchanged.

Run these commands as the Panel runtime user from the Panel checkout:

```bash
php artisan nulaunchpad:backup --path=/tmp/nulaunchpad-before-reinstall.enc
php artisan p:extension:install /path/to/nulaunchpad.pteroext --replace --enable
php artisan nulaunchpad:restore --path=/tmp/nulaunchpad-before-reinstall.enc
```

Restore is conservative: it only fills an empty service table or an empty NuLaunchpad settings set. Use `--force` only when you explicitly want the snapshot to replace current data. Access-key rows are restored with the service rows; when existing services are kept, access-key rows are left untouched. A service restore is refused with `active_litellm_keys` or `active_access_keys` while managed access keys are unrevoked (for ComfyUI, expired keys still count), because replacing service rows would orphan the remote keys; revoke them first. Backups written before access-key metadata was included have no `access_keys` section and restore with no access-key rows. The repository wrapper performs the same sequence and keeps the snapshot if installation fails:

```bash
PANEL_DIR=/var/www/pterodactyl scripts/reinstall-extension.sh /path/to/nulaunchpad.pteroext
```

## Limitations

- `p:extension:doctor` has not been run here; use it in the target Panel checkout before installing.
- Health latency is measured around the pooled request and can include time waiting for a pool slot.
- The health refresh lock requires a cache store with atomic lock support, and the rotation cursor and stale snapshot require that cache to persist between requests.
- `control.restart`, `control.kill`, console commands, file operations, backups, deployment, public routing, and system LaunchDaemons are intentionally out of scope.
- The host-agent has unit/integration coverage and a disposable macOS install smoke test (`npm run test:agent`), but no live Panel-to-agent TLS test and no mTLS/source-IP enforcement. The smoke test uses dummy services, not a real LLM deployment. The agent must be reachable only over loopback or a private VPN.
- The Panel control path is framework-tested only through syntax checks and framework-free client tests in this workspace; no live Panel queue worker, live HMAC control request, or real LaunchAgent has been exercised here. Recovery is lazy and does not require a queue worker, but the UI polls the status route while a browser is open.
