# NuLaunchpad Health Status Contract

**Applies to:** Panel-host HTTP health checks, and future host-agent health responses after normalization.

## 1. Definitions

| State | Meaning |
| --- | --- |
| `up` | The target produced the expected healthy response, or a host agent observed a running job with no readiness probe configured. |
| `degraded` | The target responded with an unexpected result, or a host agent observed a job in a known transition (`starting` or `stopping`). |
| `down` | NuLaunchpad received a definite failure: a reached endpoint refused or reset the connection, failed after connecting before a usable response, or returned HTTP 5xx; or a host agent observed a stopped, error, or throttled job. |
| `unknown` | NuLaunchpad could not make a trustworthy determination. This is not evidence that the service is down. |

`Not monitored` is a separate UI state for entries without a health target. It is not counted as `unknown`.

The central rule is: **`down` means confirmed failure; `unknown` means “we could not tell.”** Network reachability, DNS, TLS trust, policy blocks, and timeouts must not be reported as `down`. For a host-agent entry, an explicit launchd state is evidence: `stopped`/`error`/`throttled` is a confirmed failure, `starting`/`stopping` is a known transition, and an unreadable state is an inability to tell.

## 2. HTTP status mapping

### Without an expected status

| Response | State | Rationale |
| --- | --- | --- |
| `200–299` | `up` | A normal successful response. |
| `300–399` | `degraded` | Redirects are not followed; the final health resource was not reached. |
| `400–499` | `degraded` | The service responded, but the request was refused, unauthorized, or not found. |
| `500–599` | `down` | The service reported a server-side failure. |
| `100–199` | `degraded` | No usable final response was produced. |

### With an expected status

| Response | State | Rationale |
| --- | --- | --- |
| Exactly the configured status | `up` | The admin declared this the healthy response. |
| `500–599` | `down` | Confirmed server failure takes precedence over the expected-status mismatch. |
| Any other status | `degraded` | The target responded, but not as configured. |

Examples:

- Expected `200`, received `204` → `degraded`.
- Expected `204`, received `204` → `up`.
- Expected `200`, received `503` → `down`.
- No expected status, received `401` → `degraded`.
- No expected status, received `302` → `degraded` because the probe does not follow redirects.

## 3. Timeout and transport mapping

The backend distinguishes “could not establish a trustworthy connection” from “connection established, service failed.”

| Condition | State | User-facing diagnostic |
| --- | --- | --- |
| Health URL blocked by private-target policy | `unknown` | Private health targets are disabled / this entry has not opted in. |
| cURL DNS pinning unavailable | `unknown` | Health checks require cURL DNS pinning; the target was not checked. |
| Target hostname cannot be resolved | `unknown` | The target hostname could not be resolved from the Panel host. |
| Connect timeout | `unknown` | The health request timed out before a complete response. |
| Request/read timeout after connecting | `unknown` | The health request timed out before a complete response. |
| TLS handshake failure | `unknown` | TLS verification failed; NuLaunchpad could not verify the target. |
| Certificate expired, self-signed, wrong hostname, or untrusted CA | `unknown` | TLS verification failed; NuLaunchpad could not verify the target. |
| Connection refused | `down` | The target refused the connection. |
| Connection reset after connecting | `down` | The connection was reset before a response was received. |
| Empty reply / send failure after connecting | `down` | The connection failed before a usable response was received. |
| Any other unclassified transport exception | `unknown` | The health request could not be completed. |
| Pool request returned no object at all | `unknown` | The health request did not complete. |
| Individual fallback window exhausted | `unknown` | The health request was not retried before the refresh deadline. |

If the HTTP pool fails as a whole or returns only part of the batch, NuLaunchpad retries the missing targets individually and classifies each result separately. The individual fallback window starts after the pool attempt, is capped at one probe timeout (at most 3 seconds), and never extends past the refresh deadline. Pooled request timeouts are reduced when necessary to reserve that window. Targets that cannot be retried before the deadline receive individual `unknown` results. A pool-level failure must not collapse the batch into one shared result; every target receives its own outcome, even when some fallbacks are deferred as `unknown`, and deferred targets are never reported as `down`.

