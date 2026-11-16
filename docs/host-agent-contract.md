# NuLaunchpad Host-Agent Contract

**Status:** contract `1.1` / wire revision `2`. Discovery, health, signed launchd
start/stop, durable operations, audit, and lazy Panel recovery are implemented in
`host-agent/` and the Panel adapter.

**Implemented scope:** signed `GET /v1/host`, `GET /v1/services`,
`POST /v1/services/{id}/health`, `POST /v1/services/{id}/start`, and
`POST /v1/services/{id}/stop`; `GET /v1/operations/{id}`; request-ID echo;
persistent replay protection; idempotency scoped by key; a durable operation
store; strict pre-dispatch audit; `http` and `launchd` health; and launchd
start/stop with plist validation and a 30-second operation deadline. Panel
control is root-admin-only, gated by `agent_enabled` and
`agent_control_enabled`, and uses durable `ext_nulaunchpad_agent_actions` rows
with leases and lazy recovery. mTLS, source-IP allowlists, and rate limits
remain deployment targets; they are not implied by this implementation.

> **macOS/launchd profile:** the concrete implementation plan is
> [`macos-host-agent-plan.md`](macos-host-agent-plan.md). It defines the
> `launchd` provider, per-user LaunchAgent deployment, and the contract
> amendments that must land before agent code is written.

**Contract version:** `1.1` (wire revision `2`)<br>
**Agent API version:** `1.1`<br>
**Agent API prefix:** `/v1` (unchanged path prefix; not a signature-compatibility promise)

> **Breaking wire-format notice:** contract 1.1 adds `X-NLP-Key-Id` as the third field of the HMAC canonical string. Signatures produced by a 1.0 implementation that omits the key ID are invalid and must be rejected; this is not an additive change. Implementations must use contract `1.1`, wire revision 2. The `/v1` endpoint paths are unchanged, but `/v1` alone does not mean signature compatibility with 1.0.

## 1. Purpose

NuLaunchpad normally probes health targets from the Pterodactyl Panel host. That works when the Panel can route to the service. It does not cover:

- services reachable only from the Docker/systemd host or the macOS launchd session;
- local-only ports such as `127.0.0.1:8123`;
- start/stop for non-Pterodactyl processes;
- checks that should run from the same machine as the service.

The optional host agent closes that gap. It is a small private-network service on the host that owns the services. It exposes **only** fixed health checks and start/stop actions for an administrator-maintained allowlist.

The agent is not a shell, a Docker control panel, or a general HTTP proxy. The browser never talks to it. NuLaunchpad's backend is the only client.

## 2. Trust boundary

```
Browser
  │  authenticated Panel session
  ▼
NuLaunchpad backend (Panel)
  │  HTTPS + HMAC (+ optional mTLS)
  ▼
Host agent (private/VPN interface)
  │  fixed configured actions only
  ▼
HTTP target, systemd unit, Docker container, or launchd job
```

Rules:

1. The agent secret never reaches the browser, frontend bundle, logs, or extension settings output.
2. The browser receives only NuLaunchpad catalog data and operation status.
3. The agent is bound to a private interface or VPN address, never the public internet.
4. NuLaunchpad authorizes the Panel user and maps a catalog entry to a configured agent service ID. The agent never receives a Panel user identity and must not be treated as a user-aware authorization service.
5. A stolen agent credential must not be enough to execute arbitrary host commands. The action allowlist and fixed targets remain the final boundary.

## 3. Transport and authentication

### 3.1 Transport

- HTTPS only. TLS 1.2 is the minimum; TLS 1.3 is preferred.
- The agent presents a certificate issued by a CA configured in NuLaunchpad. Certificate verification is mandatory.
- NuLaunchpad may additionally pin the agent's SPKI SHA-256 as exactly 64 lowercase hexadecimal characters.
- Optional but recommended: mTLS. When enabled, the agent requires a client certificate and checks it against a configured CA and/or the SPKI pin.
- No redirects are followed. No proxy environment variables are trusted by NuLaunchpad's agent client.
- The agent binds to one explicit private address, for example `10.20.0.5:9443` or `127.0.0.1:9443` behind an SSH/VPN tunnel. Binding to `0.0.0.0` is not part of this contract.
- TLS 1.0 and 1.1 MUST be disabled. On TLS 1.2, use AEAD cipher suites only; disable CBC/RC4/3DES suites and renegotiation. Certificate common name/SAN must match the configured agent hostname or IP. An invalid, expired, or unverifiable certificate is a hard connection failure.
- Disabling certificate verification, accepting a redirect to another origin, or retrying over plain HTTP is forbidden.
- The public-key pin is the lowercase SHA-256 of the certificate's SubjectPublicKeyInfo (SPKI), encoded as exactly 64 lowercase hexadecimal characters (32 bytes) and validated with `^[0-9a-f]{64}$`. It has no `sha256//` prefix, `0x`, colons, whitespace, base64 or uppercase. At the cURL boundary the client converts the decoded bytes to standard base64 (not base64url) and sends `sha256//<base64>`. A malformed pin or a mismatch fails closed; it is not a warning.
- When mTLS is enabled, the client certificate must be valid for client authentication. A valid HMAC signature does not compensate for a missing or invalid client certificate.
- Agent and Panel clocks must be synchronized (NTP or equivalent). Clock skew causes authentication failures by design.
- TLS private keys, mTLS client keys, and HMAC secret files are mode `0600`, owned by the agent user, and never placed in world-readable configuration, process arguments, environment dumps, or unencrypted backups.

### 3.2 HMAC request signing

Every request, including `GET /v1/host` and `GET /v1/services`, must be signed. HMAC-SHA256 is required even when mTLS is enabled.

Required headers:

| Header | Value |
| --- | --- |
| `X-NLP-Key-Id` | Identifier for the active shared key, e.g. `nlp-prod-1` |
| `X-NLP-Timestamp` | Unix timestamp in seconds |
| `X-NLP-Nonce` | At least 128 bits of randomness, base64url without padding |
| `X-NLP-Request-Id` | UUIDv4 generated by NuLaunchpad |
| `Idempotency-Key` | UUIDv4 for control requests; omitted or empty for GET and health requests |
| `X-NLP-Signature` | HMAC-SHA256 signature, base64url without padding |

Canonical string, joined with `\n`:

```
METHOD
PATH_WITH_QUERY
X-NLP-Key-Id
X-NLP-Timestamp
X-NLP-Nonce
X-NLP-Request-Id
IDEMPOTENCY_KEY
LOWERCASE_HEX_SHA256(raw_body)
```

`PATH_WITH_QUERY` is the exact request target beginning with `/`. Contract version 1.1 endpoints do not use query parameters; the agent rejects unexpected ones. `X-NLP-Key-Id` is bound into the signature so a valid request cannot be relabeled with another key ID or misattributed in audit records.

**Wire revision 2 (contract 1.1):** `X-NLP-Key-Id` is part of the eight-field canonical string. A 1.0 signer that omits this line produces a different signature and must be rejected. There is no compatibility mode that accepts both canonical forms.

`IDEMPOTENCY_KEY` is always a line in the canonical string, even when it has no value:

- `GET /v1/host`, `GET /v1/services`, and `GET /v1/operations/{id}`: omit the `Idempotency-Key` header or send it with an empty value. The canonical line is the empty string.
- `POST /v1/services/{id}/health`: omit the header or send it with an empty value. The canonical line is the empty string. Health probes are not idempotent control operations.
- `POST /v1/services/{id}/start` and `POST /v1/services/{id}/stop`: send a non-empty UUIDv4. The canonical line is the exact header value.

With an empty value, the canonical string contains two consecutive newlines between `X-NLP-Request-Id` and the body hash. This is intentional and must not be normalized away:

```text
GET
/v1/host
nlp-prod-1
1763139200
4pXr9c2K8mQz7sV1nB6tLw
550e8400-e29b-41d4-a716-446655440000

e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
```

For a control request, the key is part of the signed payload. The body is empty, so the final hash is the SHA-256 of zero bytes:

```text
POST
/v1/services/home-assistant/start
nlp-prod-1
1763139200
4pXr9c2K8mQz7sV1nB6tLw
550e8400-e29b-41d4-a716-446655440000
6ba7b810-9dad-41d1-80b4-00c04fd430c8
e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
```

The exact construction is:

```text
fields = [
  METHOD,
  PATH_WITH_QUERY,
  X-NLP-Key-Id,
  X-NLP-Timestamp,
  X-NLP-Nonce,
  X-NLP-Request-Id,
  idempotencyHeaderValue ?? "",
  lowercase_hex(SHA256(raw_body))
]
canonical_string = fields.join("\n")
```

The signature is:

```text
base64url(HMAC-SHA256(key_secret_bytes, canonical_string))
```

Validation rules:

- Key ID must be configured and active.
- Timestamp must be within ±300 seconds of the agent clock.
- Nonce must not have been accepted before. The nonce claim is atomic and scoped to `(X-NLP-Key-Id, nonce)`; keep accepted nonces for at least 10 minutes, which covers the ±300-second timestamp window.
- Body hash must match the exact raw body bytes.
- The `Idempotency-Key` value used in the canonical string must be exactly the received header value, or the empty string when the header is absent or empty. Never trim, lowercase, or substitute a placeholder.
- "Empty" means a zero-length header value. Whitespace is not empty; a whitespace-only or malformed value is rejected on every endpoint.
- Duplicate `Idempotency-Key` headers are rejected. The agent uses a single header value exactly as received.
- A non-empty `Idempotency-Key` is valid only on `POST /v1/services/{id}/start` and `POST /v1/services/{id}/stop`. It must be a UUIDv4. The agent rejects a missing or empty key on those endpoints with `400 invalid_request` before invoking any action.
- The agent rejects a non-empty `Idempotency-Key` on GET or health endpoints with `400 invalid_request`. It must not silently ignore a value that was not part of the operation contract.
- For control requests, a signature computed with an empty idempotency line, or with a key value different from the header, must fail verification.
- For GET and health requests, a signature computed with a non-empty idempotency line must fail verification.
- Signature comparison must be constant-time.
- Use the exact ASCII header values as canonical fields. Do not reformat the timestamp, base64url-decode/re-encode the nonce or request ID, change case, or normalize the path after signing.
- The canonical string has no leading/trailing newline; a trailing newline is part of the signed data, not a formatting detail.
- Reject a request with a missing, stale, duplicated, or invalid signature before reading service configuration or invoking anything.
- Unknown key IDs, invalid signatures, clock skew, and replayed nonces are logged as authentication failures.
- Signature verification must happen before service lookup or action dispatch; malformed or oversized requests are rejected before any configuration access.

