/**
 * [INPUT]: src/attach-loop.swift、src/cdp-connection.swift、src/page-bridges.swift。虚拟时钟与内存 DevTools 连接替换系统调用。
 * [OUTPUT]: 验证监听模式的首次接管、退避和退出，后续目标的错误隔离与限频日志，独立启动的时限、已有会话保护、重开会话的启动时间、
 *           手动检查的转交条件、登记前暂错可重试、登记后错误不重复登记、参数与 argv 解析、状态文件版本校验。失败时以非零状态退出。
 * [POS]: build.zsh 在编译 attach-player 前运行。不联网，不启动进程。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import Foundation

var failures: [String] = []
func expect(_ condition: Bool, _ message: String) { if !condition { failures.append(message) } }

struct Scenario {
    var ready = Double.infinity, close = Double.infinity, parentGone = Double.infinity
    var owns = true, standalone = false, existing = false, wrongPort = false, reopened = false, allowCheck = false
    var permanentPath: String? = nil
    var openFailsUntil = 0.0
    var transientPath: String? = nil
    var evaluationFails = false
    var listing: (([String: Any]) -> [Any])? = nil
}

@MainActor final class FakeBridges: PageBridges {
    let host: FakeHost
    init(host: FakeHost) { self.host = host }
    // 模拟页面在接管后立即点按版本行。
    func connect(_ connection: CDPConnection) { host.requestCheck?() }
    func stop() { host.cleanup.append("bridges") }
}

@MainActor final class FakeSocket: CDPSocket {
    let host: FakeHost
    let path: String
    private var inbox: [String] = []
    private var waiter: CheckedContinuation<String, Error>?
    private var closed = false

    init(host: FakeHost, path: String) { self.host = host; self.path = path }

    func open() async throws {
        host.attempts.append(host.time)
        host.paths.append(path)
        if host.time < host.scenario.openFailsUntil || (path == host.scenario.transientPath && host.time < 3000) {
            throw RetryableAttachError(description: "无法连接 DevTools")
        }
    }

    func send(_ text: String) {
        let message = try! JSONSerialization.jsonObject(with: Data(text.utf8)) as! [String: Any]
        let id = message["id"] as! Int, method = message["method"] as! String
        if method == "Page.addScriptToEvaluateOnNewDocument" { host.registrations += 1 }
        var reply: [String: Any] = ["id": id, "result": [String: Any]()]
        if method == "Page.enable" && path == host.scenario.permanentPath { reply = ["id": id, "error": ["message": "后续脚本失败\n细节"]] }
        if method == "Runtime.evaluate" && host.scenario.evaluationFails { reply["result"] = ["exceptionDetails": ["text": "语法错误"]] }
        let response = jsonText(reply)
        if let waiter { self.waiter = nil; waiter.resume(returning: response) } else { inbox.append(response) }
    }

    func receive() async throws -> String {
        if closed { throw RetryableAttachError(description: "closed") }
        if !inbox.isEmpty { return inbox.removeFirst() }
        return try await withCheckedThrowingContinuation { waiter = $0 }
    }

    func close() {
        closed = true
        host.cleanup.append("socket")
        waiter?.resume(throwing: RetryableAttachError(description: "closed"))
        waiter = nil
    }
}

@MainActor final class FakeHost: AttachHost {
    let scenario: Scenario
    var time = 0.0
    var attempts: [Double] = [], paths: [String] = [], output: [String] = [], logs: [String] = []
    var cleanup: [String] = [], waits: [Double] = [], selected: [[Int32]] = [], signals: [Int32] = []
    var registrations = 0
    var requestCheck: (() -> Void)?
    let target: [String: Any] = ["type": "page", "id": "one", "url": "orpheus:fixture",
                                 "webSocketDebuggerUrl": "ws://127.0.0.1:3456/devtools/page/one"]

    init(_ scenario: Scenario) { self.scenario = scenario }

    var now: Double { time }
    func sleep(milliseconds: Double) async { waits.append(milliseconds); time += milliseconds; await Task.yield() }
    var parentPID: pid_t { time >= scenario.parentGone ? 1 : 77 }
    func alive(_ pid: pid_t) -> Bool { time < scenario.close && time < 90000 }
    func selectPlayer(watchPID: pid_t, existing: Bool) async throws -> Player? {
        selected.append([watchPID, existing ? 1 : 0])
        if scenario.existing { return nil }
        return scenario.reopened ? Player(pid: 456, port: 3456, launched: 3.125) : Player(pid: 123, port: 3456)
    }
    func hostVersion() -> String { "3.1.12" }
    func playerArguments(_ pid: pid_t) -> [String]? {
        ["/fixture", "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=" + (scenario.wrongPort ? "3457" : "3456")]
    }
    func ownsListener(pid: pid_t, port: Int) -> Bool { scenario.owns }
    func listTargets(port: Int) async throws -> Any { time >= scenario.ready ? (scenario.listing?(target) ?? [target]) : [Any]() }
    func socket(for url: URL) -> CDPSocket { FakeSocket(host: self, path: url.path) }
    func pageSource() throws -> String { "" }
    func startBridges(pid: pid_t, requestCheck: (() -> Void)?) -> PageBridges {
        self.requestCheck = requestCheck
        return FakeBridges(host: self)
    }
    func signalParent(_ pid: pid_t) { signals.append(pid) }
    func emit(_ line: String) { output.append(line) }
    func log(_ message: String) { logs.append(message) }
}

@MainActor func startup(_ scenario: Scenario) async -> (host: FakeHost, error: String?) {
    let host = FakeHost(scenario)
    var options = AttachOptions()
    if !scenario.standalone {
        options.watchPID = 123
        options.existing = scenario.existing
        options.updateCheck = scenario.allowCheck
    }
    do { try await runAttach(options, host: host); return (host, nil) } catch { return (host, String(describing: error)) }
}

func second(_ target: [String: Any], id: String = "two") -> [String: Any] {
    var copy = target
    copy["id"] = id
    copy["webSocketDebuggerUrl"] = "ws://127.0.0.1:3456/devtools/page/" + id
    return copy
}

@MainActor func runAll() async {
    for ready in [0.0, 20000, 22000] {
        let (host, error) = await startup(Scenario(ready: ready, close: 30000))
        let name = "N01–N03 第 \(Int(ready / 1000)) 秒就绪"
        expect(error == nil, name + "：不应报错 \(error ?? "")")
        expect(host.attempts.count == 1 && host.attempts[0] >= ready, name + "：应只接管一次")
        expect(host.output == ["WATCHED_PID 123", "ATTACHED_PID 123"], name + "：输出 \(host.output)")
        expect(host.cleanup == ["socket", "bridges"], name + "：清理 \(host.cleanup)")
    }

    for end in [Scenario(close: 45000), Scenario(parentGone: 45000)] {
        let (host, error) = await startup(end)
        expect(error == nil && host.selected == [[123, 0]] && host.output == ["WATCHED_PID 123"], "W10：退出状态不对")
        expect(host.cleanup == ["bridges"], "W10：清理 \(host.cleanup)")
        expect(host.waits.contains(8000) && host.waits.allSatisfy { $0 >= 1000 && $0 <= 8000 }, "W10：退避 \(host.waits)")
    }

    for scenario in [Scenario(standalone: true), Scenario(owns: false), Scenario(ready: 0, permanentPath: "/devtools/page/one")] {
        let (host, error) = await startup(scenario)
        expect(error?.contains("未能连接") == true, "独立启动或永久错误应报错：\(error ?? "nil")")
        expect(host.waits.allSatisfy { $0 == 1000 }, "独立启动或永久错误不应退避：\(host.waits)")
        if scenario.permanentPath != nil { expect(host.attempts == [0], "永久错误不应重试：\(host.attempts)") }
        expect(!host.output.contains { $0.hasPrefix("ATTACHED_PID") }, "失败时不应报告接管")
    }
    expect((await startup(Scenario(wrongPort: true))).error?.contains("未接收本机端口") == true, "端口不符应报错")

    do {
        let (host, _) = await startup(Scenario(existing: true))
        expect(host.selected == [[123, 1]] && host.output.isEmpty && host.waits.isEmpty, "已有无端口会话不应进入接管循环")
    }
    do {
        let (host, _) = await startup(Scenario(ready: 0, close: 1000, reopened: true))
        expect(host.output == ["WATCHED_PID 456", "ATTACHED_PID 456 3.125"], "重开会话输出 \(host.output)")
    }

    for scenario in [Scenario(ready: 0, close: 1000), Scenario(ready: 0, close: 1000, standalone: true)] {
        let (host, _) = await startup(scenario)
        expect(host.requestCheck == nil && host.signals.isEmpty, "H2：未授权时不应转交检查")
    }
    do {
        let (host, error) = await startup(Scenario(ready: 0, close: 1000, allowCheck: true))
        expect(error == nil && host.requestCheck != nil && host.signals == [77], "H2：授权时应向父进程发信号")
    }

    do {
        let (host, error) = await startup(Scenario(ready: 21000, close: 45000, allowCheck: true, openFailsUntil: 23000))
        expect(error == nil && host.output == ["WATCHED_PID 123", "ATTACHED_PID 123"], "跨时限恢复：\(error ?? "") \(host.output)")
        expect(host.signals == [77] && host.registrations == 1 && host.attempts.count > 1, "跨时限恢复应只登记一次")
        expect(host.waits.contains(2000), "跨时限恢复应退避：\(host.waits)")
    }
    do {
        let (host, error) = await startup(Scenario(ready: 21000, openFailsUntil: .infinity))
        expect(error?.contains("无法连接 DevTools") == true, "持续故障应报错：\(error ?? "nil")")
        expect(host.output == ["WATCHED_PID 123"] && host.waits.contains(8000), "持续故障应退避")
        expect(host.waits.reduce(0, +) <= 68000, "持续故障超出时限：\(host.waits.reduce(0, +))")
    }
    do {
        let (host, error) = await startup(Scenario(ready: 0, evaluationFails: true))
        expect(error?.contains("页面脚本无法解析") == true, "执行失败应报错：\(error ?? "nil")")
        expect(host.registrations == 1 && host.attempts == [0] && host.output == ["WATCHED_PID 123"], "登记后错误不应重复登记")
    }
    do {
        let (host, error) = await startup(Scenario(ready: 0, close: 30000, permanentPath: "/devtools/page/two",
                                                   listing: { [$0, second($0)] }))
        expect(error == nil && host.output == ["WATCHED_PID 123", "ATTACHED_PID 123"], "O-03：首个页面应接管")
        expect(host.paths == ["/devtools/page/one", "/devtools/page/two"], "O-03：路径 \(host.paths)")
        expect(host.logs.count == 1 && host.logs[0].contains("two") && host.logs[0].contains("后续脚本失败")
               && !host.logs[0].contains("\n"), "O-03：日志 \(host.logs)")
    }
    do {
        let junk: ([String: Any]) -> [Any] = { one in
            var noURL = second(one, id: "no-url"); noURL["url"] = nil
            var broken = second(one, id: "broken-ws"); broken["webSocketDebuggerUrl"] = "bad address"
            var elsewhere = second(one, id: "elsewhere"); elsewhere["webSocketDebuggerUrl"] = "ws://localhost:3456/devtools/page/elsewhere"
            var web = second(one, id: "web"); web["url"] = "https://example.invalid/"
            var browser = second(one, id: "invalid-path"); browser["webSocketDebuggerUrl"] = "ws://127.0.0.1:3456/devtools/browser/x"
            var port = second(one, id: "port"); port["webSocketDebuggerUrl"] = "ws://127.0.0.1:3457/devtools/page/port"
            return [NSNull(), noURL, broken, elsewhere, web, browser, port, one]
        }
        let (host, _) = await startup(Scenario(ready: 0, close: 1000, listing: junk))
        expect(host.paths == ["/devtools/page/one"], "M6：只应接管合法页面 \(host.paths)")
        expect(host.output == ["WATCHED_PID 123", "ATTACHED_PID 123"] && host.cleanup == ["socket", "bridges"], "M6：输出或清理不对")
    }
    do {
        let (host, _) = await startup(Scenario(ready: 0, close: 5000, transientPath: "/devtools/page/two", listing: { [$0, second($0)] }))
        expect(host.registrations == 2 && host.paths.filter { $0.hasSuffix("/two") }.count == 4, "O-03：暂错应重试 \(host.paths)")
        expect(host.logs.count == 1 && host.logs[0].contains("two") && host.logs[0].contains("无法连接 DevTools"), "O-03：暂错日志 \(host.logs)")
    }

    // ============ 参数与 argv ============
    let valid: [[String]: AttachOptions] = [
        []: AttachOptions(),
        ["--watch-pid", "42"]: AttachOptions(watchPID: 42),
        ["--watch-pid", "42", "--existing", "--update-check"]: AttachOptions(watchPID: 42, existing: true, updateCheck: true),
    ]
    for (arguments, expected) in valid { expect((try? AttachOptions.parse(arguments)) == expected, "参数应有效：\(arguments)") }
    for arguments in [["--update-check"], ["--watch-pid", "0"], ["--watch-pid", "01"], ["--watch-pid", "9999999999"],
                      ["--watch-pid", "4", "--other"], ["--existing"], ["--watch-pid", "4", "--existing", "x"]] {
        expect((try? AttachOptions.parse(arguments)) == nil, "参数应无效：\(arguments)")
    }
    expect(localPort(["/x", "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=9222"]) == 9222, "应读出本机端口")
    expect(localPort(["/x", "--remote-debugging-address=0.0.0.0", "--remote-debugging-port=9222"]) == 0, "非本机地址不应接受")
    expect(localPort(["/x", "--remote-debugging-address=127.0.0.1", "--remote-debugging-port=99999"]) == 0, "越界端口不应接受")
    expect(localPort(["/x --remote-debugging-address=127.0.0.1", "--remote-debugging-port=9222"]) == 0, "参数须是独立元素")
    expect(hasDebugFlag(["/x", "--remote-debugging-pipe"]) && !hasDebugFlag(["/x", "--remote-debugging-portal"]), "调试参数识别不对")

    // ============ 官方目录 ============
    // 回归 1.0.3 在 NeteaseMusic.app 上静默跳过接管：两种拼写指向同一目录时只计一次，并还原成磁盘拼写。
    // Bundle 按路径缓存，每种标识用独立目录。
    func official(_ id: String) -> (found: String?, caseInsensitive: Bool) {
        let root = FileManager.default.temporaryDirectory.appendingPathComponent("hl-official-" + UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let contents = root.appendingPathComponent("NeteaseMusic.app/Contents")
        try? FileManager.default.createDirectory(at: contents, withIntermediateDirectories: true)
        let plist: [String: Any] = ["CFBundleIdentifier": id, "CFBundlePackageType": "APPL"]
        try? PropertyListSerialization.data(fromPropertyList: plist, format: .xml, options: 0)
            .write(to: contents.appendingPathComponent("Info.plist"))
        return (OfficialPlayer.find(in: root)?.lastPathComponent,
                FileManager.default.fileExists(atPath: root.appendingPathComponent("NetEaseMusic.app").path))
    }
    expect(official("fixture.other").found == nil, "标识不符的候选不应入选")
    let match = official(OfficialPlayer.bundleID)
    expect(match.found == "NeteaseMusic.app" || (!match.caseInsensitive && match.found == nil),
           "官方目录应还原成磁盘拼写：\(match.found ?? "nil")")

    // ============ 版本状态 ============
    let current = Data(#"{"version":"1.1.1","state":"ready","latest":"1.1.2"}"#.utf8)
    expect(readStatus(current, version: "1.1.1")["latest"] as? String == "1.1.2", "当前版本状态应保留")
    for data in [Data(#"{"version":"1.1.0","state":"ready"}"#.utf8), Data("{".utf8), nil] {
        expect(readStatus(data, version: "1.1.1")["state"] as? String == "idle", "异版本或损坏的状态应视为未检查")
    }
}

Task { @MainActor in
    await runAll()
    if failures.isEmpty { print("attach-loop：接管协议、参数解析与状态校验全部通过") }
    else { FileHandle.standardError.write(Data(("attach-loop 失败：\n" + failures.joined(separator: "\n") + "\n").utf8)); exit(1) }
    exit(0)
}
RunLoop.main.run()
