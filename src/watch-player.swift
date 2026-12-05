/**
 * [INPUT]: NSWorkspace 提供启动和退出事件。OfficialPlayer 提供唯一的官方宿主路径。同目录的 attach-player 接管页面。Updater 查询并暂存新版。
 * [OUTPUT]: 对指定客户端运行 attach-player --watch-pid。1.1.0 及更早的登录项多传 Node 与脚本两个参数，更新后仍以旧参数重新执行自己，此时忽略它们。
 *           启动 20 秒后检查。成功后隔 6 小时，失败后隔 30 分钟。有更新器时提供 SIGUSR1 手动检查。无更新器时忽略该信号。启动时及网易云或attach-player 退出后复核空闲，再替换后台副本，再以新版重新执行自己。
 * [POS]: 登录项空闲时等候事件。监听器按派发时的 PID 和启动时间去重。只有接管成功的重开会话能替换该身份。只有从部署目录运行时才自动更新。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import AppKit
import Darwin

private func report(_ message: String) {
    FileHandle.standardError.write(Data((ISO8601DateFormatter().string(from: Date()) + " " + message + "\n").utf8))
}

private struct Session: Equatable {
    let pid: pid_t
    let launched: Date?

    init(_ app: NSRunningApplication) {
        pid = app.processIdentifier
        launched = app.launchDate
    }
}

private final class Watcher {
    private let bundleID = OfficialPlayer.bundleID
    private let player = OfficialPlayer.find()
    private let attacher: URL
    private let started = Date()
    private var attempted: Session?
    private var worker: Process?
    private var observers: [NSObjectProtocol] = []
    private var applyScheduled = false
    private var exitSignals: [DispatchSourceSignal] = []
    private let updater: Updater?
    private let updateQueue = DispatchQueue(label: "io.github.hypersheep1.hyperlyrics.update")
    private var updateTimer: Timer?
    private var checking = false
    private var nextCheck = ContinuousClock.now

    init(attacher: URL, updater: Updater?) {
        self.attacher = attacher
        self.updater = updater
    }

    private func isOfficial(_ app: NSRunningApplication) -> Bool {
        guard let player else { return false }
        return app.processIdentifier > 0 && app.bundleIdentifier == bundleID
            && app.bundleURL?.resolvingSymlinksInPath().path == player.path
    }

    private func current() -> NSRunningApplication? {
        NSRunningApplication.runningApplications(withBundleIdentifier: bundleID).first { !$0.isTerminated && isOfficial($0) }
    }

    func start() {
        signal(SIGUSR1, SIG_IGN)
        let events = NSWorkspace.shared.notificationCenter
        let launch = events.addObserver(forName: NSWorkspace.didLaunchApplicationNotification,
                                           object: nil, queue: .main) { [self] event in
            guard let app = event.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication,
                  !app.isTerminated, isOfficial(app) else { return }
            consider(app)
        }
        observers.append(launch)
        if updater != nil {
            let termination = events.addObserver(forName: NSWorkspace.didTerminateApplicationNotification,
                                                  object: nil, queue: .main) { [self] event in
                guard let app = event.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication,
                      isOfficial(app) else { return }
                requestApply()
            }
            observers.append(termination)
            startUpdates()
        }
        for signum in [SIGTERM, SIGINT] {
            signal(signum, SIG_IGN)
            let source = DispatchSource.makeSignalSource(signal: signum, queue: .main)
            source.setEventHandler { [self] in
                if let worker, worker.isRunning { worker.terminate() }
                exit(EXIT_SUCCESS)
            }
            source.resume()
            exitSignals.append(source)
        }
        if let app = current() { consider(app, snapshot: true) }
        requestApply()
    }

    private func consider(_ app: NSRunningApplication, snapshot: Bool = false) {
        let session = Session(app)
        guard worker == nil, attempted != session else { return }
        attempted = session
        let child = Process()
        let output = Pipe()
        child.executableURL = attacher
        var arguments = ["--watch-pid", String(session.pid)]
        if snapshot && (session.launched ?? started) <= started { arguments.append("--existing") }
        if updater != nil { arguments.append("--update-check") }
        child.arguments = arguments
        child.standardOutput = output
        child.terminationHandler = { [self] finished in
            DispatchQueue.main.async { [self] in
                guard worker === finished else { return }
                worker = nil
                guard let app = current() else { requestApply(); return }
                let currentSession = Session(app)
                // 同一 PID 被复用时仍须派发。重开成功须同时核对 PID 与启动时间。
                if currentSession != session, currentSession.pid != session.pid,
                   let launched = currentSession.launched {
                    let result = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
                    let adopted = result.split(separator: "\n").contains { line in
                        let fields = line.split(separator: " ")
                        return fields.count == 3 && fields[0] == "ATTACHED_PID"
                            && pid_t(fields[1]) == currentSession.pid
                            && Double(fields[2]) == launched.timeIntervalSince1970
                    }
                    if adopted { attempted = currentSession }
                }
                consider(app)
            }
        }
        do {
            try child.run()
            worker = child
            try? output.fileHandleForWriting.close()
        } catch {
            report("无法运行 attach-player。\(error.localizedDescription)")
        }
    }

    // ============ 自动更新 ============
    // defaults write io.github.hypersheep1.hyperlyrics AutomaticUpdates -bool false 关闭定时检查。菜单中的手动检查不受影响。
    private var automatic: Bool {
        let domain = Updater.bundleID as CFString
        CFPreferencesAppSynchronize(domain)
        return CFPreferencesCopyAppValue("AutomaticUpdates" as CFString, domain) as? Bool ?? true
    }

    private func startUpdates() {
        updater?.prepare(automatic: automatic)
        nextCheck = ContinuousClock.now.advanced(by: .seconds(20))
        scheduleUpdateWake()
        // attach-player 在用户点按「更多」菜单的版本行时发送 SIGUSR1。
        let source = DispatchSource.makeSignalSource(signal: SIGUSR1, queue: .main)
        source.setEventHandler { [self] in checkForUpdates() }
        source.resume()
        exitSignals.append(source)
    }

    private func scheduleUpdateWake() {
        let remaining = ContinuousClock.now.duration(to: nextCheck).components
        let seconds = TimeInterval(remaining.seconds) + TimeInterval(remaining.attoseconds) / 1e18
        // 半小时刻度仍用于重读自动检查设置和重试暂存包。
        let delay = seconds > 0 ? min(seconds, 1800) : 1800
        updateTimer = Timer.scheduledTimer(withTimeInterval: delay, repeats: false) { [self] _ in
            if ContinuousClock.now >= nextCheck, automatic {
                checkForUpdates()
            } else {
                requestApply()
                scheduleUpdateWake()
            }
        }
    }

    private func checkForUpdates() {
        guard let updater, !checking else { return }
        updateTimer?.invalidate()
        checking = true
        let started = ContinuousClock.now
        updateQueue.async { [self] in
            var failed = false
            do { try updater.check() } catch {
                failed = true
                updater.fail(error)
                report("检查更新失败：\(error)")
            }
            DispatchQueue.main.async { [self] in
                checking = false
                let interval = Duration.seconds(failed ? 1800 : 21600)
                let deadline = started.advanced(by: interval)
                let now = ContinuousClock.now
                nextCheck = deadline > now ? deadline : now.advanced(by: interval)
                scheduleUpdateWake()
                requestApply()
            }
        }
    }

    private func requestApply() {
        guard updater != nil, !applyScheduled else { return }
        applyScheduled = true
        DispatchQueue.main.async { [self] in
            applyScheduled = false
            applyUpdateIfIdle()
        }
    }

    // 替换只发生在主线程，与 consider 串行。正在播放的会话不受影响，下次打开网易云即载入新版。
    private func applyUpdateIfIdle() {
        guard let updater, !checking, worker == nil, current() == nil else { return }
        do {
            guard let next = try updater.apply() else { return }
            report("已更新到 MeloLyrics \(next)，以新版重新启动监听器。")
            execv(CommandLine.arguments[0], CommandLine.unsafeArgv)
            report("重新启动监听器失败：" + String(cString: strerror(errno)))
            exit(EXIT_FAILURE)
        } catch {
            report("暂不替换后台副本：\(error)")
        }
    }
}

let args = CommandLine.arguments
private let executable = URL(fileURLWithPath: args[0]).resolvingSymlinksInPath()
private let attacher = executable.deletingLastPathComponent().appendingPathComponent("attach-player")
guard args[0].hasPrefix("/"), args.count == 1 || args.count == 3,
      FileManager.default.isExecutableFile(atPath: attacher.path) else {
    report("监听器需要以绝对路径运行，且同目录须有 attach-player。")
    exit(EXIT_SUCCESS)
}
// 只有部署目录中的后台副本自我更新。手动运行的解压副本不联网。
private let bundle = executable.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
private let deployed = FileManager.default.homeDirectoryForCurrentUser
    .appendingPathComponent("Library/Application Support/\(Updater.bundleID)/MeloLyrics.app").path
private let updater: Updater? = bundle.path == deployed ?
    try? Updater(installed: bundle, transport: GitHubTransport(version: Updater.version(of: bundle) ?? "0")) : nil
private let watcher = Watcher(attacher: attacher, updater: updater)
watcher.start()
RunLoop.main.run()
