/**
 * [INPUT]: NSWorkspace 提供启动事件。登录项传入绝对路径。NodeRuntime 校验并选择 Node。
 * [OUTPUT]: 对指定客户端运行 apply-fonts.mjs --watch-pid。Node 路径失效时重新查找，找不到时写日志并正常退出。
 * [POS]: 登录项空闲时等候事件。字体脚本报告接管的 PID，监听器串行安排下一次接管。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import AppKit
import Darwin

private func report(_ message: String) {
    FileHandle.standardError.write(Data((ISO8601DateFormatter().string(from: Date()) + " " + message + "\n").utf8))
}

private func resolveNode(_ preferred: String, script: String) -> URL {
    let support = URL(fileURLWithPath: script).deletingLastPathComponent().deletingLastPathComponent()
        .deletingLastPathComponent().deletingLastPathComponent()
    guard let node = NodeRuntime.find(preferred: preferred, support: support) else {
        report("找不到 Node.js 22 或更新版本。请重新运行一键部署。")
        exit(EXIT_SUCCESS)
    }
    if node != preferred { report("配置的 Node 无法使用，已改用 " + node) }
    return URL(fileURLWithPath: node)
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
    private let bundleID = "com.netease.163music"
    private let player = URL(fileURLWithPath: "/Applications/NetEaseMusic.app").resolvingSymlinksInPath()
    private var node: URL
    private let script: String
    private let started = Date()
    private var attempted: Session?
    private var worker: Process?
    private var launchObserver: NSObjectProtocol?
    private var exitSignals: [DispatchSourceSignal] = []

    init(node: URL, script: String) {
        self.node = node
        self.script = script
    }

    private func matches(_ app: NSRunningApplication) -> Bool {
        !app.isTerminated && app.processIdentifier > 0 && app.bundleIdentifier == bundleID
            && app.bundleURL?.resolvingSymlinksInPath().path == player.path
    }

    private func current() -> NSRunningApplication? {
        NSRunningApplication.runningApplications(withBundleIdentifier: bundleID).first(where: matches)
    }

    func start() {
        let events = NSWorkspace.shared.notificationCenter
        launchObserver = events.addObserver(forName: NSWorkspace.didLaunchApplicationNotification,
                                           object: nil, queue: .main) { [self] event in
            guard let app = event.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication,
                  matches(app) else { return }
            consider(app)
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
    }

    private func consider(_ app: NSRunningApplication, snapshot: Bool = false) {
        let session = Session(app)
        guard worker == nil, attempted != session else { return }
        attempted = session
        let child = Process()
        let output = Pipe()
        if !FileManager.default.isExecutableFile(atPath: node.path) { node = resolveNode(node.path, script: script) }
        child.executableURL = node
        var arguments = [script, "--watch-pid", String(session.pid)]
        if snapshot && (session.launched ?? started) <= started { arguments.append("--existing") }
        child.arguments = arguments
        child.standardOutput = output
        child.terminationHandler = { [self] finished in
            DispatchQueue.main.async { [self] in
                guard worker === finished else { return }
                worker = nil
                guard let app = current() else { return }
                // 脚本重开客户端后会报告新 PID。用户快速退出再开则产生另一个 PID。
                let result = String(decoding: output.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
                let reported = result.split(separator: "\n").compactMap { line -> pid_t? in
                    guard line.hasPrefix("WATCHED_PID ") else { return nil }
                    return pid_t(line.dropFirst("WATCHED_PID ".count))
                }
                if reported.contains(app.processIdentifier) || (finished.terminationStatus != 0 && reported.isEmpty) {
                    attempted = Session(app)
                    return
                }
                consider(app)
            }
        }
        do {
            try child.run()
            worker = child
            try? output.fileHandleForWriting.close()
        } catch {
            report("无法运行网易云字体脚本。\(error.localizedDescription)")
        }
    }
}

let args = CommandLine.arguments
guard args.count == 3, args[1].hasPrefix("/"), args[2].hasPrefix("/"),
      FileManager.default.isReadableFile(atPath: args[2]) else {
    report("监听器需要 Node 和字体脚本的绝对路径。")
    exit(EXIT_SUCCESS)
}
private let watcher = Watcher(node: resolveNode(args[1], script: args[2]), script: args[2])
watcher.start()
RunLoop.main.run()