### 3.3 HMAC test vectors

These vectors validate a contract 1.1 / wire revision 2 signer without a live agent. They include `X-NLP-Key-Id` in the canonical string and are not valid for a 1.0 signer. The test key is public and **must never be configured in production**. The timestamps and nonces are fixed for reproducibility; do not replay these requests against a live agent.

- `X-NLP-Key-Id`: `nlp-test-1`
- Secret file value, base64url without padding: `AAECAwQFBgcICQoLDA0ODxAREhMUFRYXGBkaGxwdHh8`
- Decoded secret, hex: `000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f`
- Body: empty (zero bytes)
- Empty-body SHA-256: `e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855`

The canonical string is always eight fields joined by LF (`\n`) with no trailing LF. The newline immediately before a closing code fence below is Markdown formatting, not part of the canonical string; the string ends with the body hash. The blank line in the GET and health vectors is the empty `IDEMPOTENCY_KEY` field; it must not be removed. The expected signature is `base64url(HMAC-SHA256(decoded_secret, canonical_bytes))` without `=` padding. To verify, HMAC the exact canonical bytes; do not HMAC the Markdown rendering or a re-serialized request.

#### Vector 1: GET /v1/host, idempotency header omitted

```text
X-NLP-Key-Id: nlp-test-1
X-NLP-Timestamp: 1763139200
X-NLP-Nonce: 4pXr9c2K8mQz7sV1nB6tLw
X-NLP-Request-Id: 550e8400-e29b-41d4-a716-446655440000
Idempotency-Key: <omitted>
```

Canonical string:

```text
GET
/v1/host
nlp-test-1
1763139200
4pXr9c2K8mQz7sV1nB6tLw
550e8400-e29b-41d4-a716-446655440000

e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
```

Expected header:

```text
X-NLP-Signature: xGqZXU3fZYua-8GLYBgCehnRdzSOkWj5FYTIwOPm6eg
```

#### Vector 2: POST /v1/services/home-assistant/health, empty idempotency header

```text
X-NLP-Key-Id: nlp-test-1
X-NLP-Timestamp: 1763139265
X-NLP-Nonce: J9mK2pQ7sV4xN8cR1tY6uA
X-NLP-Request-Id: 6ba7b810-9dad-41d1-80b4-00c04fd430c8
Idempotency-Key: <present, empty value>
```

Canonical string:

```text
POST
/v1/services/home-assistant/health
nlp-test-1
1763139265
J9mK2pQ7sV4xN8cR1tY6uA
6ba7b810-9dad-41d1-80b4-00c04fd430c8

e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
```

Expected header:

```text
X-NLP-Signature: KOrqqWfnfqe7RzB5HS12nGKWauOSjkRsCo4E3rWGAMo
```

#### Vector 3: POST /v1/services/home-assistant/start, non-empty idempotency key

```text
X-NLP-Key-Id: nlp-test-1
X-NLP-Timestamp: 1763139320
X-NLP-Nonce: Q2wE5rT8yU1iO4pA7sD0fG
X-NLP-Request-Id: 7c9e6679-7425-40de-944b-e07fc1f90ae7
Idempotency-Key: 8f14e45f-ceea-4b3e-9d2a-1c6a7b8d9e0f
```

Canonical string:

```text
POST
/v1/services/home-assistant/start
nlp-test-1
1763139320
Q2wE5rT8yU1iO4pA7sD0fG
7c9e6679-7425-40de-944b-e07fc1f90ae7
8f14e45f-ceea-4b3e-9d2a-1c6a7b8d9e0f
e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
```

Expected header:

```text
X-NLP-Signature: 1SzBBHitBkiLaIz0cIjyvPrd_N0C-ErXS9ZELjiQOfk
```

#### Vector 4: POST /v1/services/home-assistant/stop, non-empty idempotency key

```text
X-NLP-Key-Id: nlp-test-1
X-NLP-Timestamp: 1763139400
X-NLP-Nonce: 5tQ2wR8mK4pL9sV3xZ7bCg
X-NLP-Request-Id: 9b2f6c1e-3a4d-4e5f-8a7b-1c2d3e4f5a6b
Idempotency-Key: 0f1e2d3c-4b5a-4968-8776-5a4b3c2d1e0f
```

Canonical string:

```text
POST
/v1/services/home-assistant/stop
nlp-test-1
1763139400
5tQ2wR8mK4pL9sV3xZ7bCg
9b2f6c1e-3a4d-4e5f-8a7b-1c2d3e4f5a6b
0f1e2d3c-4b5a-4968-8776-5a4b3c2d1e0f
e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
```

Expected header:

```text
X-NLP-Signature: E3oi_xyjOvcVWsdum3O2wDkVakHEiQvp-WLws3w9QHI
```

A signer that produces a different signature for any vector must not be used. Tests should also verify that adding a trailing LF, changing the key ID, or omitting/inserting the idempotency line changes the signature.

#### Negative vectors

These vectors must be rejected with `401 authentication_failed`; the agent must not look up the service, consume the nonce as accepted, or invoke an action. They use the same method, path, timestamp, nonce, request ID, empty idempotency value, and empty body as Vector 1. Only the stated input differs.

| ID | Difference from Vector 1 | Supplied `X-NLP-Signature` | Expected |
| --- | --- | --- | --- |
| N1 | Signature is computed over a canonical string whose key-ID line is `nlp-test-2`, while the request header remains `X-NLP-Key-Id: nlp-test-1` | `CLfEIMXGYY95LBHIIBK3KBr7sj61u8ueoqkjsx3BFNU` | Reject: signed key ID does not match the header |
| N2 | Signature is computed with the wrong test secret below; canonical fields are unchanged | `vzJTdmNwDyBxWzIz_q99ye4wOlztT6bIv5gXaoby-qI` | Reject: signature does not verify with the configured secret |
| N3 | Signature is computed over the correct canonical bytes plus one trailing LF; all request fields are unchanged | `lVxtKQ0XdfCIXdBRjrRn_2SHHDckDhtNDJJi_Bm411I` | Reject: canonical strings are not trimmed or normalized |

N1's signed key-ID line is:

```text
GET
/v1/host
nlp-test-2
1763139200
4pXr9c2K8mQz7sV1nB6tLw
550e8400-e29b-41d4-a716-446655440000

e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855
```

N2 uses the wrong, public test secret:

```text
base64url without padding: ICEiIyQlJicoKSorLC0uLzAxMjM0NTY3ODk6Ozw9Pj8
hex: 202122232425262728292a2b2c2d2e2f303132333435363738393a3b3c3d3e3f
```

N3 signs the exact Vector 1 canonical bytes with one additional LF appended to the final body-hash line. Do not strip that LF before verification; the canonical string has no trailing newline.

For N1, a verifier must compare the received `X-NLP-Key-Id` with the canonical key-ID field and select the configured key by that same ID. For N2, the wrong secret must produce a failed constant-time comparison. For N3, appending or removing a trailing LF must change verification. Any implementation that accepts one of these vectors fails the contract.

### 3.4 Key storage and rotation

- Store the HMAC secret in a file readable only by the agent user, or in a secret manager.
- Store the NuLaunchpad-side secret only in server-side extension settings; never expose it to the frontend, logs, or error messages. The current implementation uses a server-side password field and does not claim application-key encryption; encryption at rest must be verified before production.
- The agent supports at least two active key IDs so rotation can overlap; NuLaunchpad itself stores only one active key.
- Rotation procedure: pause controls, drain every operation created under the current key, add the new key to the agent, switch NuLaunchpad's active key, verify, then revoke the old key. The full procedure is §7.7.
- NuLaunchpad stores one active key at a time. It does not keep a retiring key or perform cross-key operation polling; the mandatory drain makes that unnecessary.
- Do not switch or revoke a key while any operation created under it is non-terminal. `unknown` is terminal but must be explicitly acknowledged.
- The agent may hold both the old and new key during the overlap window. The old key remains valid through the drain and verification steps and is revoked only after the new key is verified and the old-key operation set is terminal.
- Use one independent secret per agent deployment; never share a secret or key ID between agents.
- Never put credentials in query strings, URLs, catalog rows, browser storage, or audit messages.
- HMAC secrets must contain at least 256 bits of entropy. The secret file contains a base64url-encoded secret without a trailing newline; a newline in the file is a configuration error, not part of the secret. NuLaunchpad stores the same base64url text, decodes it once, and rejects whitespace or a different encoding.
- Key IDs match `^[a-z0-9][a-z0-9._-]{0,63}$`. Do not reuse a key ID for different secret material, and do not share one secret across key IDs. A key ID is only an identifier until the corresponding signature verifies.
- Key files and agent configuration files containing secret paths must be mode `0600`, owned by the agent user, and excluded from backups that are not encrypted.
- NuLaunchpad must not expose HMAC, client-certificate, or private-key settings with `frontend()` or include them in `ctx.config`.

### 3.5 Request validation and limits

These are implementation requirements, not conventions:

