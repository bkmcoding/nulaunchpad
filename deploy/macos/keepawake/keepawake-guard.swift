// keepawake-guard.swift
// Thermal safety supervisor for the NuLaunchpad keep-awake LaunchAgent.
//
// Holds `/usr/bin/caffeinate -s` (an AC-only system sleep assertion) only while
// macOS reports the Mac as thermally comfortable. At .serious or .critical the
// assertion is released so the machine can cool; it is re-armed once the Mac has
// been back at .fair/.nominal for a minimum time.
//
// Build:
//   xcrun swiftc -O -o keepawake-guard keepawake-guard.swift
//
// Inspect / test:
//   ./keepawake-guard --once
//   echo 2 > /tmp/thermal; ./keepawake-guard --simulate-script /tmp/thermal --poll 0.5

import Foundation

// macOS reports .serious/.critical under heavy thermal pressure; .fair is
// ordinary load, so everything below .serious may hold the assertion.
let hotLevel = ProcessInfo.ThermalState.serious.rawValue

func timestamp() -> String {
    let formatter = ISO8601DateFormatter()
    formatter.formatOptions = [.withInternetDateTime]
    formatter.timeZone = TimeZone.current
    return formatter.string(from: Date())
}

func emit(_ message: String) {
    FileHandle.standardOutput.write(Data("\(timestamp()) keepawake-guard[\(getpid())]: \(message)\n".utf8))
}

func stateName(_ state: ProcessInfo.ThermalState) -> String {
    switch state {
    case .nominal: return "nominal"
    case .fair: return "fair"
    case .serious: return "serious"
    case .critical: return "critical"
    default: return "unknown(\(state.rawValue))"
    }
}

func state(forLevel level: Int) -> ProcessInfo.ThermalState? {
    switch level {
    case 0: return .nominal
    case 1: return .fair
    case 2: return .serious
    case 3: return .critical
    default: return nil
    }
}

// The real thermal state, unless a test file overrides it with a level 0-3.
func readThermalState(simulating path: String?) -> ProcessInfo.ThermalState {
    if let path = path,
       let text = try? String(contentsOfFile: path, encoding: .utf8),
       let level = Int(text.trimmingCharacters(in: .whitespacesAndNewlines)),
       let state = state(forLevel: level) {
        return state
    }
    return ProcessInfo.processInfo.thermalState
}

func printUsage() {
    print("""
    keepawake-guard - holds the AC-only sleep assertion while the Mac is cool

    Usage: keepawake-guard [options]

      --once                  print the current thermal state and exit
      --poll SECONDS          poll interval (default 10, minimum 0.2)
      --cool-seconds SECONDS  minimum time released before re-arming (default 120)
      --simulate-script PATH  read the thermal state from PATH (0-3); testing only
      --help                  show this help
    """)
}

struct Options {
    var pollSeconds: Double = 10
    var coolSeconds: Double = 120
    var simulateScript: String?
    var once = false
    var help = false
}

func parseOptions(_ args: [String]) -> Options? {
    var options = Options()
    var index = 0

    func value(for flag: String) -> String? {
        guard index + 1 < args.count else { return nil }
        index += 1
        return args[index]
    }

    while index < args.count {
        let flag = args[index]
        switch flag {
        case "--once":
            options.once = true
        case "--help", "-h":
            options.help = true
        case "--poll":
            guard let raw = value(for: flag), let seconds = Double(raw), seconds >= 0.2 else {
                emit("usage error: invalid \(flag)")
                return nil
            }
            options.pollSeconds = seconds
        case "--cool-seconds":
            guard let raw = value(for: flag), let seconds = Double(raw), seconds >= 0 else {
                emit("usage error: invalid \(flag)")
                return nil
            }
            options.coolSeconds = seconds
        case "--simulate-script":
            guard let path = value(for: flag) else {
                emit("usage error: invalid \(flag)")
                return nil
            }
            options.simulateScript = path
        default:
            emit("usage error: unknown option \(flag)")
            return nil
        }
        index += 1
    }
    return options
}

