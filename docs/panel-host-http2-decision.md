# Panel host: HTTP/2 stays disabled on nginx 1.18.0

Decision recorded 2026-11-19 after re-checking Ubuntu 22.04 for a patched nginx
package. **HTTP/2 remains off on `oracle.bkmcoding.com`; the Panel stays on
HTTP/1.1.** No host changes were made to reach this decision.

## Why this was re-checked

`CVE-2026-123007` (memory corruption in HTTP/2 flow control, 1.9.5–1.31.8) and
`CVE-2026-123633` (use-after-free in HTTP/2, 1.19.7–1.31.8) are unauthenticated
RCE-class bugs fixed upstream in nginx 1.30.7 and 1.31.9, both released
2026-11-18. HTTP/2 was disabled on the host as the immediate mitigation. It can
only be re-enabled once the installed nginx actually carries both fixes.

## Check results

Host: Ubuntu 22.04.5 LTS arm64, nginx `1.18.0-6ubuntu14.22`.

| Check | Result |
| --- | --- |
| `apt-cache madison nginx` (index refreshed 2026-11-18 23:12 UTC) | Only `1.18.0-6ubuntu14.22` from `jammy-updates` and `jammy-security`; `1.18.0-6ubuntu14` from `jammy` |
| `ports.ubuntu.com` `dists/jammy-updates/main/binary-arm64/Packages` | `Version: 1.18.0-6ubuntu14.22` |
| `ports.ubuntu.com` `dists/jammy-security/main/binary-arm64/Packages` | `Version: 1.18.0-6ubuntu14.22` |
| `/usr/share/doc/nginx/changelog.Debian.gz`, newest entry (`1.18.0-6ubuntu14.22`, 2026-10-24) | Fixes `CVE-2026-15176`, `CVE-2026-93479`, `CVE-2026-97205`. No mention of either HTTP/2 CVE (`zgrep -c` returns 0) |
| Ubuntu CVE tracker for `CVE-2026-123007` and `CVE-2026-123633` | 22.04 LTS jammy listed as **Vulnerable** (last updated 2026-11-18) |

The installed revision is the newest one published, and it does not carry the
HTTP/2 patches. Ubuntu has no fixed package and no announced backport yet.

## Current host state

- `/etc/nginx/sites-available/pterodactyl.conf`: `listen 443 ssl;` with no
  `http2` parameter, and no `http2 on;` directive anywhere in `nginx.conf` or
  `sites-enabled/`.
- `openssl s_client ... -alpn h2,http/1.1` negotiates `ALPN protocol: http/1.1`.
- `curl` to the login page returns HTTP version `1.1`; root and login return 200.

Both CVEs live in `ngx_http_v2_module` and need an HTTP/2 client connection. With
h2 not negotiated, those code paths are unreachable, so HTTP/1.1 only is the
safe configuration on this package.

## What would allow re-enabling HTTP/2

Any one of these:

1. **Ubuntu backport** — a jammy nginx revision whose changelog names both CVEs.
2. **nginx.org package** — `nginx=1.30.7-1~jammy` or newer, installed from the
   official repository. Outside Ubuntu's and Pterodactyl's release scope, but
   version-compatible with the Panel.
3. **Official Pterodactyl 2.0 Docker image**, which ships nginx 1.30.7. Still a
   beta channel.

## Re-check (read-only, no sudo)

```bash
apt-cache madison nginx | head -3
zcat /usr/share/doc/nginx/changelog.Debian.gz | head -20
zgrep -cE 'CVE-2026-(123007|123633)' /usr/share/doc/nginx/changelog.Debian.gz
```

A non-zero `zgrep` count on a revision newer than `1.18.0-6ubuntu14.22` means the
Ubuntu fix has landed. Cross-check the tracker pages:
<https://ubuntu.com/security/CVE-2026-123007> and
<https://ubuntu.com/security/CVE-2026-123633>.

## Re-enable procedure once a fixed package is installed

The syntax depends on which path delivered the fix, because `http2 on;` only
exists in nginx 1.25.1 and later.

```bash
# 1. Upgrade (root, on oracle).
sudo apt-get update
sudo apt-get install --only-upgrade nginx nginx-common nginx-core

# 2. Confirm the fixes are actually present.
nginx -v
zgrep -cE 'CVE-2026-(123007|123633)' /usr/share/doc/nginx/changelog.Debian.gz
```

Then edit `/etc/nginx/sites-available/pterodactyl.conf`:

- **Ubuntu backport (still reports 1.18.0):** change line 17 to
  `    listen 443 ssl http2;`
- **nginx.org 1.30.7+:** keep `    listen 443 ssl;` and add
  `    http2 on;` inside the same `server` block.

```bash
# 3. Apply and verify.
sudo nginx -t && sudo systemctl reload nginx
echo | openssl s_client -connect 127.0.0.1:443 -servername oracle.bkmcoding.com \
  -alpn h2,http/1.1 2>/dev/null | grep -i 'ALPN protocol'   # expect: h2
curl -s -o /dev/null -w '%{http_version}\n' https://oracle.bkmcoding.com/auth/login  # expect: 2
sudo certbot renew --dry-run
```

Rollback: remove `http2` from the `listen` line (or delete `http2 on;`), then
`sudo nginx -t && sudo systemctl reload nginx`. ALPN returns to `http/1.1`.

## Consequences while HTTP/2 is off

HTTP/1.1 with TLS is fully supported and patched for every other nginx CVE in
this revision. The cost is per-connection head-of-line blocking and no
multiplexing, which is negligible for a single Panel and its WebSocket console
traffic. Do not add `http2` back as a "performance" change without rerunning the
checks above.