Health probes are cURL-only. NuLaunchpad disables Guzzle's stream transport, pins the resolved address with `CURLOPT_RESOLVE`, and uses Guzzle's `CurlHandler` for individual fallback probes. If PHP cURL, `CURLOPT_RESOLVE`, or `curl_exec` is unavailable, the affected services are returned as `unknown` and no HTTP request is sent. The probe never runs unpinned.

Timeouts are deliberately `unknown`: NuLaunchpad cannot tell whether the service is stopped, the Panel cannot route to the LAN, a firewall dropped the packet, or the service is merely slow. Reporting `down` would overstate certainty.

TLS failures are also `unknown`: the service may be running, but NuLaunchpad cannot verify the endpoint it reached. An admin should fix the certificate or explicitly configure the correct trust path.

## 4. Unreachable LAN targets

The mapping depends on what the Panel host observed:

- **No route / connect timeout / DNS failure / TLS failure** → `unknown`. The Panel may be off the LAN, the VPN may be down, or the target's name may only resolve on the service host. This is exactly the case where a host agent is needed.
- **Connection refused** → `down`. The host was reached and actively rejected the port, so the service is not listening.
- **HTTP 5xx** → `down`. The service was reached and reported a failure.
- **HTTP 3xx/4xx** → `degraded`. The service was reached but did not provide the expected healthy response.

An `unknown` caused by a LAN routing/firewall problem must never be rendered as a red “Down” state.

## 5. Result shape

Each result includes enough information to distinguish the state and explain it:

```json
{
  "state": "unknown",
  "http_status": null,
  "latency_ms": null,
  "checked_at": "2026-11-14T12:35:10Z",
  "message": "The target hostname could not be resolved from the Panel host."
}
```

```json
{
  "state": "down",
  "http_status": 502,
  "latency_ms": 41,
  "checked_at": "2026-11-14T12:35:10Z",
  "message": null
}
```

`message` is a sanitized diagnostic. It must not expose secrets, credentials, response bodies, or internal implementation details. `down` results with an HTTP status may omit a message because the status is the evidence.

### 5.1 Refresh cap

A health refresh probes at most **50** visible health-enabled link services. Successive refreshes rotate the starting point through the full ordered set using a server-side cursor, so services beyond the first 50 are included in a later refresh as long as refreshes continue. The 50-probe cap and refresh deadline still apply to every individual request. Every health-enabled service omitted from the current probe batch is still included in that response with:

```json
{
  "state": "unknown",
  "http_status": null,
  "latency_ms": null,
  "checked_at": "2026-11-14T12:35:10Z",
  "message": "This service was not checked because the 50-service health refresh limit was reached."
}
```

The backend, not the browser, owns cap omissions. The UI must not invent additional cap results for a successful response; its fallback is only for a failed refresh or a genuinely malformed/partial response. Omitted services remain `unknown` and are counted as such; they are never treated as `down` or silently dropped.

### 5.2 Refresh coordination

Only one probe batch runs at a time, guarded by a server-side cache lock. If another request already owns the lock, the request must not start a second pool. It returns the last completed probe results, with `checked_at` from that snapshot, or per-target cached results when no snapshot exists. Missing per-target results in that fallback are `unknown` with `The health refresh is already in progress.`; cap-omitted services keep the cap message. This is stale-while-revalidate: stale per-target results are served immediately while the lock owner refreshes them. The 50-probe cap and refresh deadline apply to the lock owner's probe request.

Snapshots contain only actual probe results, not generated cap placeholders. They are retained for a short stale window, filtered to the currently expected service IDs, and cap omissions are recomputed for the current rotation before being returned. A missing snapshot must not cause a concurrent request to probe; it may only read per-target cache entries. The lock requires a cache backend with atomic lock support, and the cursor/snapshot require that cache to persist between requests.

## 6. Caching