- Only the methods and paths listed in §4 are routed. Unsupported methods return `405 method_not_allowed`; unknown paths return `404 not_found`.
- Query strings, fragments, matrix parameters, trailing slashes, and percent-encoded path separators are rejected. The request target is matched literally against the configured route.
- Service IDs are decoded once and matched against `^[a-z0-9][a-z0-9-]{0,63}$`. Encoded slashes, `..`, NUL bytes, and path normalization changes are rejected before any lookup.
- Control and health request bodies must be zero bytes. A non-empty body is `400 invalid_request`; `Content-Type` may be absent or JSON, but no JSON document is read. Treating an ignored body as valid is forbidden.
- Request body limit is 8 KiB. Oversized requests return `413 payload_too_large` before allocation or parsing.
- Duplicate authentication, timestamp, nonce, request-ID, signature, or idempotency headers are rejected. Header names are matched case-insensitively; values are not trimmed. Header values containing control characters are rejected.
- Authentication values are parsed strictly: timestamp is decimal digits only, nonce is unpadded base64url, request ID and idempotency key are UUIDv4, and the signature is unpadded base64url. Reject overlong values and unknown optional headers that could be confused with signed headers.
- Total request headers are capped at 16 KiB. Reject requests with both `Transfer-Encoding` and `Content-Length`, and do not accept chunked bodies on these fixed, empty-body endpoints.
- The HTTP server enforces header/read timeouts and a bounded connection/worker limit. Slow or incomplete requests are closed; health and control work never uses an unbounded task per connection.
- Operation IDs match `^op_[A-Za-z0-9_-]{20,64}$` and are looked up exactly; percent-encoded or normalized IDs are rejected.
- The agent MUST NOT enable CORS, must not answer `OPTIONS` as an API operation, and must not accept cookies, Panel sessions, bearer tokens, or browser credentials.
- A source-IP allowlist is required for any deployment that is not bound to a host-only interface. A TCP connection from outside the allowlist is refused before TLS.
- Limits are enforced per key and source IP: at most 60 authenticated requests per minute and 10 authentication failures per minute. Health is additionally limited to one request per service per second. Control is limited to one in-flight operation per service and 10 accepted control operations per key per minute.
- Rate-limit and authentication-failure responses do not reveal whether a key ID or service ID exists. `429` responses include a bounded `Retry-After` header.
- Response bodies are JSON with `Cache-Control: no-store`; the agent never redirects a request.
- Any implementation that runs multiple agent workers must share nonce, idempotency, operation, and rate-limit state. A process-local map is not sufficient.
- If the nonce store is unavailable, fail closed with `503 unavailable`; do not accept a request whose replay status cannot be recorded.
- Nonce history must survive an agent restart for at least the timestamp window. If a deployment cannot persist nonce history, it must reject requests with timestamps before its process start until the window has passed; silently losing replay protection is forbidden.
- The agent must not execute an action if it cannot write the required audit record first. See §6.1.

### 3.6 Response request ID

Every response to a request with a syntactically valid `X-NLP-Request-Id` MUST include an `X-NLP-Request-Id` response header with exactly the same value. This applies to success and error responses, including `4xx` and `5xx`, and to JSON error envelopes: `error.request_id` MUST equal the header.

If the request ID is missing, malformed, duplicated, or contains control characters, the request is rejected before action dispatch; no response echo is required because there is no valid ID to echo. The client must treat a missing or mismatched response header as a protocol failure and must not use the response body or operation state.

The agent writes the header from its validated request context, not from an untrusted response payload. A client must reject a response with an absent, duplicated, or byte-different `X-NLP-Request-Id`, even if the JSON body contains a matching-looking ID. The value is not a secret and may be logged or displayed for support.

## 4. Agent API

All endpoints are under `/v1`. All requests are authenticated and signed. Request bodies are limited to 8 KiB; endpoint bodies are empty unless stated otherwise. Responses are JSON.

### 4.1 `GET /v1/host`

Returns agent identity and protocol information.

```json
{
  "api_version": "1.1",
  "signing_revision": 2,
  "agent_version": "1.0.0",
  "hostname": "home-server",
  "started_at": "2026-11-14T12:00:00Z",
  "capabilities": ["health.http", "health.systemd", "health.docker", "health.launchd", "control.systemd", "control.docker", "control.launchd"]
}
```

`api_version` is the agent API contract version, and `signing_revision` is `2` for the key-ID canonical form. A missing, lower, or unsupported combination is incompatible; NuLaunchpad must not fall back to the 1.0 canonical string. Capabilities describe compiled support, not configured services. NuLaunchpad must refuse to call an action that the agent does not advertise and the service does not allow.

### 4.2 `GET /v1/services`

Returns the configured allowlist. It must not return shell commands, unit contents, container labels, target URLs, or credentials. Health `message` values must be sanitized and must not embed a target URL, host credentials, or command output.

```json
{
  "services": [
    {
      "id": "jellyfin",
      "name": "Jellyfin",
      "kind": "http",
      "actions": ["health"],
      "state": "unknown",
      "last_health": null
    },
    {
      "id": "home-assistant",
      "name": "Home Assistant",
      "kind": "systemd",
      "actions": ["health", "start", "stop"],
      "state": "running",
      "last_health": {
        "state": "up",
        "http_status": null,
        "latency_ms": 8,
        "checked_at": "2026-11-14T12:34:56Z",
        "message": null
      }
    }
  ]
}
```

`actions` is a subset of `health`, `start`, and `stop`. No other action is valid. `kind` is one of `http`, `systemd`, `docker`, or `launchd`; the macOS launchd profile is defined in §4.6. The implemented macOS slice accepts `http` with `health` and `launchd` with `health`, `start`, and/or `stop`.

`state` is one of:

- `running`
- `starting`
- `stopping`
- `stopped`
- `unknown`
- `error`

For HTTP-only services, `state` may remain `unknown`; health is reported separately by a probe.

Provider state mapping is explicit; do not guess:

| Provider state | Service `state` |
| --- | --- |
| systemd `active` | `running` |
| systemd `activating`/`reloading` | `starting` |
| systemd `deactivating` | `stopping` |
| systemd `inactive` | `stopped` |
| systemd `failed` | `error` |
| Docker `running` | `running` |
| Docker `created`/`exited` | `stopped` |
| Docker `restarting` | `starting` |
| Docker `removing` | `stopping` |
| Docker `dead` | `error` |
| Docker `paused` | `unknown` |
| launchd `running` with `pid` | `running` |
| launchd `waiting` | `stopped` |
| launchd `not running`, last exit 0 or never exited | `stopped` |
| launchd `not running`, last exit non-zero or terminating signal | `error` |
| launchd `spawn scheduled`, `xpcproxy`, or `starting` | `starting` |
| launchd `exiting` | `stopping` |
| launchd `throttled` | `error` |
| launchd not found | `stopped` |
| unreadable/unsupported state | `unknown` |

A `paused` Docker container is degraded for health but control is refused (`409 state_conflict`) until an administrator resolves it; the contract has no unpause action. Any provider state not listed here maps to `unknown`, never to `running` or `stopped`.

### 4.3 `POST /v1/services/{id}/health`

Runs the configured health check for exactly that service. The body is empty.

Success: `200 OK`

```json
{
  "service_id": "jellyfin",
  "health": {
    "state": "up",
    "http_status": 200,
    "latency_ms": 18,
    "checked_at": "2026-11-14T12:35:10Z",
    "message": null
  }
}
```

Health states MUST use the same meaning as NuLaunchpad's Panel-host checks in [`health-status-contract.md`](health-status-contract.md):

- `up`: expected state or expected HTTP status.
- `degraded`: reachable but not the expected state/status.
- `down`: a confirmed failure, such as HTTP 5xx, connection refused, a stopped systemd unit that should be running, or a stopped Docker container that should be running.
- `unknown`: the agent could not make a trustworthy determination, including DNS failure, timeout, TLS/certificate failure, policy/configuration block, or an unsupported provider.

Do not classify a timeout, DNS failure, or TLS verification failure as `down`. A stopped unit/container is confirmed `down`; an unreachable endpoint is `unknown` unless the connection was actively refused or reset.

Provider-specific mapping:

| Observation | Health |
| --- | --- |
| systemd `active`, Docker `running` | `up` |
| systemd `inactive`/`failed`, Docker `exited`/`dead` | `down` |
| systemd `activating`/`deactivating`, Docker `created`/`restarting`/`paused`/`removing` | `degraded` |
| launchd `running` with no HTTP probe | `up` |
| launchd `starting`/`stopping` | `degraded` |
| launchd `stopped`/`error`/`throttled` | `down` |
| launchd state read/parse failure | `unknown` |
| state read/API/command failure | `unknown` |

HTTP mapping: with an expected status, exactly that status is `up`; without one, any 2xx is `up`. Another 2xx or a 1xx/3xx/4xx is `degraded`; 5xx is `down`; refused/reset is `down`; DNS, timeout, and TLS verification failure are `unknown`. A reachable response that does not match the configured expectation is never `up`.

For launchd, a `running` job with an HTTP probe uses the HTTP mapping above, not an automatic `up`; `starting`/`stopping` is `degraded`; `stopped`/`error`/`throttled` is `down`; and an unreadable state is `unknown`. See §4.6.

The service `state` in `GET /v1/services` is a control-state hint, not a substitute for a health probe. Its freshness is bounded by `last_health.checked_at` and the agent's own status collection.

Requirements:

- HTTP health targets are fixed in agent configuration. The request cannot supply a URL.
- HTTP/HTTPS only; no credentials in URLs; no redirects; response body discarded.
- Per-service timeout is configured, with a hard maximum of 5 seconds.
- The agent may use loopback/private targets because it is designed for local services. It must still reject cloud metadata addresses such as `169.254.169.254`, reject configuration with embedded credentials, resolve the configured hostname, and reject a link-local/metadata result before connecting. Resolve once per probe and connect to that resolved address to reduce DNS-rebinding risk.
- Reject a health target that points at the agent's own listener/management port, the Docker socket/API, or another control endpoint. Health is an application probe, not a recursive agent or container-control request.
- HTTP probes do not follow redirects, discard the response body, do not trust proxy environment variables, verify TLS when the target is HTTPS, and enforce both connect and total deadlines. A deadline, DNS failure, or TLS failure is `unknown`; a refused/reset connection is `down`.
- systemd health uses `systemctl is-active` against the configured unit; Docker health uses container status from the configured Docker endpoint. A command/API failure that prevents a state read is `unknown`; an explicit inactive/stopped result is `down`.
- Return `403 action_not_allowed` when `health` is not in the service's actions.
- Health probes are rate limited to at most one probe per service per second; excess requests receive `429`.
- `last_health` may be stale. It must carry `checked_at`; consumers must not present it as live without noting freshness.

NuLaunchpad caches health results for its configured TTL, bounds concurrent agent health requests, and respects `429`/`Retry-After`; it must not retry a health probe tightly or create a retry storm across many catalog entries.

### 4.4 `POST /v1/services/{id}/start` and `POST /v1/services/{id}/stop`

Starts or stops exactly the configured service. The request body is empty; the target is derived only from the configured service ID.

Required header:

```text
Idempotency-Key: <UUIDv4 generated by NuLaunchpad>
```

The header is required and non-empty for start/stop. It is included in the HMAC canonical string described in §3.2, so changing the key invalidates the signature. The agent validates the signature before using the key for idempotency lookup.

Success: `202 Accepted` for an accepted operation, or `200 OK` for a no-op when the service is already in the desired terminal state.

