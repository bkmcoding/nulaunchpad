# `launchctl print` fixtures

These files are raw `launchctl print gui/501/<label>` output captured on macOS
**27.2 (build 26B123)** on 2026-11-15. They use disposable `com.nulaunchpad.fixture.*`
LaunchAgents and `/bin/sleep`, `/usr/bin/true`, `/usr/bin/false`, or
`/bin/sh -c 'exit 7'`; no real service was touched.

The only changes are sanitization: temporary `/private/tmp` paths are replaced
with `/tmp/nulaunchpad-fixtures`, the fixture PID is `12345`, and the random
launchd socket path is replaced with `/var/run/com.apple.launchd.fixture/Listeners`.
`not-found.txt` is the exact stderr text from an exit-113 `launchctl print` for a
missing label.

| File | Top-level state | Meaning |
| --- | --- | --- |
| `running.txt` | `running` | Loaded and running with a PID |
| `idle.txt` | `not running` | Loaded, never started |
| `exit-0.txt` | `not running` | Last exit 0 |
| `exit-7.txt` | `not running` | Last exit 7 |
| `spawn-scheduled.txt` | `spawn scheduled` | Loaded, failed, waiting for another spawn |
| `not-found.txt` | n/a | Label absent from the domain; exit 113 |

## Deliberate exception: `waiting` and `throttled`

No `waiting` or `throttled` fixture is included, and **no synthetic fixture is
permitted**. On macOS 27.2 the following disposable jobs were tried:

- an idle loaded job with `RunAtLoad=false`;
- `StartInterval` jobs with and without `RunAtLoad`;
- a `WatchPaths` job waiting for a path event;
- a socket-activated job listening on a test port;
- `KeepAlive=true` crash loops with `ThrottleInterval` 1 and 10.

The first four reported `state = not running`. The crash loops reported
`state = spawn scheduled`, with `runs` increasing and `last exit code = 1`; they
did not become `throttled` within the test window. Neither `waiting` nor
`throttled` was observed.

This is a deliberate, documented exception to the original fixture requirement:

- `waiting` and `throttled` remain defensive contract mappings only.
- There is no captured or synthetic fixture for either state on 27.2.
- The parser must return `unknown` for an unrecognized or contradictory state,
even when a PID is present. It must not infer `waiting` or `throttled` from
`not running` or `spawn scheduled`.
- Revisit this exception only with a real capture from macOS 14, 15, or 26, or a
27.2 job that actually reaches the state. Until then, older-OS `waiting` and
`throttled` behavior is unverified.

The parser fixture requirement is therefore satisfied by capture plus a
documented exception, not by fabricated data.