- `up`, `degraded`, `down`, and ordinary `unknown` results are cached under the same TTL.
- A transport-unavailable `unknown` is not cached, so a corrected cURL runtime is detected on the next refresh.
- A deadline-deferred `unknown` is not cached, so the next refresh can retry it.
- The cache key includes the catalog row's update timestamp, the active private-target setting, and the service ID.
- A policy change, health-URL change, or expected-status change invalidates the cache through the row timestamp/settings key.
- `unknown` results are not promoted to `down` after repeated cache reads.
- The health-batch rotation cursor is stored separately in the server-side cache. Clearing that cache restarts rotation at the beginning of the ordered set; it does not change the 50-probe cap or the refresh deadline.

## 7. UI requirements

### 7.1 Badge and icon

| State | Badge tone | Icon | Supporting text |
| --- | --- | --- | --- |
| `up` | success | check circle | `HTTP 200 · 24 ms` |
| `degraded` | warning | alert circle | `HTTP 401 · 18 ms` |
| `down` | danger | X circle | `HTTP 502`, or `The target refused the connection.` |
| `unknown` | neutral | question/help circle | The sanitized diagnostic, or `Could not check` |
| not monitored | neutral | none | `Not monitored` |

`unknown` must use a neutral tone and must not reuse the red/danger styling of `down`.

### 7.2 Card behavior

- The badge label always reads the state explicitly: **Up**, **Degraded**, **Down**, or **Unknown**.
- The supporting line is not the ambiguous text “No response” for unknown results. It shows the reason, such as “Panel cannot reach target,” “TLS verification failed,” or “Private target not approved.”
- The full `message` is available in the element's `title` tooltip and is truncated in the card.
- A down result without an HTTP status shows its transport reason, such as “Connection refused.” Do not show latency alone as the reason.
- If health loading finishes without a result — a failed refresh or a partial response — render `Unknown` with “Could not check,” not “Checking…” and not `Down`. Never leave a card in a permanent checking state.
- The UI must not offer a retry control that implies `unknown` is equivalent to `down`; refresh is shared for all states.

### 7.3 Summary tiles

The Launchpad summary shows separate counts:

- Services
- Up
- Degraded
- Down — **confirmed failures only**
- Unknown — **checks that could not produce a trustworthy result**

`Not monitored` links are excluded from all four health counts. `Unknown` must not be folded into `Down`. A failed or partial health response counts unresolved services as `Unknown`, never as `Down` or zero.

## 8. Future host-agent normalization

A future host agent returns the same four states. The agent must apply the same distinction:

- transport/DNS/TLS/connect timeout → `unknown`;
- connection refused/reset after reach → `down`;
- HTTP 5xx → `down`;
- unexpected reachable HTTP response → `degraded`;
- expected successful response → `up`.

NuLaunchpad normalizes agent responses before caching or displaying them. A malformed or missing agent response becomes `unknown`, never `down`.

### 8.1 launchd and host-agent precedence

For a `running` job, the launchd state is context, not an override of the HTTP result. A `starting` or `stopping` transition takes precedence because no readiness result is expected yet. The agent must apply the normal HTTP mapping to a running job:

- A running launchd job does not change the HTTP result.
- Connection refused, connection reset, an empty reply or send failure after connecting, and HTTP 5xx are `down`.
- Connect/read timeout, DNS failure, and TLS verification failure are `unknown`.
- Another reachable but unexpected HTTP status is `degraded`.
- A launchd job in `starting` or `stopping` is `degraded`.
- A `stopped`, `error`, or `throttled` job is `down`.
- A launchd state read failure is `unknown`.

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

A process that is running but has not opened its readiness port is therefore `down` when the socket refuses the connection, not `degraded` merely because the model is still loading. If the probe times out or cannot verify DNS/TLS, it is `unknown`: NuLaunchpad could not tell whether the service is ready. The control API may separately report an operation as `starting`; that is operation state, not health.

A launchd job that is still starting or stopping is `degraded` because the job exists and is in a known transition. It is not `down` until the job is stopped, failed, or throttled, and it is not `unknown` unless the state cannot be read. A reachable endpoint with an unexpected status is `degraded` under the normal HTTP rules.