final class KeepAwakeGuard {
    private let options: Options
    private var child: Process?
    private var releasedAt: Date?
    private var signalSources: [DispatchSourceSignal] = []

    init(options: Options) {
        self.options = options
    }

    func run() {
        installSignalHandlers()

        let timer = Timer(timeInterval: options.pollSeconds, repeats: true) { [weak self] _ in
            self?.evaluate("poll")
        }
        RunLoop.main.add(timer, forMode: .common)
        NotificationCenter.default.addObserver(
            forName: ProcessInfo.thermalStateDidChangeNotification,
            object: nil,
            queue: .main
        ) { [weak self] _ in
            self?.evaluate("thermal change")
        }

        let simulated = options.simulateScript.map { " [reading thermal state from \($0)]" } ?? ""
        emit("started\(simulated): poll \(options.pollSeconds)s, release at serious, re-arm after \(Int(options.coolSeconds))s cool")
        evaluate("startup")
        RunLoop.main.run()
    }

    /// Holds the assertion while cool; releases it under thermal pressure.
    private func evaluate(_ trigger: String) {
        let state = readThermalState(simulating: options.simulateScript)
        let now = Date()

        if state.rawValue >= hotLevel {
            if child != nil {
                releasedAt = releasedAt ?? now
                stopChild("thermal state \(stateName(state)) via \(trigger)")
            } else if releasedAt == nil {
                releasedAt = now
                emit("assertion not armed: thermal state \(stateName(state)) via \(trigger)")
            }
            return
        }

        if let since = releasedAt {
            let waited = now.timeIntervalSince(since)
            if waited >= options.coolSeconds {
                releasedAt = nil
                arm("cooled to \(stateName(state)) after \(Int(waited))s released")
            }
            return
        }

        arm("thermal state \(stateName(state)) via \(trigger)")
    }

    private func arm(_ reason: String) {
        if let existing = child, existing.isRunning { return }
        child?.waitUntilExit()
        child = nil

        let process = Process()
        process.executableURL = URL(fileURLWithPath: "/usr/bin/caffeinate")
        // -s: AC-only system sleep assertion. -w: the child exits with the guard,
        // so a crashed guard can never leave an orphan holding sleep off.
        process.arguments = ["-s", "-w", "\(getpid())"]
        process.terminationHandler = { _ in }
        do {
            try process.run()
        } catch {
            emit("failed to start caffeinate: \(error.localizedDescription)")
            return
        }
        child = process
        emit("assertion armed (caffeinate pid \(process.processIdentifier)): \(reason)")
    }

    private func stopChild(_ reason: String) {
        guard let process = child else { return }
        child = nil
        let pid = process.processIdentifier
        process.terminate()
        var waited = 0.0
        while process.isRunning && waited < 3 {
            usleep(50_000)
            waited += 0.05
        }
        if process.isRunning { kill(pid, SIGKILL) }
        process.waitUntilExit()
        emit("assertion released (caffeinate pid \(pid) stopped): \(reason)")
    }

    private func installSignalHandlers() {
        for signalNumber in [SIGTERM, SIGINT] {
            signal(signalNumber, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: signalNumber, queue: .main)
            source.setEventHandler { [weak self] in
                self?.shutdown("received signal \(signalNumber)")
            }
            source.resume()
            signalSources.append(source)
        }
    }

    private func shutdown(_ reason: String) {
        if child != nil {
            stopChild("shutdown: \(reason)")
        } else {
            emit("shutting down: \(reason)")
        }
        exit(0)
    }
}

guard let options = parseOptions(Array(CommandLine.arguments.dropFirst())) else {
    printUsage()
    exit(64)
}
if options.help {
    printUsage()
    exit(0)
}
if options.once {
    let state = readThermalState(simulating: nil)
    print("thermal state: \(stateName(state)) (\(state.rawValue))")
    exit(0)
}

// Held in a top-level binding so the guard (and its timer/notification
// callbacks) stays alive for the lifetime of the process.
let keepAwakeGuard = KeepAwakeGuard(options: options)
keepAwakeGuard.run()
