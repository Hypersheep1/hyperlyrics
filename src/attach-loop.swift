/**
 * [INPUT]: AttachHost 提供时钟、进程、端口、页面列表与桥接。cdp-connection.swift 提供 attachPage 与错误类型。
 * [OUTPUT]: AttachOptions.parse 校验监听参数。runAttach 跟随官方主进程，接管每个 orpheus 页面，按协议向标准输出报告 WATCHED_PID 与 ATTACHED_PID。
 *           localPort 与 hasDebugFlag 解析官方主进程的 argv。
 * [POS]: attach-player 的会话状态机，与系统调用解耦。tests/attach-loop.test.swift 用虚拟时钟驱动全部场景。
 *        启动 20 秒内等待页面。监听模式下端口已验证但页面未就绪时继续退避，登记前的暂错再多等 40 秒。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import Foundation

struct AttachOptions: Equatable {
    var watchPID: pid_t = 0
    var existing = false
    var updateCheck = false

    /// 无参数为手动启动。监听模式只接受 --watch-pid <PID> [--existing] [--update-check]。
    static func parse(_ arguments: [String]) throws -> AttachOptions {
        var options = arguments
        var result = AttachOptions()
        if options.last == "--update-check" { options.removeLast(); result.updateCheck = true }
        guard !options.isEmpty || result.updateCheck else { return result }
        guard options.count >= 2, options.count <= 3, options[0] == "--watch-pid",
              options[1].range(of: #"^[1-9][0-9]{0,9}$"#, options: .regularExpression) != nil,
              let pid = pid_t(options[1]),
              options.count == 2 || options[2] == "--existing" else { throw AttachError(description: "监听参数无效。") }
        result.watchPID = pid
        result.existing = options.count == 3
        return result
    }
}

struct Player: Equatable {
    let pid: pid_t
    let port: Int
    var launched: Double? = nil
}

let testedHosts: Set<String> = ["3.1.12"]

/// 只认 127.0.0.1 上的调试端口。地址与端口必须是独立的 argv 元素。
func localPort(_ argv: [String]) -> Int {
    guard argv.contains("--remote-debugging-address=127.0.0.1") else { return 0 }
    let prefix = "--remote-debugging-port="
    for argument in argv where argument.hasPrefix(prefix) {
        let digits = argument.dropFirst(prefix.count)
        if let port = Int(digits), digits.allSatisfy(\.isASCII), port > 0, port < 65536 { return port }
    }
    return 0
}

/// 已带其他调试参数的会话属于别的工具，不退出重开。
func hasDebugFlag(_ argv: [String]) -> Bool {
    argv.contains { argument in
        ["address", "port", "pipe"].contains { argument == "--remote-debugging-" + $0 || argument.hasPrefix("--remote-debugging-" + $0 + "=") }
    }
}

@MainActor protocol PageBridges: AnyObject {
    func connect(_ connection: CDPConnection)
    func stop()
}

@MainActor protocol AttachHost: AnyObject {
    /// 单调时钟，毫秒。
    var now: Double { get }
    func sleep(milliseconds: Double) async
    var parentPID: pid_t { get }
    func alive(_ pid: pid_t) -> Bool
    /// 找到或重开官方主进程。返回 nil 表示无需接管。
    func selectPlayer(watchPID: pid_t, existing: Bool) async throws -> Player?
    func hostVersion() -> String
    func playerArguments(_ pid: pid_t) -> [String]?
    func ownsListener(pid: pid_t, port: Int) -> Bool
    /// 返回 /json/list 解析后的 JSON。
    func listTargets(port: Int) async throws -> Any
    func socket(for url: URL) -> CDPSocket
    func pageSource() throws -> String
    func startBridges(pid: pid_t, requestCheck: (() -> Void)?) -> PageBridges
    func signalParent(_ pid: pid_t)
    func emit(_ line: String)
    func log(_ message: String)
}

/// 合法目标：orpheus 页面，调试地址指向本机已验证端口的 /devtools/page/。
func pageSocketURL(_ target: [String: Any], port: Int) -> URL? {
    guard target["type"] as? String == "page", (target["url"] as? String)?.hasPrefix("orpheus:") == true,
          let address = target["webSocketDebuggerUrl"] as? String, let url = URL(string: address),
          url.scheme == "ws", url.host == "127.0.0.1", url.port == port, url.user == nil,
          url.path.hasPrefix("/devtools/page/") else { return nil }
    return url
}

@MainActor func runAttach(_ options: AttachOptions, host: AttachHost) async throws {
    let watching = options.watchPID != 0
    let parent = host.parentPID
    guard let player = try await host.selectPlayer(watchPID: options.watchPID, existing: options.existing) else { return }
    let pid = player.pid, port = player.port
    if watching { host.emit("WATCHED_PID \(pid)") }
    let version = host.hostVersion()
    if !testedHosts.contains(version) { host.log("网易云音乐 \(version) 尚未实测，继续加载定制界面。") }
    guard localPort(host.playerArguments(pid) ?? []) == port else { throw AttachError(description: "官方主进程未接收本机端口参数。") }
    let source = try host.pageSource()
    // 只有监听器启动的进程才转交检查请求。手动启动时父进程是启动脚本，信号会结束它。
    let requestCheck: (() -> Void)? = options.updateCheck && parent > 1 ? { [weak host] in
        guard let host, host.parentPID == parent else { return }
        host.signalParent(parent)
    } : nil
    let bridges = host.startBridges(pid: pid, requestCheck: requestCheck)
    var sessions: [String: CDPConnection] = [:]
    defer {
        for connection in sessions.values { connection.close() }
        bridges.stop()
    }

    let startupDeadline = host.now + 20000
    let retryDeadline = startupDeadline + 40000
    var verified = false, attached = false
    var failedTargets: [String: String] = [:], failureOrder: [String] = []
    var reportedTargets: Set<String> = []
    var transientError: String?
    var retryDelay = 1000.0

    while host.alive(pid) && (!watching || (parent > 1 && host.parentPID == parent)) {
        var owned = false
        do {
            if !verified { verified = host.ownsListener(pid: pid, port: port) }
            guard verified else { throw AttachError(description: "官方主进程尚未监听本机端口。") }
            owned = true
            guard let targets = try await host.listTargets(port: port) as? [Any] else {
                throw AttachError(description: "DevTools 页面列表格式无效")
            }
            var active: Set<String> = []
            for case let target as [String: Any] in targets {
                guard let id = target["id"] as? String, !id.isEmpty else { continue }
                active.insert(id)
                guard let url = pageSocketURL(target, port: port),
                      sessions[id]?.isOpen != true, failedTargets[id] == nil else { continue }
                do {
                    let connection = try await attachPage(host.socket(for: url), source: source, log: host.log)
                    sessions[id] = connection
                    bridges.connect(connection)
                    if !attached && watching {
                        host.emit("ATTACHED_PID \(pid)" + (player.launched.map { " \($0)" } ?? ""))
                    }
                    attached = true
                } catch {
                    let detail = String(describing: error)
                    if error is RetryableAttachError { transientError = detail } else {
                        failedTargets[id] = detail
                        failureOrder.append(id)
                    }
                    if attached && reportedTargets.insert(id).inserted {
                        host.log("网易云网页接管失败（\(singleLine(id, limit: 80))）：\(singleLine(detail, limit: 500))")
                    }
                }
            }
            reportedTargets.formIntersection(active)
            failedTargets = failedTargets.filter { active.contains($0.key) }
            failureOrder.removeAll { failedTargets[$0] == nil }
            for (id, connection) in sessions where !active.contains(id) {
                connection.close()
                sessions[id] = nil
            }
        } catch {
            verified = false
        }

        if !attached && host.now > startupDeadline {
            let permanentError = failureOrder.first.flatMap { failedTargets[$0] }
            if !watching || !owned || permanentError != nil || (transientError != nil && host.now >= retryDeadline) {
                throw AttachError(description: "网易云音乐已打开，但未能连接它的网页界面。" + (permanentError ?? transientError ?? ""))
            }
            if retryDelay == 1000 { host.log("网易云网页尚未就绪，继续等待。") }
            retryDelay = min(retryDelay * 2, 8000)
            verified = false
        }
        await host.sleep(milliseconds: attached ? 1000 : retryDelay)
    }
}