```json
{
  "operation": {
    "id": "op_01JABCDEFGHJKMNPQRSTVWXYZ12",
    "service_id": "home-assistant",
    "action": "start",
    "state": "queued",
    "accepted_at": "2026-11-14T12:36:00Z",
    "started_at": null,
    "finished_at": null,
    "error_code": null,
    "message": null
  }
}
```

Operation states:

- `queued`: accepted and waiting for execution.
- `running`: execution has started.
- `succeeded`: the agent observed the desired state.
- `failed`: a confirmed failure after acceptance, or an action definitively rejected by the target.
- `noop`: the service was already in the desired terminal state; no action was issued.
- `unknown`: the agent lost the ability to determine whether the action took effect. This is a terminal, indeterminate outcome, not a confirmed failure.

Allowed transitions:

```text
queued  -> running -> succeeded | failed | unknown
queued  -> noop | failed | unknown
noop     (terminal, never transitions)
succeeded | failed | unknown  (terminal, never transitions)
```

`202 Accepted` is returned when a new operation is queued or running. `200 OK` is returned for `noop`. A terminal `succeeded`, `failed`, or `unknown` operation may appear in a 202 body if it completes synchronously, but it must not be converted to another state later.

The agent must enforce these preconditions against a fresh state read:

| Current service state | `start` | `stop` |
| --- | --- | --- |
| `stopped` | allowed | `noop` |
| `running` | `noop` | allowed |
| `starting` | `409 state_conflict` | `409 state_conflict` |
| `stopping` | `409 state_conflict` | `409 state_conflict` |
| `error` | allowed after a successful state re-read | allowed after a successful state re-read |
| `unknown` | `409 state_conflict` | `409 state_conflict` |
| HTTP-only service | `403 action_not_allowed` | `403 action_not_allowed` |

If an `error` state cannot be re-read successfully, the agent returns `409 state_conflict` rather than guessing. If the re-read now yields `stopped` or `running`, apply that row; if it yields `starting` or `stopping`, return `409 state_conflict`.

Before dispatch, the worker re-reads the target. If the desired state is already present, record `noop` and do not issue the action. If the target is still transitional, wait within the operation deadline. If it remains transitional at the deadline, record `unknown` with `operation_timeout`; if the state cannot be read, record `unknown` with `state_unreadable`. Only record `failed` when the opposite state is confirmed or the action is definitively rejected; never issue a blind action.

Concurrency and recovery:

- At most one non-terminal operation may exist per service. A second distinct action/key receives `409 operation_in_progress`; a duplicate of the in-flight idempotency key returns the existing operation.
- Every operation has a hard execution deadline of 30 seconds. On timeout, terminate the child/API call, re-read the target state, and then record `succeeded` if the desired state is confirmed, `failed` if the opposite state is confirmed, or `unknown` with `operation_timeout` if it cannot be determined. Always release the service lock. An operation must not hold the lock indefinitely.
- A successful command exit is not enough: an operation may enter `succeeded` only after the agent observes the desired state (for example, systemd `active` for start and `inactive` for stop, or Docker `running`/`stopped`). Poll within the deadline; otherwise record `unknown` or `failed` according to the observed state.
- Persist the `queued` operation, idempotency claim, service lock, and accepted audit record before dispatch. If any of those cannot be made durable, do not dispatch; return `503 unavailable` and leave no operation that claims to have started.
- Transition the claimed operation from `queued` to `running` durably before invoking the target. If the process dies after that transition, recovery marks the operation `unknown`; it must never re-dispatch a `running` operation. Only a `queued` operation that has never dispatched may be resumed.
- On agent restart, an operation that was `running` must become `unknown` with `operation_interrupted` because the agent cannot prove the outcome. A `queued` operation may be resumed only after verifying no dispatch occurred and the service lock is still valid.
- On graceful shutdown, stop accepting new requests, wait up to the operation deadline for running actions to settle, then persist any remaining running operation as `unknown`. Do not silently abandon an in-flight action.
- `unknown` is not retried automatically. NuLaunchpad must surface the indeterminate outcome and require an explicit operator decision before issuing a new action/key.
- systemd actions run the configured unit through an argument-vector exec with an absolute `systemctl`, no shell, no TTY, and no interactive polkit prompt. Docker actions use the Docker API against the configured container. launchd actions use absolute `/bin/launchctl` with an argument vector, no shell, no `sudo`, and no legacy `launchctl load`; the provider-specific sequence and state requirements are in §4.6. No `restart`, `kill`, `exec`, `rm`, compose, or arbitrary command action exists.
- An action not listed for the service returns `403 action_not_allowed`.
- An unknown service ID returns `404 service_not_found` without revealing configuration.

Idempotency and concurrency requirements:

- The idempotency scope is `(X-NLP-Key-Id, Idempotency-Key)`. Claim it atomically with a unique constraint before dispatching any action. A concurrent duplicate must observe the same claim/operation, not create a second one.
- A repeated request with the same key, service, and action returns the original operation and HTTP outcome, even while the operation is in flight or after it completes. Concurrent duplicates must not execute the action twice.
- Reusing a key with a different service, action, or body returns `409 idempotency_conflict`.
- A request rejected before an operation is claimed (for example `400`, `403`, or `409 state_conflict`) does not consume the key; it may be retried after the caller resolves the precondition. Once an operation is claimed, the key is consumed even if the terminal state is `failed` or `unknown`.
- Persist the key mapping and the terminal response for at least 7 days. Store the raw key only if access to the operation store is protected; the audit log records only its SHA-256 hash.
- NuLaunchpad retries network timeouts only with the same key, for at most 5 minutes, and never after an operation is terminal or `unknown`. It never creates a new key for a retry.
- During key rotation, NuLaunchpad must not retry an operation with a new `X-NLP-Key-Id`; operations and idempotency records are scoped to the key that created them. Rotation drains all non-terminal operations with the old key before switching (§7.7); old-key polling happens only during that drain and never after the switch.

### 4.5 `GET /v1/operations/{id}`

Returns the current operation. Operation IDs must contain at least 128 bits of randomness and must not be sequential, derived from a service ID, or reusable after retention. The endpoint is scoped to operations created by the authenticated key; an operation ID is not an authorization token.

```json
{
  "operation": {
    "id": "op_01JABCDEFGHJKMNPQRSTVWXYZ12",
    "service_id": "home-assistant",
    "action": "start",
    "state": "succeeded",
    "accepted_at": "2026-11-14T12:36:00Z",
    "started_at": "2026-11-14T12:36:01Z",
    "finished_at": "2026-11-14T12:36:04Z",
    "error_code": null,
    "message": null
  }
}
```

`failed` and `unknown` operations must carry a stable, sanitized `error_code` such as `operation_timeout`, `operation_interrupted`, `target_unavailable`, `state_unreadable`, or `command_failed`. `succeeded` and `noop` operations carry `null`. NuLaunchpad-local terminal rows use `dispatch_lease_expired` for a request that was never sent and `dispatch_outcome_unknown` for a possibly-dispatched request whose recovery deadline expired; these codes are not emitted by the agent. `message` is user-safe and must not contain a target URL, unit, container, command, or credentials.

Operations and idempotency records are retained for at least 7 days. After retention, return `404 operation_not_found` for an operation lookup; a repeated action with an expired idempotency key is treated as a new request, so NuLaunchpad must never retry a control action after its five-minute retry window.

### 4.6 macOS launchd provider

The first macOS profile uses per-user LaunchAgents in the `gui/<uid>` domain. The agent and every controllable macOS service run as the same logged-in service user; root, system LaunchDaemons, and privileged helpers are outside this profile. The domain is derived from the agent process UID and is not configurable.

#### State mapping

Read state with:

```text
/bin/launchctl print gui/<uid>/<label>
```

Exit 0 means the job is loaded. The text `Could not find service` means it is not loaded. Parse only the known `state`, `pid`, `last exit code`, and `last terminating signal` lines. A missing, contradictory, or unrecognized state line is `unknown`; never infer `running` from a PID that was not returned with `state = running`.

| `launchctl print` observation | Service `state` | Health with no HTTP probe |
| --- | --- | --- |
| exit 0, `state = running`, `pid` present | `running` | `up` |
| exit 0, `state = waiting` | `stopped` | `down` |
| exit 0, `state = not running`, last exit 0 or `(never exited)` | `stopped` | `down` |
| exit 0, `state = not running`, last exit non-zero or terminating signal | `error` | `down` |
| exit 0, `state = spawn scheduled`, `xpcproxy`, or `starting` | `starting` | `degraded` |
| exit 0, `state = exiting` | `stopping` | `degraded` |
| exit 0, `state = throttled` | `error` | `down` |
| exit non-zero with `Could not find service` | `stopped` | `down` |
| any other read/parse/permission failure | `unknown` | `unknown` |

A loaded idle job and an unloaded job both map to public state `stopped`, but control must retain the loaded boolean: an unloaded job needs `bootstrap`, while an idle loaded job needs only `kickstart`.

`waiting` and `throttled` are retained as defensive mappings for older macOS releases. Targeted jobs on macOS 27.2 produced `not running` or `spawn scheduled`, never either state; no fixture is fabricated for them. If a supported target emits one of these state strings, map it as specified above. If the output is unrecognized or contradictory, return `unknown` rather than inferring either state from `not running` or `spawn scheduled`. Older-OS support remains unverified until a real capture is added.

#### Health

For a `running` job with an HTTP readiness probe, the HTTP result is authoritative and follows the normal mapping: expected status is `up`; another reachable status is `degraded`; 5xx, connection refused/reset, an empty reply, or a send failure after connecting is `down`; timeout, DNS failure, TLS verification failure, or another unclassified transport failure is `unknown`. A `running` job with no probe is `up`.

A `starting` or `stopping` job is `degraded` because it is in a known transition. A `stopped`, `error`, or `throttled` job is `down`. A state read or parse failure is `unknown`. Do not turn a model-loading startup into `degraded` merely because the process is running; a refused readiness socket is `down`, while an unverifiable probe is `unknown`.

#### Start and stop

The service target is the configured label and plist. No request value may supply either. Use an absolute `/bin/launchctl` with an argument vector, never a shell, `sudo`, a PATH lookup, or legacy `launchctl load`.

Start:

