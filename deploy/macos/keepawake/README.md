# Keep-awake thermal guard

The reference Mac stays reachable while the host agent and local model
services run because a per-user LaunchAgent holds an AC-only system sleep
assertion. That assertion is needed while the machine is plugged in, but it is
not safe to hold when the SoC is thermally throttled, so this directory ships a
small supervisor that owns the assertion and drops it when macOS reports
thermal pressure.

`/usr/bin/caffeinate -s` is the assertion. On its own it holds sleep off until
the process dies and never reacts to heat. `keepawake-guard` replaces it as the
LaunchAgent program and manages `caffeinate` as a child.

## Behavior

- Spawns `/usr/bin/caffeinate -s -w <guard-pid>`. `-s` keeps the assertion
  valid only on AC; `-w` makes the child exit with the guard, so a crashed or
  killed guard cannot leave an orphaned assertion behind.
- Reads `NSProcessInfo.thermalState` every 10 seconds and on
  `thermalStateDidChangeNotification`.
- At `serious` or `critical` it stops the child, releasing `PreventSystemSleep`.
- Once the state is back to `fair`/`nominal` and has stayed there for 120
  seconds it re-arms. A guard that starts while hot never arms.
- If the child exits on its own while the Mac is cool, it is restarted on the
  next poll.
- Every decision is logged with a timestamp to
  `~/Library/Logs/NuLaunchpad/keepawake.log`.

## Files

| File | Purpose |
| --- | --- |
| `keepawake-guard.swift` | Supervisor source; owns the caffeinate child |
| `build.sh` | Builds the binary with `xcrun swiftc -O` |
| `install-keepawake.sh` | Builds, installs, renders the plist, bootstraps the job, and verifies the assertion |
| `com.nulaunchpad.keepawake.plist` | LaunchAgent template; `__HOME__` is substituted at install time |

## Install

Requires the Xcode command line tools. One command builds the guard, installs
it and the rendered plist under `~/Library`, reloads the LaunchAgent, and waits
for the sleep assertion to appear:

```sh
cd /path/to/nulaunchpad
deploy/macos/keepawake/install-keepawake.sh
```

It is safe to re-run: the loaded job is booted out and replaced.
`--no-start` installs the files without loading the LaunchAgent.

Verify the job and its assertion at any time:

```sh
launchctl print "gui/$(id -u)/com.nulaunchpad.keepawake" | grep -E 'state =|pid ='
pmset -g assertions | grep caffeinate
tail "$HOME/Library/Logs/NuLaunchpad/keepawake.log"
```

Expected log output:

```text
keepawake-guard[<pid>]: started: poll 10.0s, release at serious, re-arm after 120s cool
keepawake-guard[<pid>]: assertion armed (caffeinate pid <pid>): thermal state nominal via startup
```

## Test the thermal path without heating the Mac

`--simulate-script PATH` reads the thermal level (0-3) from a file, so the
release and re-arm path can be exercised on a cool machine:

```sh
guard="$HOME/Library/Application Support/NuLaunchpad/keepawake/keepawake-guard"
level=$(mktemp)
printf 0 > "$level"
"$guard" --simulate-script "$level" --poll 0.5 --cool-seconds 2 &
pmset -g assertions | grep caffeinate   # armed
printf 2 > "$level"                     # released within about a second
printf 0 > "$level"                     # re-armed after the 2 second cooldown
kill %1                                 # releases the assertion and exits
```

`--once` prints the current thermal state and exits. `--poll` and
`--cool-seconds` exist for the same test path; production values are the
defaults.

## Uninstall or roll back

```sh
launchctl bootout "gui/$(id -u)/com.nulaunchpad.keepawake"
```

`bootout` sends SIGTERM; the guard stops its child, so no assertion is left
behind. To return to the bare `caffeinate` job, point `ProgramArguments` at
`/usr/bin/caffeinate` with `-s` and reload.

## Boundaries

- `-s` only asserts on AC. On battery the assertion is inert and the existing
  `pmset` battery sleep timer still applies.
- The guard releases the system sleep assertion only. It does not change
  `pmset`, use `disablesleep`, or touch AlDente or a charge limit.
- On AC the system idle sleep is `0` (never), so releasing the assertion mostly
  restores clamshell sleep with the lid shut; it does not by itself force an
  idle sleep.
- It reacts to the OS thermal state, not to a die temperature; reading sensors
  would need a privileged helper.
- It is a per-user LaunchAgent, so it starts at login in the Aqua session, the
  same constraint as the host agent.
