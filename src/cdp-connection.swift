/**
 * [INPUT]: CDPSocket 提供一条已建立或可建立的 DevTools 文本连接。attach-player.swift 提供系统 WebSocket，测试提供内存连接。
 * [OUTPUT]: CDPConnection 按序号配对指令与回复，分发 Runtime.bindingCalled。attachPage 按固定顺序登记并执行页面脚本。
 *           RetryableAttachError 表示脚本登记前的暂时故障。AttachError 表示不可重试的失败。
 * [POS]: attach-loop.swift 的页面接管单元，page-bridges.swift 的指令通道。全部运行在主线程，不直接接触网络。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import Foundation

struct RetryableAttachError: Error, CustomStringConvertible { let description: String }
struct AttachError: Error, CustomStringConvertible { let description: String }

/// 一条 DevTools 文本连接。open 失败时抛出 RetryableAttachError。receive 在连接关闭后抛出错误。
@MainActor protocol CDPSocket: AnyObject {
    func open() async throws
    func send(_ text: String)
    func receive() async throws -> String
    func close()
}

/// 日志不得换行，且有长度上限，避免页面文本伪造日志行。
func singleLine(_ text: String, limit: Int) -> String {
    String(text.replacingOccurrences(of: "\r", with: " ").replacingOccurrences(of: "\n", with: " ").prefix(limit))
}

func jsonText(_ object: Any) -> String {
    guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.fragmentsAllowed]) else { return "null" }
    return String(decoding: data, as: UTF8.self)
}

@MainActor final class CDPConnection {
    typealias Binding = (_ payload: String) -> Void

    private let socket: CDPSocket
    private let timeout: Duration
    private var serial = 0
    private var pending: [Int: CheckedContinuation<[String: Any], Error>] = [:]
    private var timers: [Int: Task<Void, Never>] = [:]
    private var bindings: [String: [Binding]] = [:]
    private var closeHandlers: [() -> Void] = []
    /// 登记脚本的指令发出后，超时无法证明脚本未安装。此后超时按永久错误处理，避免重复注入。
    var canRetry = true
    private(set) var isOpen = false

    init(socket: CDPSocket, timeout: Duration = .seconds(3)) {
        self.socket = socket
        self.timeout = timeout
    }

    func start() {
        isOpen = true
        Task { [self] in
            while isOpen, let text = try? await socket.receive() { dispatch(text) }
            close()
        }
    }

    func on(_ name: String, _ handler: @escaping Binding) { bindings[name, default: []].append(handler) }
    func onClose(_ handler: @escaping () -> Void) { closeHandlers.append(handler) }

    /// 等待回复的指令。超时与 CDP 错误都会抛出。
    func call(_ method: String, _ params: [String: Any] = [:]) async throws -> [String: Any] {
        guard isOpen else { throw RetryableAttachError(description: "DevTools 连接已关闭") }
        serial += 1
        let id = serial
        let retryable = canRetry
        return try await withCheckedThrowingContinuation { continuation in
            pending[id] = continuation
            timers[id] = Task { [self, timeout] in
                try? await Task.sleep(for: timeout)
                guard !Task.isCancelled else { return }
                let message = method + " 超时"
                finish(id, .failure(retryable ? RetryableAttachError(description: message) : AttachError(description: message)))
            }
            socket.send(jsonText(["id": id, "method": method, "params": params]))
        }
    }

    /// 不等待回复的指令。连接已关闭时丢弃。
    func command(_ method: String, _ params: [String: Any] = [:]) {
        guard isOpen else { return }
        serial += 1
        socket.send(jsonText(["id": serial, "method": method, "params": params]))
    }

    func evaluate(_ expression: String) { command("Runtime.evaluate", ["expression": expression]) }

    func close() {
        guard isOpen else { return }
        isOpen = false
        socket.close()
        let message = "DevTools 连接已关闭"
        let failure: Error = canRetry ? RetryableAttachError(description: message) : AttachError(description: message)
        for id in Array(pending.keys) { finish(id, .failure(failure)) }
        let handlers = closeHandlers
        closeHandlers = []
        bindings = [:]
        for handler in handlers { handler() }
    }

    private func finish(_ id: Int, _ result: Result<[String: Any], Error>) {
        timers.removeValue(forKey: id)?.cancel()
        pending.removeValue(forKey: id)?.resume(with: result)
    }

    private func dispatch(_ text: String) {
        guard let message = (try? JSONSerialization.jsonObject(with: Data(text.utf8))) as? [String: Any] else { return }
        if message["method"] as? String == "Runtime.bindingCalled",
           let params = message["params"] as? [String: Any], let name = params["name"] as? String {
            let payload = params["payload"] as? String ?? ""
            for handler in bindings[name] ?? [] { handler(payload) }
        }
        guard let id = message["id"] as? Int, pending[id] != nil else { return }
        if let error = message["error"] as? [String: Any] {
            finish(id, .failure(AttachError(description: error["message"] as? String ?? "DevTools 返回错误")))
        } else {
            finish(id, .success(message["result"] as? [String: Any] ?? [:]))
        }
    }
}

/// 连接页面，登记新文档脚本并立即执行一次。CEF 只在 Page 域启用后执行新文档脚本，缺少此步时页面重载会丢失定制界面。
@MainActor func attachPage(_ socket: CDPSocket, source: String, log: @escaping (String) -> Void,
                           timeout: Duration = .seconds(3)) async throws -> CDPConnection {
    do { try await socket.open() } catch let error as RetryableAttachError { throw error } catch {
        throw RetryableAttachError(description: "无法连接 DevTools")
    }
    let connection = CDPConnection(socket: socket, timeout: timeout)
    connection.on("hlModuleFailed") { payload in log(singleLine(payload, limit: 540)) }
    connection.start()
    do {
        _ = try await connection.call("Page.enable")
        _ = try await connection.call("Runtime.enable")
        _ = try await connection.call("Runtime.addBinding", ["name": "hlModuleFailed"])
        connection.canRetry = false
        _ = try await connection.call("Page.addScriptToEvaluateOnNewDocument", ["source": source])
        let evaluation = try await connection.call("Runtime.evaluate", ["expression": source, "returnByValue": true])
        if let details = evaluation["exceptionDetails"] as? [String: Any] {
            let exception = (details["exception"] as? [String: Any])?["description"] as? String
            throw AttachError(description: "页面脚本无法解析：" + (exception ?? details["text"] as? String ?? ""))
        }
        return connection
    } catch {
        connection.close()
        throw error
    }
}