1. Re-read state. `running` is `noop`; `starting`/`stopping` is `409 state_conflict`; `unknown` is `409 state_conflict`. A loaded `stopped` or successfully re-read `error` job may be kicked.
2. If unloaded, run `launchctl bootstrap gui/<uid> <plist>` and then `launchctl kickstart gui/<uid>/<label>`.
3. If loaded and stopped or error, run `launchctl kickstart gui/<uid>/<label>` without bootstrapping again.
4. Treat `launchctl` exit 0 as dispatch only. Re-read state within the 30-second operation deadline; `succeeded` requires observed `running` (and readiness when configured), otherwise use `failed` or `unknown` according to the state/health rules. Re-read after an exit-0 `bootstrap` to handle an already-loaded race; never blindly repeat it.

Stop:

1. Re-read state. Unloaded, stopped, or `waiting` is `noop`; `running` or successfully re-read `error` may be unloaded; `starting`/`stopping` is `409 state_conflict`; `unknown` is `409 state_conflict`.
2. Run `launchctl bootout gui/<uid>/<label>`. `bootout` removes the job from the domain and sends `SIGTERM`; `KeepAlive` cannot restart an unloaded job.
3. `succeeded` requires observed unloaded/stopped and no matching live process. If the job remains loaded or running after `ExitTimeOut` and the operation deadline, record `unknown`; do not use an out-of-band `kill` or `sudo`.

The plist's `ExitTimeOut` must be 20–25 seconds and below the 30-second operation deadline. A service that needs longer to unload must be adjusted deliberately at the contract level; do not hide a longer grace period in the plist.

#### Configuration and limits

- A controllable launchd service must use `kind = "launchd"` and have an exact `label` and `plist`.
- Health reads use the configured `label` for `launchctl print`; they validate the label shape and absolute plist path but do not read the plist. Before every control action, `plist` must resolve directly under `~/Library/LaunchAgents`, be a regular file, be owned by the agent user, not be group/world writable, and contain the same `Label`. Reject symlinks, paths outside that directory, duplicate labels, and the agent's own label or plist. The plist is revalidated by the dispatch worker immediately before launchctl.
- `label` and `plist` are local configuration only. They are never returned by the API and never accepted from request data.
- The agent never writes or rewrites a plist, never chooses a target from a request, and never falls back to another label or path.
- `launchctl print` output is not a stable machine API. Fixtures must cover the supported macOS versions; unrecognized output fails closed to `unknown`, not `stopped` or `running`.
- The agent must reject a launchd health target that points at its own listener or management port.

## 5. Allowlist configuration

The allowlist is local agent configuration, owned by the host administrator. NuLaunchpad cannot create, edit, or widen it over the network.

Illustrative TOML:

```toml
listen = "10.20.0.5:9443"
require_mtls = true
tls_cert_file = "/etc/nulaunchpad/agent.crt"
tls_key_file = "/etc/nulaunchpad/agent.key"
client_ca_file = "/etc/nulaunchpad/client-ca.crt"
audit_file = "/var/log/nulaunchpad/agent-audit.jsonl"
operation_file = "/var/lib/nulaunchpad/operations.json"

[[keys]]
id = "nlp-prod-1"
secret_file = "/etc/nulaunchpad/keys/nlp-prod-1"

[[services]]
id = "jellyfin"
name = "Jellyfin"
kind = "http"
actions = ["health"]

[services.health]
url = "http://127.0.0.1:8096/health"
expected_status = 200
timeout_ms = 3000

[[services]]
id = "home-assistant"
name = "Home Assistant"
kind = "systemd"
unit = "home-assistant.service"
actions = ["health", "start", "stop"]

[[services]]
id = "paperless"
name = "Paperless-ngx"
kind = "docker"
container = "paperless"
actions = ["health", "start", "stop"]

[[services]]
id = "llm"
name = "Local LLM"
kind = "launchd"
label = "com.nulaunchpad.llm"
plist = "/Users/REPLACE_ME/Library/LaunchAgents/com.nulaunchpad.llm.plist"
actions = ["health", "start", "stop"]

[services.health]
mode = "http"
url = "http://127.0.0.1:9931/health"
expected_status = 200
timeout_ms = 3000
```

Configuration requirements:

- Service IDs match `^[a-z0-9][a-z0-9-]{0,63}$` and are unique. There are no wildcards, globs, or IDs resolved from request data.
- `actions` contains only `health`, `start`, and `stop`; the list is explicit per service. A control action must never be inferred from the service kind.
- A service with `start` or `stop` must use a supported controllable kind (`systemd`, `docker`, or `launchd`). HTTP-only entries cannot be started or stopped.
- systemd targets are exact, full system-unit names ending in `.service`. User units, templates, paths, and shell syntax are unsupported. Validate the unit exists at startup; invoke an absolute `systemctl` path with an argument vector, never a shell or a PATH lookup.
- Docker targets are exact container names or full container IDs. Name prefixes and ambiguous matches are rejected; resolve and verify uniqueness at startup. Prefer pinning the resolved full container ID and failing closed if a configured name later resolves to a different ID; do not use image names, compose projects, labels, or name prefixes as targets. Use the configured local Docker socket/endpoint only.
- launchd targets are exact labels and plists. The plist must be a regular, non-symlink file under the service user's `~/Library/LaunchAgents`, owned by that user, not group/world writable, and its `Label` must equal the configured label. Reject duplicate labels, the agent's own label/plist, and any path outside that directory. The `gui/<uid>` domain is derived from the process UID; it is never configured or supplied by a request. The agent must not write or rewrite plists.
- If a configured systemd unit or pinned Docker container cannot be resolved at dispatch, fail closed with `503 unavailable` or an operation `failed`/`target_unavailable`; never fall back to a name lookup, wildcard, or nearby container.
- Request data supplies only the service ID and action. It must never provide unit names, container IDs, Docker options, environment variables, command arguments, or health URLs.
- `unit`, `container`, `label`, and `plist` are exact configured targets. Requests can never supply them, and the API never returns them. For launchd, labels and plists are local-only configuration and are excluded from discovery, health, errors, and audit messages.
- The agent validates the full configuration at startup, including duplicate IDs, target existence where possible, action/kind compatibility, URL schemes, and file permissions. Invalid configuration fails closed: no listener, no partial allowlist.
- Reloading configuration requires an explicit agent restart or a deliberate `SIGHUP` reload that revalidates the entire file atomically. There is no remote config-write endpoint. In-flight operations are not retroactively changed by a reload; new requests use the new configuration.
- The configuration file is mode `0600`, owned by the agent user, and contains no inline secrets beyond secret-file paths. On Linux, the agent runs as a dedicated user with only the systemd/Docker permissions it needs; do not run it as root when a restricted socket proxy or rootless Docker is available. On macOS, the agent runs as the logged-in service user in `gui/<uid>`; it never runs as root and never uses a system LaunchDaemon or privileged helper.
- Maximum allowlist size is 100 services; maximum health timeout is 5000 ms; at most one non-terminal operation per service; accepted control operations are also constrained by §3.5.
- Docker socket access is effectively root-equivalent. Prefer rootless Docker, a restricted socket proxy, or systemd units where possible. This warning belongs in the agent's own documentation.

## 6. Audit behavior

Audit is required on both sides. Neither side may log secrets, full signature values, or response bodies.

### 6.1 Agent audit log

Append-only JSON Lines, opened with `O_APPEND | O_CREAT | O_NOFOLLOW`, owned by the agent user, and mode `0600`. The parent directory is mode `0700` and must not be writable by other users:

```json
{"ts":"2026-11-14T12:36:00Z","event":"control","request_id":"...","key_id":"nlp-prod-1","source_ip":"10.20.0.10","service_id":"home-assistant","action":"start","result":"accepted","operation_id":"op_01JABCDEFGHJKMNPQRSTVWXYZ12","operation_state":"queued","idempotency_key_sha256":"...","duration_ms":3}
```

Required fields:

- timestamp;
- event: `health`, `control`, `auth_failure`, `rate_limit`, `config_reload`, or `startup`;
- request ID;
- key ID;
- source IP;
- service ID and action when applicable;
- result and error code; `result` is one of `accepted`, `succeeded`, `failed`, `noop`, `unknown`, `denied`, or `rate_limited`;
- operation ID and operation state when applicable;
- duration;
- hashed idempotency key when the request carried one; never the raw key if it contains sensitive correlation data.

Requirements:

- Log every authenticated control request and every denied action.
- Log authentication failures, rate limiting, replay attempts, and idempotency conflicts with the reason, but never the attempted signature, secret, or raw authorization headers.
- Write an `accepted` record before dispatch and a terminal `succeeded`, `failed`, `noop`, or `unknown` record when the operation settles. Include the operation state and error code.
- If the terminal audit record cannot be written, keep the durable operation state and alert; do not rewrite the accepted record as if the action never happened.
- A control request MUST NOT execute if the pre-dispatch audit record cannot be appended and flushed. Return `503 unavailable` instead; audit failure is fail-closed, not best-effort.
- Health probes may be logged at a lower verbosity, but must be traceable by request ID when sampled. A health audit failure must not turn a successful probe into a control-plane success claim.
- Logs are append-only from the agent's perspective and retained for at least 90 days by default. Flush control records with `fsync` before acknowledging. Rotation must not rewrite history.
- Append-only mode limits accidental corruption; it is not tamper-proof against the host administrator. For higher assurance, ship records off-host promptly or add a hash chain/remote syslog sink; document which control is in use.
- The agent exposes no audit-read API. Host administrators read the file or ship it to their own logging system.

### 6.2 NuLaunchpad audit record

For every agent start/stop request, NuLaunchpad writes an extension-owned audit row before and after the call. The migration adds this table:

```text
ext_nulaunchpad_agent_actions
- id                     internal primary key
- public_id              unguessable unique ID used by the browser status route
- user_id
- catalog_service_id
- agent_service_id
- action                 start | stop
- agent_key_id           key ID used for the request; not secret
- idempotency_key
- request_id
- claim_token            random token for the current dispatcher; internal only
- claim_expires_at       database UTC timestamp for the dispatch lease
- dispatch_started_at    nullable; set immediately before the first agent call
- agent_operation_id     nullable until the agent responds; never exposed to the browser
- state                  requested | accepted | succeeded | failed | noop | unknown
- http_status
- error_code
- acknowledged_at        nullable; only for a terminal unknown
- acknowledged_by        nullable Panel user ID
- created_at
- updated_at
- finished_at            nullable; set when the row becomes terminal
```

