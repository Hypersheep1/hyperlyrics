/**
 * [INPUT]: cdp-connection.swift 提供已注入页面的指令通道与绑定回调。MacOS/glass-controls 弹出系统菜单。watch-player 写入 update/status.json。
 * [OUTPUT]: GlassBridge 把页面的「更多」请求交给 AppKit 菜单，按请求序号回传选择，助手不可用时让页面退回网页菜单。
 *           UpdateBridge 每秒读取状态文件，变化时经 window.__hlUpdate 推送，页面请求检查时调用 requestCheck。readStatus 只认当前版本的状态。
 *           Bridges 组合两者，供 attach-loop.swift 使用。
 * [POS]: attach-player 的页面侧桥。只读本机文件，不联网。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import Foundation

// ============ 系统菜单 ============
@MainActor final class GlassBridge {
    private let helper = Process()
    private let input = Pipe()
    private let output = Pipe()
    private var connections: [ObjectIdentifier: CDPConnection] = [:]
    private var requests: [Int: CDPConnection] = [:]
    private var ready = false
    private var running = false
    private var buffer = Data()
    private var serial = 0

    init(binary: URL, pid: pid_t) {
        guard FileManager.default.isExecutableFile(atPath: binary.path) else { return }
        helper.executableURL = binary
        helper.arguments = [String(pid)]
        helper.standardInput = input
        helper.standardOutput = output
        helper.standardError = FileHandle.nullDevice
        output.fileHandleForReading.readabilityHandler = { [weak self] handle in
            let chunk = handle.availableData
            DispatchQueue.main.async { self?.receive(chunk) }
        }
        helper.terminationHandler = { [weak self] _ in DispatchQueue.main.async { self?.unavailable() } }
        do { try helper.run(); running = true } catch { output.fileHandleForReading.readabilityHandler = nil }
    }

    // 正播放的旧页面退回内置网页标签，等下次打开再载入新版组件。
    private func toggle(_ connection: CDPConnection, _ on: Bool) {
        connection.evaluate("window.__hlMenuReady ? window.__hlMenuReady(\(on)) : window.__hlGlass?.(false)")
    }

    private func reply(_ connection: CDPConnection, _ result: Any) {
        connection.evaluate("window.__hlMenuReply?.(\(jsonText(result)))")
    }

    private func receive(_ chunk: Data) {
        if chunk.isEmpty { output.fileHandleForReading.readabilityHandler = nil; return }
        buffer.append(chunk)
        while let end = buffer.firstIndex(of: 0x0A) {
            let line = Data(buffer[buffer.startIndex..<end])
            buffer.removeSubrange(buffer.startIndex...end)
            guard let message = (try? JSONSerialization.jsonObject(with: line)) as? [String: Any] else { continue }
            if message["ready"] as? Bool == true {
                ready = true
                for connection in connections.values { toggle(connection, true) }
            } else if let id = message["id"] as? Int, let owner = requests.removeValue(forKey: id) {
                reply(owner, message)
            }
        }
    }

    private func unavailable() {
        ready = false
        running = false
        for owner in requests.values { reply(owner, ["fallback": true]) }
        requests = [:]
        for connection in connections.values { toggle(connection, false) }
    }

    func connect(_ connection: CDPConnection) {
        let key = ObjectIdentifier(connection)
        connections[key] = connection
        connection.onClose { [weak self] in
            self?.connections[key] = nil
            self?.requests = self?.requests.filter { ObjectIdentifier($0.value) != key } ?? [:]
        }
        connection.on("hlMenuRequest") { [weak self, weak connection] payload in
            guard let self, let connection else { return }
            if payload == "hello" { toggle(connection, ready); return }
            guard ready, running else { reply(connection, ["fallback": true]); return }
            guard var menu = (try? JSONSerialization.jsonObject(with: Data(payload.utf8))) as? [String: Any] else { return }
            serial += 1
            menu["id"] = serial
            requests[serial] = connection
            do { try input.fileHandleForWriting.write(contentsOf: Data((jsonText(menu) + "\n").utf8)) } catch {
                requests[serial] = nil
                reply(connection, ["fallback": true])
            }
        }
        connection.command("Runtime.addBinding", ["name": "hlMenuRequest"])
        toggle(connection, ready)
    }

    func stop() {
        output.fileHandleForReading.readabilityHandler = nil
        try? input.fileHandleForWriting.close()
        if helper.isRunning { helper.terminate() }
    }
}

// ============ 版本状态 ============
let statusFile = FileManager.default.homeDirectoryForCurrentUser
    .appendingPathComponent("Library/Application Support/io.github.hypersheep1.hyperlyrics/update/status.json")

/// 状态文件属于正在运行的监听器。版本不一致说明它来自另一份副本，按未检查处理。
func readStatus(_ data: Data?, version: String) -> [String: Any] {
    if let data, let status = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
       status["version"] as? String == version, status["state"] is String { return status }
    return ["version": version, "state": "idle"]
}

@MainActor final class UpdateBridge {
    private let file: URL
    private let version: String
    private let requestCheck: (() -> Void)?
    private var connections: [ObjectIdentifier: CDPConnection] = [:]
    private var data: Data?
    private var status: [String: Any]
    private var timer: Timer?

    init(file: URL = statusFile, version: String, requestCheck: (() -> Void)?, interval: TimeInterval = 1) {
        self.file = file
        self.version = version
        self.requestCheck = requestCheck
        data = try? Data(contentsOf: file)
        status = readStatus(data, version: version)
        // 监听器整文件替换状态。按路径轮询，文件尚不存在时也能等到它出现。
        timer = Timer.scheduledTimer(withTimeInterval: interval, repeats: true) { [weak self] _ in
            DispatchQueue.main.async { self?.poll() }
        }
    }

    func poll() {
        let next = try? Data(contentsOf: file)
        guard next != data else { return }
        data = next
        status = readStatus(next, version: version)
        for connection in connections.values { push(connection) }
    }

    private func push(_ connection: CDPConnection) {
        var payload = status
        payload["canCheck"] = requestCheck != nil
        connection.evaluate("window.__hlUpdate?.(\(jsonText(payload)))")
    }

    func connect(_ connection: CDPConnection) {
        let key = ObjectIdentifier(connection)
        connections[key] = connection
        connection.onClose { [weak self] in self?.connections[key] = nil }
        connection.on("hlUpdateRequest") { [weak self, weak connection] payload in
            guard let self, let connection else { return }
            if payload == "check" { requestCheck?() } else if payload == "hello" { push(connection) }
        }
        connection.command("Runtime.addBinding", ["name": "hlUpdateRequest"])
        push(connection)
    }

    func stop() {
        timer?.invalidate()
        connections = [:]
    }
}

@MainActor final class Bridges: PageBridges {
    let glass: GlassBridge
    let updates: UpdateBridge

    init(glass: GlassBridge, updates: UpdateBridge) {
        self.glass = glass
        self.updates = updates
    }

    func connect(_ connection: CDPConnection) {
        glass.connect(connection)
        updates.connect(connection)
    }

    func stop() {
        glass.stop()
        updates.stop()
    }
}
