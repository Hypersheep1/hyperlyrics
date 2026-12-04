/**
 * [INPUT]: ReleaseTransport 取回 GitHub 最新发布与资产。CryptoKit、ditto、codesign 校验发布包。部署目录锁与 single-dock 共用。
 * [OUTPUT]: Updater 查询新版，核对必需程序、入口静态依赖与签名后暂存到 update/MeloLyrics.app，空闲时原子替换后台副本。状态写入 update/status.json。暂存复用与替换前复验包。检查失败时保留有效暂存的就绪状态。
 *           GitHubTransport 只走 HTTPS，拒绝降级重定向。按接收字节取消超限请求。
 * [POS]: watch-player 的更新层，不含定时与进程状态。只替换后台副本，不改登录项、Node 与 Dock。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import Foundation
import CryptoKit

struct UpdateFailure: Error, CustomStringConvertible {
    let description: String
    init(_ text: String) { description = text }
}

// ============ 传输 ============
protocol ReleaseTransport {
    func fetch(_ url: URL, limit: Int) throws -> Data
}

final class GitHubTransport: ReleaseTransport {
    private let agent: String
    private let configuration: URLSessionConfiguration

    // User-Agent 只带产品名和版本号，不带任何账号或设备信息。
    init(version: String, configuration: URLSessionConfiguration = .ephemeral) {
        agent = "MeloLyrics/" + version
        configuration.timeoutIntervalForRequest = 30
        configuration.timeoutIntervalForResource = 300
        self.configuration = configuration
    }

    func fetch(_ url: URL, limit: Int) throws -> Data {
        guard url.scheme == "https" else { throw UpdateFailure("更新地址必须使用 HTTPS：" + url.absoluteString) }
        var request = URLRequest(url: url)
        request.setValue(agent, forHTTPHeaderField: "User-Agent")
        if url.host == "api.github.com" { request.setValue("application/vnd.github+json", forHTTPHeaderField: "Accept") }
        let receiver = BoundedResponse(limit: limit)
        let session = URLSession(configuration: configuration, delegate: receiver, delegateQueue: nil)
        defer { session.finishTasksAndInvalidate() }
        session.dataTask(with: request).resume()
        return try receiver.wait()
    }
}

// URLSession 串行调用此委托。接收结果只在完成信号发出后跨线程读取。
private final class BoundedResponse: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    private let limit: Int
    private let done = DispatchSemaphore(value: 0)
    private var data = Data()
    private var failure: Error?

    init(limit: Int) { self.limit = limit }

    func wait() throws -> Data {
        done.wait()
        if let failure { throw failure }
        return data
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive response: URLResponse,
                    completionHandler: @escaping (URLSession.ResponseDisposition) -> Void) {
        if let http = response as? HTTPURLResponse, http.url?.scheme == "https" {
            if http.statusCode != 200 {
                failure = UpdateFailure("GitHub 返回 \(http.statusCode)：" + (http.url?.absoluteString ?? ""))
            } else if response.expectedContentLength > Int64(limit) {
                failure = UpdateFailure("更新响应声明长度超过上限（\(limit) 字节），已取消。")
            }
        } else {
            failure = UpdateFailure("更新服务器没有返回 HTTPS 响应。")
        }
        completionHandler(failure == nil ? .allow : .cancel)
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive chunk: Data) {
        guard failure == nil else { return }
        guard chunk.count <= limit - data.count else {
            failure = UpdateFailure("更新响应累计长度超过上限（\(limit) 字节），已取消。")
            dataTask.cancel()
            return
        }
        data.append(chunk)
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        if failure == nil { failure = error }
        done.signal()
    }

    // 发布资产会从 github.com 重定向到下载域名。拒绝任何降级到 HTTP 的跳转。
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(request.url?.scheme == "https" ? request : nil)
    }
}

// ============ 更新 ============
final class Updater {
    static let feed = URL(string: "https://api.github.com/repos/Hypersheep1/melolyrics/releases/latest")!
    static let bundleID = "io.github.hypersheep1.hyperlyrics"
    static let archiveLimit = 64 << 20

    struct Release { let version: String; let archive: URL; let checksum: URL; let digest: String? }

    let installed: URL
    let root: URL
    let version: String
    private let transport: ReleaseTransport
    private let fm = FileManager.default
    var staged: URL { root.appendingPathComponent("MeloLyrics.app", isDirectory: true) }
    var statusFile: URL { root.appendingPathComponent("status.json") }
    private var support: URL { installed.deletingLastPathComponent() }

    init(installed: URL, transport: ReleaseTransport) throws {
        guard let version = Updater.version(of: installed) else { throw UpdateFailure("无法读取后台副本的版本：" + installed.path) }
        self.installed = installed
        self.root = installed.deletingLastPathComponent().appendingPathComponent("update", isDirectory: true)
        self.version = version
        self.transport = transport
    }

    // 直接读 Info.plist。Bundle 按路径缓存，替换后会返回旧版本。
    static func version(of app: URL, bundleID expected: String = bundleID) -> String? {
        guard let data = try? Data(contentsOf: app.appendingPathComponent("Contents/Info.plist")),
              let info = try? PropertyListSerialization.propertyList(from: data, format: nil) as? [String: Any],
              info["CFBundleIdentifier"] as? String == expected else { return nil }
        return info["CFBundleShortVersionString"] as? String
    }

    static func newer(_ candidate: String, than current: String) -> Bool {
        let a = candidate.split(separator: ".").map { Int($0) ?? 0 }, b = current.split(separator: ".").map { Int($0) ?? 0 }
        for i in 0..<max(a.count, b.count) {
            let x = i < a.count ? a[i] : 0, y = i < b.count ? b[i] : 0
            if x != y { return x > y }
        }
        return false
    }

    func write(_ state: String, latest: String? = nil, message: String? = nil) {
        var status: [String: Any] = ["version": version, "state": state, "checked": ISO8601DateFormatter().string(from: Date())]
        if let latest { status["latest"] = latest }
        if let message { status["message"] = message }
        guard let data = try? JSONSerialization.data(withJSONObject: status, options: [.sortedKeys]) else { return }
        try? fm.createDirectory(at: root, withIntermediateDirectories: true)
        try? data.write(to: statusFile, options: .atomic)
    }

    /// 监听器启动时调用。保留仍比当前新的暂存版，清掉其余残留。
    func prepare(automatic: Bool) {
        if let entries = try? fm.contentsOfDirectory(atPath: root.path) {
            for name in entries where name.hasPrefix(".download-") { try? fm.removeItem(at: root.appendingPathComponent(name)) }
        }
        if let next = readyVersion() { write("ready", latest: next); return }
        discardStaged()
        write(automatic ? "idle" : "off")
    }

    /// 查询最新发布。新版通过校验后暂存，返回其版本。已是最新时返回 nil。
    @discardableResult
    func check() throws -> String? {
        write("checking")
        let release = try latest()
        guard Updater.newer(release.version, than: version) else {
            discardStaged()
            write("current", latest: release.version)
            return nil
        }
        if readyVersion() != release.version {
            write("downloading", latest: release.version)
            try stage(release)
        }
        write("ready", latest: release.version)
        return release.version
    }

    func fail(_ error: Error) {
        if let next = readyVersion() {
            write("ready", latest: next)
        } else {
            write("failed", message: String(describing: error))
        }
    }

    func latest() throws -> Release {
        let data = try transport.fetch(Updater.feed, limit: Updater.archiveLimit)
        guard let json = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              let tag = json["tag_name"] as? String, tag.range(of: #"^v\d+\.\d+\.\d+$"#, options: .regularExpression) != nil,
              let assets = json["assets"] as? [[String: Any]] else { throw UpdateFailure("GitHub 发布信息格式无效。") }
        let version = String(tag.dropFirst()), name = "MeloLyrics-\(version)-macOS-universal.zip"
        func link(_ asset: String) -> (URL, [String: Any])? {
            guard let entry = assets.first(where: { $0["name"] as? String == asset }),
                  let url = (entry["browser_download_url"] as? String).flatMap(URL.init(string:)), url.scheme == "https" else { return nil }
            return (url, entry)
        }
        guard let (archive, entry) = link(name), let (checksum, _) = link(name + ".sha256") else {
            throw UpdateFailure("最新发布 \(tag) 缺少 \(name) 或它的 HTTPS 校验文件。")
        }
        let digest = (entry["digest"] as? String).flatMap { $0.hasPrefix("sha256:") ? String($0.dropFirst(7)).lowercased() : nil }
        return Release(version: version, archive: archive, checksum: checksum, digest: digest)
    }

    func stage(_ release: Release) throws {
        let name = "MeloLyrics-\(release.version)-macOS-universal.zip"
        let archive = try transport.fetch(release.archive, limit: Updater.archiveLimit)
        guard archive.count <= Updater.archiveLimit else { throw UpdateFailure("发布包超过 64 MB，已丢弃。") }
        let fields = String(decoding: try transport.fetch(release.checksum, limit: Updater.archiveLimit), as: UTF8.self).split(whereSeparator: \.isWhitespace)
        let hash = SHA256.hash(data: archive).map { String(format: "%02x", $0) }.joined()
        guard fields.count == 2, fields[0].lowercased() == hash, fields[1] == name, release.digest == nil || release.digest == hash else {
            throw UpdateFailure("发布包的 SHA-256 与校验文件不一致，已丢弃。")
        }
        try fm.createDirectory(at: root, withIntermediateDirectories: true)
        let work = root.appendingPathComponent(".download-" + UUID().uuidString, isDirectory: true)
        try fm.createDirectory(at: work, withIntermediateDirectories: false)
        defer { try? fm.removeItem(at: work) }
        let zip = work.appendingPathComponent(name), unpacked = work.appendingPathComponent("unpacked", isDirectory: true)
        try archive.write(to: zip)
        try Updater.run("/usr/bin/ditto", ["-x", "-k", zip.path, unpacked.path])
        let app = unpacked.appendingPathComponent("MeloLyrics.app", isDirectory: true)
        guard try validatedVersion(of: app) == release.version else {
            throw UpdateFailure("发布包中的 MeloLyrics.app 版本不符，已丢弃。")
        }
        // 下载不经浏览器，通常没有隔离标记。签名校验通过后仍清理一次，后台助手不会被逐个拦截。
        _ = try? Updater.run("/usr/bin/xattr", ["-dr", "com.apple.quarantine", app.path])
        discardStaged()
        try fm.moveItem(at: app, to: staged)
    }

    private func validatedVersion(of app: URL) throws -> String {
        func require(_ relativePath: String, type: FileAttributeType) throws -> String {
            let path = relativePath.isEmpty ? app.path : app.appendingPathComponent(relativePath).path
            guard (try? fm.attributesOfItem(atPath: path)[.type]) as? FileAttributeType == type else {
                throw UpdateFailure("更新包缺少预期类型的文件或目录：" + (relativePath.isEmpty ? app.lastPathComponent : relativePath))
            }
            return path
        }

        for directory in ["", "Contents", "Contents/MacOS", "Contents/Resources"] {
            _ = try require(directory, type: .typeDirectory)
        }
        _ = try require("Contents/Info.plist", type: .typeRegular)
        guard let next = Updater.version(of: app) else {
            throw UpdateFailure("更新包的应用标识或版本无效。")
        }
        for name in ["launch", "watch-player", "single-dock", "render-symbols", "glass-controls"] {
            let path = try require("Contents/MacOS/" + name, type: .typeRegular)
            guard fm.isExecutableFile(atPath: path) else { throw UpdateFailure("更新包内的程序不可执行：" + name) }
        }
        try Updater.run("/usr/bin/codesign", ["--verify", "--deep", "--strict", app.path])

        // build.zsh 将模块平铺到 Resources。沿用顶格、单行的同目录静态导入和转导出。
        let imports = try NSRegularExpression(
            pattern: #"(?m)^(?:import[ \t]+(?:[^'"\r\n]+[ \t]+from[ \t]+)?|export[ \t]+[^'"\r\n]+[ \t]+from[ \t]+)(['"])\./([A-Za-z0-9_-]+\.mjs)\1"#
        )
        var pending = ["apply-fonts.mjs"]
        var checked = Set<String>()
        while let name = pending.popLast() {
            guard checked.insert(name).inserted else { continue }
            let path = try require("Contents/Resources/" + name, type: .typeRegular)
            let source = try String(contentsOfFile: path, encoding: .utf8)
            for match in imports.matches(in: source, range: NSRange(source.startIndex..., in: source)) {
                if let module = Range(match.range(at: 2), in: source) {
                    pending.append(String(source[module]))
                }
            }
        }
        return next
    }

    private func readyVersion() -> String? {
        guard let next = try? validatedVersion(of: staged), Updater.newer(next, than: version) else { return nil }
        return next
    }

    /// 用暂存版原子替换后台副本，返回新版本。调用方保证网易云与字体脚本均未运行。
    func apply() throws -> String? {
        guard (try? fm.attributesOfItem(atPath: staged.path)) != nil else { return nil }
        let fd = open(support.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW)
        guard fd >= 0 else { throw UpdateFailure("无法打开部署目录：" + support.path) }
        defer { close(fd) }
        guard flock(fd, LOCK_EX | LOCK_NB) == 0 else { throw UpdateFailure("安装或卸载正在进行，稍后再替换。") }
        guard let current = Updater.version(of: installed) else {
            throw UpdateFailure("无法读取替换前的后台副本版本：" + installed.path)
        }
        let next: String
        do {
            next = try validatedVersion(of: staged)
        } catch {
            discardStaged()
            write("failed", message: String(describing: error))
            throw error
        }
        guard Updater.newer(next, than: current) else {
            discardStaged()
            write("current", latest: current)
            return nil
        }
        guard renamex_np(staged.path, installed.path, UInt32(RENAME_SWAP)) == 0 else {
            throw UpdateFailure("替换后台副本失败：" + String(cString: strerror(errno)))
        }
        discardStaged()
        return next
    }

    private func discardStaged() {
        if (try? staged.checkResourceIsReachable()) == true { try? fm.removeItem(at: staged) }
    }

    @discardableResult
    static func run(_ executable: String, _ args: [String]) throws -> String {
        let proc = Process(), pipe = Pipe()
        proc.executableURL = URL(fileURLWithPath: executable)
        proc.arguments = args
        proc.standardOutput = pipe
        proc.standardError = pipe
        try proc.run()
        let output = String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
        proc.waitUntilExit()
        guard proc.terminationStatus == 0 else { throw UpdateFailure(executable + " 失败：" + output) }
        return output
    }
}