Rules:

- The audit row records the Panel user, catalog entry, and `agent_key_id` that authorized the action.
- `claim_token` and `claim_expires_at` are the dispatcher lease. A worker may set `dispatch_started_at`, call the agent, or persist a response only while it still owns an unexpired claim. The token is internal and is never exposed to the browser or logs.
- `requested` rows may be recovered after lease expiry. A row with `dispatch_started_at = null` never reached the agent and is failed locally; a row with `dispatch_started_at` set is potentially dispatched and must be resumed with the same key/request ID, never replaced with a new operation.
- `acknowledged_at` and `acknowledged_by` may be set only for a terminal `unknown` operation, by a root admin through a separate local acknowledgement action. It records an explicit operator decision; it does not call the agent, is allowed while controls are paused, never turns the operation into success or failure, and never permits an automatic retry.
- The agent secret, signature, and raw authorization headers are never stored. Recording the key ID is required so a rotation drain can prove no non-terminal operation remains under the old key.
- Health requests are not written as control audit rows; they are cached health results only.
- Failures to reach the agent are recorded with a sanitized error code and the request ID.
- The browser status route uses `public_id`; `agent_operation_id` is internal-only.
- Retention defaults to 90 days and must be documented in the admin UI.
- Enforce a unique constraint on `idempotency_key` (and, where applicable, `(agent_service_id, request_id)`). Create the `requested` row in the same transaction that claims the action; if the row cannot be committed, do not call the agent.
- Persist every agent response transition, including `unknown`; never collapse an indeterminate result into `failed` or `succeeded`.
- If the backend cannot persist the terminal state after the agent responds, keep the operation ID and retry persistence; surface an indeterminate status rather than claiming success.

## 7. How NuLaunchpad calls the agent

### 7.1 Settings

The following extension settings are stored server-side:

| Setting | Secret | Purpose |
| --- | --- | --- |
| `agent_enabled` | no | Master switch; disables all agent calls |
| `agent_control_enabled` | no | Start/stop control switch; default `false`. Health and operation polling remain available when false |
| `agent_base_url` | no | Private HTTPS origin, no path or credentials |
| `agent_key_id` | no | Active HMAC key ID |
| `agent_key_secret` | server-side | HMAC secret; masked in the UI and never in frontend config. Encryption at rest is not claimed for the current implementation |
| `agent_ca_certificate` | no | CA used to verify the agent |
| `agent_public_key_pin` | no | Optional SPKI SHA-256 pin; exactly 64 lowercase hex characters; empty disables |
| `agent_client_certificate` | yes | Optional mTLS client certificate |
| `agent_client_key` | yes | Optional mTLS client key |
| `agent_timeout_ms` | no | Connect/read timeout, default 5000 ms; allowed range 1000–10000 ms |
| `agent_control_lease_ms` | no | Dispatch lease for a `requested` control row, default 15000 ms; allowed range 10000–30000 ms and must be at least `agent_timeout_ms + 2000` |
| `agent_max_response_bytes` | no | Maximum JSON response size, default 64 KiB |

The base URL is validated as HTTPS, has no credentials/query/fragment/path, and resolves only through the administrator's configured infrastructure. A user-supplied URL is never accepted. In the current implementation, `agent_key_secret` is a server-side password field and is never exposed to the client bundle, logs, or error messages; application-key encryption at rest is not claimed and must be verified before production. Client certificate/key fields belong to the deferred mTLS work. `agent_public_key_pin` is exactly 64 lowercase hexadecimal characters (32 bytes), with no prefix, base64, colons or whitespace; empty disables pinning. The cURL transport converts it once to `sha256//` followed by standard base64. A malformed CA, certificate, key, pin, or key ID fails settings validation rather than disabling verification. The control lease is measured with database UTC time, and a lease shorter than `agent_timeout_ms + 2000`, or outside its allowed range, fails validation rather than creating an unrecoverable claim.

### 7.2 Admin discovery and catalog mapping

The root-admin-only route `POST /api/admin/extensions/nulaunchpad/agent/discover` calls both:

```text
GET {agent_base_url}/v1/host
GET {agent_base_url}/v1/services
```

Discovery must verify `api_version` is `1.1` or later, `signing_revision` is exactly `2`, TLS, signature, and the configured agent identity before showing results. A 1.0 agent or a response without `signing_revision: 2` is unsupported and must not be called. Discovery responses are cached only in server-side settings or a server-side catalog; they are never trusted from browser input.

The admin selects an allowlisted agent service and stores only:

- the NuLaunchpad catalog row;
- the stable `agent_service_id`;
- label, icon, group, and sort order.

`agent_service_id` must be unique across the catalog; a duplicate mapping fails validation. The service ID is an opaque identifier, not a URL, unit, container, or command. The admin cannot type a target URL, unit, container, or command into the catalog. Agent-provided actions are displayed for reference but NuLaunchpad rechecks the action against its own policy and the agent response. Removing an agent service from the allowlist disables the catalog entry; it must not cause NuLaunchpad to guess a replacement.

### 7.3 Health flow

NuLaunchpad's backend:

1. Reads visible, enabled agent-backed catalog entries.
2. Calls `POST /v1/services/{agent_service_id}/health` with a signed request.
3. Reuses the existing health cache and timeout policy; it never retries a health probe more than once per cache window.
4. Normalizes the agent's result through the same health mapping as Panel-host checks, preserving `unknown` versus `down`.
5. Returns the health result through the client health endpoint merged with the signed agent snapshot.
6. Returns `unknown` with a sanitized message if the agent is unreachable, returns an invalid/oversized response, or cannot be authenticated; it must not pretend the service is down.

The browser never receives the agent response verbatim and never sees the agent URL, key ID, target URL, unit, or container. `last_health` is displayed with its `checked_at` age; a stale result is not presented as live. Browser-facing health responses are `Cache-Control: no-store`.

### 7.4 Control flow

Browser-facing route:

```text
POST /api/client/extensions/nulaunchpad/services/{catalog_id}/action
Content-Type: application/json

{"action":"start"}
```

A status route returns the sanitized operation without proxying the agent response:

```text
GET /api/client/extensions/nulaunchpad/operations/{local_operation_id}
```

`local_operation_id` is the audit row's unguessable `public_id`, not its internal primary key and not the agent's operation ID. The route still authorizes the Panel user against that row and returns `404` for another user's operation; secrecy is not a substitute for authorization. It must not expose the agent operation ID, request signature, idempotency key, claim token, dispatch lease, target, unit, or container.

The backend must:

1. Authenticate the Panel user and enforce same-origin/CSRF protection for the mutation.
2. Resolve the catalog row and confirm it is agent-backed.
3. Authorize the action. **The first contract implementation is root-admin-only**, and both `agent_enabled` and `agent_control_enabled` must be true. A later allowlist setting may extend control to named users, but it must remain a server-side decision. A disabled control switch returns `403 control_disabled`, not an agent call.
4. Accept only `start` or `stop` in the JSON body; reject extra fields, unknown actions, and bodies over 1 KiB.
5. **Recover expired claims before deduplication.** In the same transaction, inspect active or expired rows for `(user_id, catalog_service_id)`:
   - a `requested` row whose `created_at + 60 seconds <= now`: the absolute deadline overrides any renewed lease. If `dispatch_started_at IS NULL`, mark it `failed` with `dispatch_lease_expired`; otherwise mark it `unknown` with `dispatch_outcome_unknown`. Set `finished_at`, clear the claim, and make it terminal. An `unknown` requires explicit operator acknowledgement before retrying that operation;
   - an `accepted` operation, or a `requested` row whose unexpired claim is before the deadline: return the existing operation; do not create another;
   - an expired `requested` row with `dispatch_started_at IS NULL`: mark it `failed` with `dispatch_lease_expired`, set `finished_at`, clear the claim, and continue; it never reached the agent, so a new operation may use a new idempotency key;
   - an expired `requested` row with `dispatch_started_at` set and before the deadline: reclaim the same row with a new `claim_token`/`claim_expires_at`, perform one same-key recovery attempt after the claim commits, and return the existing operation; never create a new operation.
   A null or malformed lease is treated as expired. Claim and recovery state transitions are atomic, but no database lock is held across the agent call.
6. Deduplicate active control requests per `(user_id, catalog_service_id)`: return the existing operation instead of starting a second one. Active means `accepted` or `requested` with an unexpired claim; terminal `failed` and `unknown` rows do not block deduplication. The browser must not supply or influence the agent idempotency key.
7. Generate a UUIDv4 idempotency key, request ID, and random claim token, then persist them with `claim_expires_at = database now + agent_control_lease_ms` in the `requested` audit row before calling the agent. If the audit write cannot be committed, do not call the agent. Do not generate a new key, request ID, or claim when resuming a row that already has them.
8. Before the first agent call, atomically set `dispatch_started_at = database now` only if the row's `claim_token` matches and `claim_expires_at > database now`. Call `POST {agent_base_url}/v1/services/{agent_service_id}/start|stop` with the HMAC headers. The idempotency key is included in the signed canonical string as well as the `Idempotency-Key` header. Persist the response only while the same claim is still valid; a stale worker must discard it and let same-key recovery resume. Store the agent operation ID, and return `202` with a sanitized operation object for an accepted operation; preserve the agent's `200 noop` as a no-op rather than reporting a started action. If the backend crashes after dispatch but before storing the operation ID, recovery must re-send the same request with the persisted idempotency key/request ID, not create a new action. The backend must poll `GET /v1/operations/{id}` to a terminal state (or a bounded 60-second UI window) or expose a backend operation-status route; it must not leave `queued` as the final visible state.
9. On a transport timeout, a 5xx, or a malformed/incomplete response after dispatch, retry once with the same idempotency key and bounded backoff. If the retry is still ambiguous, return an `operation_unknown` status with the request ID; never issue a second action with a new key because the first response was lost. A same-key retry is safe because the agent returns the original operation rather than executing again.
10. Treat agent `unknown` operations as indeterminate: persist and display them as unknown, do not automatically retry, and require an explicit operator decision before a new key is issued.

The browser-facing response must not include the agent's base URL, key ID, signature, or internal target, and must be `Cache-Control: no-store`. Errors map to:

- `403` for a Panel user who lacks control permission, or `403 control_disabled` when the agent/control switch is off. An agent `403` is a backend mapping/configuration failure, not user authorization;
- `404` for an unknown local catalog row or local operation;
- `409` for `state_conflict`, `operation_in_progress`, or `idempotency_conflict`;
- `429` for agent rate limiting;
- `502/503` for an unreachable or invalid agent before any action could have been dispatched, with a request ID for support. Agent `400`, `401`, `403`, and `404` responses are sanitized backend mapping/configuration failures, not passed through as browser permission or resource errors;
- `504 operation_unknown` when the agent may have acted but no dependable outcome was received. This is not reported as success or failure. Use this for an ambiguous post-dispatch failure even if the agent returned a 5xx or malformed body.

#### 7.4.1 Dispatch lease, timeout, and recovery

Every `requested` control row has a dispatch lease. The lease prevents a crashed worker from owning a control forever, while still making the distinction between “never sent” and “may have reached the agent.”

- The lease is `agent_control_lease_ms`, default **15,000 ms**, allowed **10,000–30,000 ms**, and must be at least `agent_timeout_ms + 2,000 ms`.
- The lease starts when the `requested` row is committed and ends at `claim_expires_at`, using database UTC time. A random `claim_token` is stored on the row; only the current token may set `dispatch_started_at`, call the agent, or persist a response.
- `dispatch_started_at` is set atomically immediately before the first agent call, and is never reset. If it is null, the request never reached the agent and may be failed locally. If it is set, the request is potentially dispatched and may only be recovered with the same key, request ID, and idempotency key.
- The agent request itself remains bounded by `agent_timeout_ms`. The absolute recovery deadline is **60 seconds from `created_at`** and overrides any renewed recovery lease. Recovery is lazy, not a 5-second daemon: it runs before each new control request and on every operation status request. The local Panel has no persistent queue worker, so a new request or status poll settles an expired row; a new control request must not depend on a background timer.
- The delayed recovery job is dispatched on the Panel's configured queue and is idempotent: it reuses the existing operation row and never creates a new idempotency key. The production Panel must run a persistent worker for that queue. If the worker is absent or late, the next status or control request performs the same recovery; absence of the job must not leave a row non-terminal forever.

Recovery is deterministic:

1. **Expired, never dispatched** (`dispatch_started_at IS NULL`): atomically mark the row `failed` with `dispatch_lease_expired`, finish it, and clear the claim. No agent call is made. The row is terminal and no longer participates in deduplication; the next control may create a new operation with a new idempotency key.
2. **Expired, possibly dispatched** (`dispatch_started_at` set, before the 60-second deadline): transactionally reclaim the same row with a new `claim_token` and `claim_expires_at`, then release the lock and retry the original request with the same key, request ID, and idempotency key. If the agent returns the original operation, store it and transition to `accepted`; do not create a second operation. If the retry is ambiguous, keep the row recoverable until the deadline. Never hold a row lock during the agent call.
3. **Deadline reached**: mark the row `unknown` with `dispatch_outcome_unknown`, finish it, clear the claim, and stop automatic recovery. This is terminal; it never becomes a success or failure. An operator must acknowledge it explicitly before retrying that operation, and no recovery may issue a new idempotency key.

Deduplication considers only `accepted` operations and `requested` rows with an unexpired claim. An expired row is recovered rather than returned as a permanent active operation. Therefore a never-dispatched row blocks a future control for at most one lease plus the next recovery trigger; a new control performs recovery before deduplication, so it does not wait for a timer. A possibly-dispatched row is terminal at the first recovery pass at or after the 60-second deadline. Recovery is lazy on control and status requests; the current local Panel has no delayed job. There is no 5-second latency guarantee. A stale worker that loses its claim must discard its result; its same-key retry is safe because the agent returns the existing operation rather than executing twice.

Failure is visible as `failed` with `dispatch_lease_expired` for a request that was never sent. Ambiguous recovery is visible as `unknown` with `dispatch_outcome_unknown`; the browser shows a sanitized indeterminate message, not a successful start/stop. A new control after `unknown` is a new action, not a retry: it must use a new idempotency key, and the UI must warn that the earlier outcome is unresolved. Recovery attempts are bounded same-key retries; they do not relax the once-only retry rule for the immediate post-dispatch path.

### 7.5 Browser and agent isolation

- The agent must not enable CORS.
- The agent does not accept cookies or Panel sessions.
- NuLaunchpad must not proxy arbitrary paths, methods, query strings, or headers to the agent.
- The agent must reject requests from anything other than the expected HMAC key, and optionally the expected mTLS client certificate and source IP.
- No frontend code path may construct an agent URL.

### 7.6 Agent client implementation requirements

- Use a dedicated server-side HTTP client. Disable redirects, cookie jars, automatic retries, and all proxy environment variables.
- Verify TLS against the configured CA or system trust store and enforce the optional SPKI pin. Never expose an “ignore certificate errors” setting.
- Sign the exact method, target, body bytes, and headers defined in §3.2. Do not rebuild the request after signing or let an HTTP library rewrite the body.
- Enforce connect and total deadlines; cap the response at `agent_max_response_bytes`; require `application/json`; validate the response schema and `request_id` before using it. Require one `X-NLP-Request-Id` response header exactly equal to the request's ID; reject a missing, duplicated, or mismatched header even when the body looks valid.
- Do not log the HMAC secret, signature, idempotency key, client private key, full response body, target URL, unit, or container.
- Treat any non-2xx response as a typed failure. Do not convert `401`, `403`, `404`, `409`, `429`, `5xx`, or `unknown` into a successful operation.
- Use a bounded circuit breaker per agent: after repeated connection/authentication failures, stop sending health probes and return `unknown`; control fails closed with a request ID. Do not hammer a failing agent.
- Poll operations with bounded backoff. Stop at a terminal state, on `unknown`, or at the configured UI deadline; never poll forever.
- **Never send a control request from the browser, and never expose agent request/response headers to the browser.**

### 7.7 Key rotation procedure

NuLaunchpad uses one active key and a mandatory control drain. It intentionally does not implement a retiring key or cross-key operation polling: after a successful rotation, no operation under the old key should still need lookup.

1. **Pause controls.** Set `agent_control_enabled=false`. The action route must enforce this server-side before any agent call. Health checks and operation-status polling remain enabled. Keep `agent_enabled=true` during the drain; disabling the master switch would stop the polling needed to finish it. If the agent is already disabled with unresolved operations, resolve them before starting rotation.
2. **Drain the current key.** Query the local audit table for rows with `agent_key_id` equal to the current key that are still non-terminal (`requested` or `accepted`). Do not infer drain from elapsed time or from a lack of recent UI activity. Run the §7.4.1 recovery path before treating any `requested` row as blocking.
   - Poll `GET /v1/operations/{id}` while the old key is still configured.
   - If a `requested` row never reached the agent (`dispatch_started_at IS NULL`), lease expiry lets it be marked failed locally. If `dispatch_started_at` is set, it is potentially dispatched: recover it with its persisted idempotency key and request ID; never create a replacement operation with a new key.
   - If an operation cannot be reconciled, leave controls paused and do not rotate; at the 60-second recovery deadline it becomes terminal `unknown` with `dispatch_outcome_unknown` and requires acknowledgement.
   - `unknown` is terminal, but record explicit operator acknowledgement before rotating; do not retry it automatically.
   - The control switch check and the local audit claim must be atomic. The pause and claim serialize on the control-settings row: either the claim commits first (and is included in the drain) or it observes the paused value and is rejected; no uncommitted claim may call the agent after the pause commits.
3. **Confirm quiescence.** Wait until every audit row for the current key is `succeeded`, `failed`, `noop`, or acknowledged `unknown`, and no non-terminal row is awaiting an agent operation ID. Recheck after at least 30 seconds (the operation deadline) and require that no new operation appeared before continuing; this wait may extend to the 60-second recovery deadline, and the 30-second recheck is not permission to rotate while a row remains. The admin UI must show the drain state and block the key-change action while any non-terminal row remains; this check must be server-side, not a client-side calculation.
4. **Install the new key.** Add the new key to the agent as active and keep the old key configured. Reload or restart the agent only through the validated configuration path in §5; the two keys must use independent secrets.
5. **Switch NuLaunchpad.** With controls still paused, change `agent_key_id` and `agent_key_secret` to the new key. Verify `GET /v1/host` and at least one health probe with the new key. If verification fails, revert to the old key and leave controls paused.
6. **Resume controls.** Set `agent_control_enabled=true` only after the new key is verified. New control operations use the new key.
7. **Revoke the old key.** Remove the old key from the agent after confirming that no old-key operation is non-terminal and that NuLaunchpad no longer uses it. Keep the local audit rows for their normal 90-day retention; terminal agent operation records expire after 7 days.

If the process is interrupted between steps, leave `agent_control_enabled=false` and revert to a known-good key before resuming. Never rotate keys by deleting the old key first, and never retry an old operation with the new key.

## 8. Errors

Agent error envelope:

```json
{
  "error": {
    "code": "action_not_allowed",
    "message": "This service does not allow start.",
    "request_id": "..."
  }
}
```

| HTTP | Code | Meaning |
| --- | --- | --- |
| 400 | `invalid_request` | Malformed path/header/idempotency key, missing required idempotency header, or non-empty body |
| 401 | `authentication_failed` | Missing/invalid signature, timestamp, nonce, key, or client certificate |
| 403 | `action_not_allowed` | Action not in this service's allowlist |
| 404 | `service_not_found` | Unknown service ID |
| 404 | `operation_not_found` | Unknown or expired operation ID |
| 404 | `not_found` | Unknown path |
| 405 | `method_not_allowed` | Method not valid for this path |
| 409 | `state_conflict` | Service is transitioning, in an unknown state, or cannot be re-read |
| 409 | `operation_in_progress` | Another operation for the service is non-terminal |
| 409 | `idempotency_conflict` | Key was reused with a different request |
| 413 | `payload_too_large` | Body exceeds the 8 KiB limit |
| 429 | `rate_limited` | Backoff required |
| 500 | `internal_error` | Sanitized internal failure |
| 503 | `unavailable` | Agent, audit sink, or required state store is not ready |

`401` responses deliberately do not distinguish an unknown key ID from a bad signature, stale timestamp, replayed nonce, or missing client certificate. NuLaunchpad may log the internally known reason but must not expose it through the browser. Messages are user-safe; stack traces and target details stay in the agent's local audit/log. When a valid request ID was received, every error response also carries the matching `X-NLP-Request-Id` header; `error.request_id` and the header must agree.

## 9. Threat model and non-goals

### Controls

- HMAC prevents forged requests; a durable timestamp/nonce store prevents replay across workers and restarts.
- Strict method/path/body validation rejects request smuggling, path traversal, encoded separators, and bodies that an implementation might accidentally parse.
- mTLS, SPKI pinning, and source-IP allowlisting reduce credential abuse.
- Fixed service IDs and per-service action lists prevent arbitrary command injection.
- No shell interpolation for systemd, Docker, or launchd targets; launchd uses absolute `/bin/launchctl` and fixed configured labels/plists.
- Private binding plus firewall allowlisting prevents public exposure.
- Atomic idempotency claims prevent duplicate start/stop operations after a timeout or concurrent retry.
- One non-terminal operation per service and explicit state transitions prevent conflicting actions.
- Rate limits bound credential guessing, nonce-store growth, and health-probe abuse.
- Audit writes are fail-closed for control, so an action cannot be accepted without a durable record.
- Both audit trails preserve who authorized an action and what the agent did, including indeterminate outcomes.

### Security invariants

1. No action is dispatched without a verified signature, an active key, a configured service, and an explicitly allowed action.
2. A control action is dispatched at most once per `(key_id, idempotency_key)` and at most one non-terminal operation exists per service.
3. A `202` response means accepted, never completed. Only an observed target state supports `succeeded`.
4. `unknown` is never rendered or stored as `down`, `failed`, or `succeeded`.
5. No secret, signature, raw idempotency key, target URL, unit, container, or private key reaches the browser or an ordinary log.
6. An agent that cannot persist replay/idempotency/audit state fails closed rather than serving actions.

### Explicit non-goals

- No arbitrary shell, command, script, or path execution.
- No restart, kill, exec, file, backup, console, or deployment actions.
- No Docker Compose/Kubernetes orchestration.
- No agent endpoint exposed to browsers or unauthenticated network clients.
- No host CPU/disk/SMART/UPS metrics in this contract.
- No Pterodactyl server controls through the agent; those stay on the native Panel API.
- No remote editing of the agent allowlist.
- No system LaunchDaemon, root agent, or privileged helper in the macOS profile. That profile is per-user `gui/<uid>` only.

## 10. Compatibility and rollout

- The `/v1` **path prefix** is stable for additive response fields. Breaking changes to paths, request bodies, or response semantics require `/v2`.
- Signature canonicalization is versioned separately by the contract: contract `1.1`, wire revision `2`. `X-NLP-Key-Id` is a signed field; a 1.0 signer is incompatible even though its paths are also `/v1`. This is an intentional wire revision, not an additive change.
- NuLaunchpad checks `api_version >= 1.1`, `signing_revision == 2`, and `capabilities` from `GET /v1/host` before enabling calls. It must reject 1.0 agents and responses missing the signing revision, and must not retry them with the old canonical form.
- Unknown service actions or unsupported capabilities are disabled in the UI; they are never silently attempted.
- Agent rollout is off by default (`agent_enabled=false`).
- Control rollout is separately off by default (`agent_control_enabled=false`), even after health discovery is enabled.
- The agent is optional; Pterodactyl cards and Panel-host health continue to work when it is disabled.
- Discovery, health, and control are implemented: the `agent_service_id` mapping, `HostAgentClient`, signing/transport, admin discovery, catalog/health integration, start/stop, durable operations, audit, and lazy Panel recovery are present. mTLS, source-IP allowlists, and rate limiting remain deployment work.

### 10.1 macOS launchd profile

- The first macOS profile is a per-user LaunchAgent in `gui/<uid>`. The agent, the service jobs, and the service user are the same logged-in account; the agent has no root helper and does not manage system LaunchDaemons.
- The service user must be logged in for the domain to exist. Automatic login and FileVault are deployment choices: boot-before-login is not supported by this profile, and FileVault must be unlocked before automatic login can complete.
- The agent's own LaunchAgent uses `RunAtLoad=true` and `KeepAlive=true`. Service jobs are administrator-owned plists; the agent does not rewrite them.
- A macOS host must expose only `health.launchd` and, when enabled, `control.launchd`. A host without those capabilities must not be offered launchd actions.
- The launchd profile is not a general macOS management API: it has no arbitrary command, path, plist write, system-domain, or GUI automation action.

## 11. Implementation status and deployment gate

The discovery, health, and signed launchd start/stop slice is implemented and covered by the shared fixtures and tests. The remaining deployment work must be completed before the agent is treated as hardened for an untrusted network; it does not remove the delivered control capability.

**Implemented control items:** wire revision 2 signing and canonicalization, request-ID echo, durable file-backed nonce claims, strict path/header/body handling, bounded HTTPS requests, `http`/`launchd` health, Panel discovery/health mapping, idempotency and the operation journal, service locks, fail-closed control audit, launchd start/stop, and lazy Panel recovery. **Deferred deployment items:** mTLS client certificates, source-IP allowlists, rate limiting, and a queue-backed recovery backstop. Panel recovery is lazy on control and status requests; the current local Panel has no persistent queue worker, so no control path depends on one.

### Agent

- Durable nonce store shared by all workers, with restart behavior and bounded retention.
- Durable idempotency and operation journal with atomic claims, terminal-state persistence, and crash recovery for `queued` and `running` operations.
- Durable service locks that are released or marked `unknown` on restart; no operation can run twice because a lock was lost.
- Fail-closed startup and control-path audit writes, with append/flush semantics and alerting when the audit sink is unavailable.
- TLS verification, pin handling, key loading, explicit rejection of insecure modes, and **wire revision 2 only**: include `X-NLP-Key-Id` in canonical verification, reject 1.0 signatures, and advertise `api_version: "1.1"` plus `signing_revision: 2`. mTLS client certificates and key rotation remain deferred deployment work.
- Strict route parsing, duplicate-header rejection, body limits, and request-body non-consumption for empty-body endpoints. Rate limiting remains deferred deployment work.
- A state machine implementation that cannot transition a terminal operation or report `succeeded` before observing the desired state.
- A launchd provider with captured state fixtures, strict parsing, plist/label validation, `bootstrap`/`kickstart`/`bootout`, combined readiness health, and fail-closed handling for unrecognized output.

### NuLaunchpad

- Migrations adding a unique `agent_service_id` mapping and the control audit table, with `agent_key_id`, `claim_token`, `claim_expires_at`, `dispatch_started_at`, `finished_at`, acknowledgement fields, a unique idempotency constraint, and an unguessable unique `public_id` for browser status lookups.
- A server-side `agent_control_enabled` gate and a per-service dispatch lock; no control call is allowed while the gate is off. The gate check and operation claim are ordered so a disabled gate cannot dispatch.
- Lazy dispatch-lease recovery before each new control action and on operation status requests; it fences stale workers, fails never-dispatched rows, and resumes possibly-dispatched rows with the same idempotency key. There is no delayed queue job in the current local Panel deployment.
- Server-side settings validation for URL, CA, certificate, pin, key ID, secret encoding, timeouts, control-lease duration, and response-size cap; no secret fields in frontend config.
- A `HostAgentClient` that implements §3.2 and §7.6, including exact-body signing with the key ID, no redirects, TLS/pin verification, bounded responses, typed errors, and no secret logging. It must reject `api_version` below 1.1 or a missing/wrong `signing_revision` and never fall back to the 1.0 canonical form.
- Root-admin-only discovery and control routes, `agent_control_enabled` enforcement, same-origin/CSRF checks, strict action-body validation, per-user/catalog deduplication, and audit-before-dispatch.
- Operation status persistence and polling to a terminal or bounded indeterminate state; the browser never receives a `202` as success. A terminal `failed`/`unknown` request must not remain in the deduplication set.
- Health normalization that preserves `unknown` versus `down`, plus UI text that distinguishes indeterminate control outcomes from failures.

### Verification

- Signature test vectors for GET, health, start, and stop, covering absent/empty/non-empty `Idempotency-Key`, body hashing, key rotation, and canonical newlines.
- Response request-ID tests for successful and error responses: a valid request echoes exactly once; a client rejects an absent or mismatched header; malformed request IDs produce no echo and no action.
- Wire-version tests proving a 1.0 canonical signature, an `api_version` below 1.1, or a missing/wrong `signing_revision` is rejected with no compatibility fallback.
- Negative-vector tests: N1 (wrong signed key ID), N2 (wrong secret), and N3 (trailing LF) each return `401 authentication_failed` with no service lookup, accepted nonce, or action. A verifier that accepts any of them fails the release gate.
- Rotation-drain tests remain deferred with key rotation; terminal `unknown` rows require acknowledgement before another action.
- Lease/recovery tests: an unexpired request deduplicates; an expired `requested` row with `dispatch_started_at = null` becomes `failed` and releases the next control; an expired possibly-dispatched row is retried with the same idempotency key and never creates a second operation; a stale worker cannot persist after losing its token; the 60-second deadline produces terminal `unknown`; status and new-control requests resolve expired claims without a persistent queue worker.
- Replay tests across process restart and concurrent workers; duplicate-header and malformed-path tests.
- Concurrent duplicate idempotency requests, conflicting key reuse, and operation-lock tests.
- Transition-table tests for every service/action pair, including `starting`, `stopping`, `error`, and `unknown`.
- Timeout, restart-recovery, audit-write-failure, invalid-config, and oversized-response tests are implemented. Live TLS/mTLS, certificate-pin, and rate-limit tests remain deployment work.
- End-to-end tests proving the browser cannot call the agent and that no agent URL, key, signature, target, unit, container, or secret appears in browser responses or ordinary logs.

### Deployment

- Private bind address and default-deny firewall rule; TLS certificate and key permissions verified before startup.
- NTP/clock monitoring, audit shipping or hash chaining, encrypted backups, and a documented key-rotation/revocation procedure.
- On Linux, the agent runs as a dedicated user with the minimum systemd/Docker access required; Docker socket access is treated as root-equivalent.
- On macOS, the agent runs as the logged-in service user in `gui/<uid>`, never as root, and never installs a system LaunchDaemon or privileged helper. Auto-login/FileVault behavior is documented as a deployment constraint, not bypassed.

Until the deployment items above are satisfied, keep `agent_enabled=false` and `agent_control_enabled=false` on a network that is not already private and trusted.
