/**
 * [INPUT]: src/updater.swift。ditto 与 codesign 生成临时的签名应用和发布包。假传输层按地址返回本地数据。URLProtocol 提供内存响应。
 * [OUTPUT]: 验证暂存、原子替换、新旧模块布局、缺直接或间接依赖、校验和不符、标识不符、同版本、HTTP 地址、接收限额、暂存复验、离线状态与部署锁占用。失败时以非零状态退出。
 * [POS]: build.zsh 在编译助手前运行。不联网，只写临时目录。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import Foundation
import CryptoKit

let fm = FileManager.default
let sandbox = fm.temporaryDirectory.appendingPathComponent("hl-updater-" + UUID().uuidString, isDirectory: true)
var failures: [String] = []
func expect(_ condition: Bool, _ message: String) { if !condition { failures.append(message) } }

struct FakeTransport: ReleaseTransport {
    var files: [String: Data]
    func fetch(_ url: URL, limit: Int) throws -> Data {
        guard let data = files[url.absoluteString] else { throw UpdateFailure("404 " + url.absoluteString) }
        return data
    }
}

// 在 URLSession 内存响应中提供普通的两个数据块。
final class MemoryResponse: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let url = request.url else { return }
        let headers = url.path == "/known" ? ["Content-Length": "6"] : [:]
        let status = url.path == "/status" ? 404 : 200
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: "HTTP/1.1", headerFields: headers)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data("abc".utf8))
        client?.urlProtocol(self, didLoad: Data("def".utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

func testTransportLimits() throws {
    let config = URLSessionConfiguration.ephemeral
    config.protocolClasses = [MemoryResponse.self]
    let transport = GitHubTransport(version: "1.0.3", configuration: config)
    for path in ["known", "unknown"] {
        let url = URL(string: "https://example.invalid/" + path)!
        expect(try transport.fetch(url, limit: 6) == Data("abcdef".utf8), "23：恰好达到上限的响应不完整（" + path + "）")
        do {
            _ = try transport.fetch(url, limit: 5)
            expect(false, "23：超出小测试阈值的响应未取消（" + path + "）")
        } catch {
            let limitKind = path == "known" ? "声明长度" : "累计长度"
            let message = String(describing: error)
            expect(message.contains(limitKind) && message.contains("5 字节"),
                   "23：没有从预期的限额检查取消（" + path + "）：" + message)
        }
    }
    do {
        _ = try transport.fetch(URL(string: "https://example.invalid/status")!, limit: 6)
        expect(false, "23：HTTP 404 响应被接受")
    } catch {
        expect(String(describing: error).contains("404"), "23：未保留 HTTP 状态错误")
    }
}

// 生成带指定标识和版本的最小签名应用。
func makeApp(at app: URL, version: String, id: String = Updater.bundleID, missingModule: String? = nil, splitModules: Bool = false) throws {
    let macos = app.appendingPathComponent("Contents/MacOS", isDirectory: true)
    try fm.createDirectory(at: macos, withIntermediateDirectories: true)
    let info: [String: Any] = ["CFBundleIdentifier": id, "CFBundleShortVersionString": version, "CFBundleExecutable": "launch",
                               "CFBundlePackageType": "APPL"]
    try PropertyListSerialization.data(fromPropertyList: info, format: .xml, options: 0)
        .write(to: app.appendingPathComponent("Contents/Info.plist"))
    for name in ["launch", "watch-player", "single-dock", "render-symbols", "glass-controls"] {
        try fm.copyItem(atPath: "/usr/bin/true", toPath: macos.appendingPathComponent(name).path)
    }
    let resources = app.appendingPathComponent("Contents/Resources", isDirectory: true)
    try fm.createDirectory(at: resources, withIntermediateDirectories: false)
    var modules = ["backdrop", "beat-tap", "glass-bridge", "host", "lyric-motion", "playback-style",
                   "playback", "resize-guard", "update-bridge", "update-notice", "word-emphasis"]
    var imports = modules.map { "import './\($0).mjs';" }
    if splitModules {
        imports.append("import { createPlaybackArtwork } from './playback-artwork.mjs';")
        modules.append(contentsOf: ["playback-artwork", "lyric-layout"])
    }
    try Data(imports.joined(separator: "\n").utf8).write(to: resources.appendingPathComponent("apply-fonts.mjs"))
    for name in modules where name != missingModule {
        let source: String
        switch name {
        case "playback-artwork":
            source = """
                export * from "./lyric-layout.mjs";
                export function createPlaybackArtwork() {}
                """
        case "lyric-layout": source = #"import './playback-artwork.mjs';"#
        default: source = "// 测试模块"
        }
        try Data(source.utf8).write(to: resources.appendingPathComponent(name + ".mjs"))
    }
    try Updater.run("/usr/bin/codesign", ["--force", "--sign", "-", app.path])
}

// 返回发布源与资产地址到数据的映射。
func release(_ version: String, id: String = Updater.bundleID, checksum: String? = nil, scheme: String = "https", missingModule: String? = nil, splitModules: Bool = false) throws -> [String: Data] {
    let folder = sandbox.appendingPathComponent("release-" + UUID().uuidString, isDirectory: true)
    try makeApp(at: folder.appendingPathComponent("package/MeloLyrics.app"), version: version, id: id, missingModule: missingModule, splitModules: splitModules)
    let name = "MeloLyrics-\(version)-macOS-universal.zip", zip = folder.appendingPathComponent(name)
    try Updater.run("/usr/bin/ditto", ["-c", "-k", "--norsrc", "--noextattr", folder.appendingPathComponent("package").path, zip.path])
    let archive = try Data(contentsOf: zip)
    let hash = SHA256.hash(data: archive).map { String(format: "%02x", $0) }.joined()
    let base = scheme + "://example.invalid/v\(version)/"
    let feed: [String: Any] = ["tag_name": "v" + version, "assets": [
        ["name": name, "browser_download_url": base + name, "digest": "sha256:" + hash],
        ["name": name + ".sha256", "browser_download_url": base + name + ".sha256"]]]
    return [Updater.feed.absoluteString: try JSONSerialization.data(withJSONObject: feed),
            base + name: archive, base + name + ".sha256": Data(((checksum ?? hash) + "  " + name + "\n").utf8)]
}

func status(_ updater: Updater) -> [String: Any] {
    (try? JSONSerialization.jsonObject(with: Data(contentsOf: updater.statusFile))) as? [String: Any] ?? [:]
}

func scenario(_ name: String, _ body: (URL) throws -> Void) {
    let support = sandbox.appendingPathComponent(name, isDirectory: true)
    do {
        try makeApp(at: support.appendingPathComponent("MeloLyrics.app"), version: "1.0.3")
        try body(support.appendingPathComponent("MeloLyrics.app"))
    } catch { failures.append(name + "：意外错误 \(error)") }
}

try fm.createDirectory(at: sandbox, withIntermediateDirectories: true)

expect(Updater.newer("1.0.10", than: "1.0.9") && !Updater.newer("1.0.3", than: "1.0.3") && !Updater.newer("1.0.2", than: "1.0.3"),
       "版本比较没有按数字逐段进行")

scenario("staged") { installed in
    let updater = try Updater(installed: installed, transport: FakeTransport(files: try release("1.0.4")))
    expect(try updater.check() == "1.0.4" && Updater.version(of: updater.staged) == "1.0.4", "新版没有暂存")
    expect(status(updater)["state"] as? String == "ready" && status(updater)["latest"] as? String == "1.0.4", "暂存后状态不是 ready")
    expect(Updater.version(of: installed) == "1.0.3", "检查阶段改动了后台副本")
    expect(try updater.apply() == "1.0.4" && Updater.version(of: installed) == "1.0.4", "空闲时没有替换后台副本")
    expect(!fm.fileExists(atPath: updater.staged.path), "替换后仍留有旧副本")
    try Updater.run("/usr/bin/codesign", ["--verify", "--deep", "--strict", installed.path])
}

scenario("checksum") { installed in
    let updater = try Updater(installed: installed, transport: FakeTransport(files: try release("1.0.4", checksum: String(repeating: "0", count: 64))))
    expect((try? updater.check()) == nil && !fm.fileExists(atPath: updater.staged.path), "校验和不符的发布包被暂存")
}

scenario("identity") { installed in
    let updater = try Updater(installed: installed, transport: FakeTransport(files: try release("1.0.4", id: "com.example.other")))
    expect((try? updater.check()) == nil && !fm.fileExists(atPath: updater.staged.path), "其他标识的应用被暂存")
}

scenario("current") { installed in
    let updater = try Updater(installed: installed, transport: FakeTransport(files: try release("1.0.3")))
    expect(try updater.check() == nil && status(updater)["state"] as? String == "current", "同版本没有报告已是最新")
    expect(try updater.apply() == nil && Updater.version(of: installed) == "1.0.3", "同版本触发了替换")
}

scenario("insecure") { installed in
    let updater = try Updater(installed: installed, transport: FakeTransport(files: try release("1.0.4", scheme: "http")))
    expect((try? updater.check()) == nil && !fm.fileExists(atPath: updater.staged.path), "HTTP 资产地址被接受")
}

scenario("locked") { installed in
    let updater = try Updater(installed: installed, transport: FakeTransport(files: try release("1.0.4")))
    try updater.check()
    let fd = open(installed.deletingLastPathComponent().path, O_RDONLY | O_DIRECTORY)
    defer { close(fd) }
    expect(flock(fd, LOCK_EX | LOCK_NB) == 0, "测试无法占用部署锁")
    expect((try? updater.apply()) == nil && Updater.version(of: installed) == "1.0.3", "安装进行中仍替换了后台副本")
    expect(Updater.version(of: updater.staged) == "1.0.4", "锁冲突后丢失了暂存版")
}

scenario("incomplete-release") { installed in
    let updater = try Updater(installed: installed, transport: FakeTransport(files: try release("1.0.4", missingModule: "host")))
    expect((try? updater.check()) == nil && !fm.fileExists(atPath: updater.staged.path), "24：缺普通模块的签名包被暂存")
    expect(Updater.version(of: installed) == "1.0.3", "24：后台副本改变")
    let leftovers = try fm.contentsOfDirectory(atPath: updater.root.path)
    expect(!leftovers.contains { $0.hasPrefix(".download-") }, "24：暂存临时目录没有清理")
}

scenario("split-modules") { installed in
    let updater = try Updater(installed: installed, transport: FakeTransport(files: try release("1.0.4", splitModules: true)))
    expect(try updater.check() == "1.0.4", "完整的新布局无法暂存")
    expect(try updater.apply() == "1.0.4", "完整的新布局无法替换")
}

for name in ["playback-artwork", "lyric-layout"] {
    scenario("missing-" + name) { installed in
        let files = try release("1.0.4", missingModule: name, splitModules: true)
        let updater = try Updater(installed: installed, transport: FakeTransport(files: files))
        do {
            try updater.check()
            expect(false, "缺少新依赖的普通签名包被暂存：" + name)
        } catch {
            expect(String(describing: error).contains(name + ".mjs"), "缺件错误没有指出 " + name)
        }
        expect(!fm.fileExists(atPath: updater.staged.path) && Updater.version(of: installed) == "1.0.3",
               "缺少新依赖的包影响了暂存或旧副本：" + name)
    }
}

scenario("prepare-incomplete") { installed in
    let updater = try Updater(installed: installed, transport: FakeTransport(files: [:]))
    try makeApp(at: updater.staged, version: "1.0.4", missingModule: "host")
    updater.prepare(automatic: true)
    expect(status(updater)["state"] as? String == "idle", "H3：启动把缺普通模块的暂存包标为就绪")
}

scenario("reuse-incomplete") { installed in
    var files = try release("1.0.4")
    files = files.filter { $0.key == Updater.feed.absoluteString }
    let updater = try Updater(installed: installed, transport: FakeTransport(files: files))
    try makeApp(at: updater.staged, version: "1.0.4", missingModule: "host")
    expect((try? updater.check()) == nil && status(updater)["state"] as? String != "ready", "H3：检查复用了缺普通模块的暂存包")
}

scenario("reuse-complete") { installed in
    let files = try release("1.0.4").filter { $0.key == Updater.feed.absoluteString }
    let updater = try Updater(installed: installed, transport: FakeTransport(files: files))
    try makeApp(at: updater.staged, version: "1.0.4")
    updater.prepare(automatic: true)
    expect(status(updater)["latest"] as? String == "1.0.4", "H3：启动没有保留完整暂存包")
    expect(try updater.check() == "1.0.4", "H3：完整暂存包不能直接复用")
}

scenario("apply-incomplete") { installed in
    let updater = try Updater(installed: installed, transport: FakeTransport(files: [:]))
    try makeApp(at: updater.staged, version: "1.0.4", missingModule: "host")
    updater.write("ready", latest: "1.0.4")
    expect((try? updater.apply()) == nil && Updater.version(of: installed) == "1.0.3", "H3：替换前应拒绝缺普通模块的暂存包")
    expect(status(updater)["state"] as? String == "failed", "H3：被拒绝的暂存包仍显示就绪")
}

scenario("installed-version-changed") { installed in
    let updater = try Updater(installed: installed, transport: FakeTransport(files: [:]))
    try makeApp(at: updater.staged, version: "1.0.4")
    try fm.removeItem(at: installed)
    try makeApp(at: installed, version: "1.0.5")
    expect(try updater.apply() == nil && Updater.version(of: installed) == "1.0.5", "H3：替换前应以现有版本为准")
}

scenario("offline") { installed in
    let updater = try Updater(installed: installed, transport: FakeTransport(files: [:]))
    updater.prepare(automatic: true)
    do { try updater.check(); expect(false, "25：离线查询应失败") } catch { updater.fail(error) }
    expect(status(updater)["state"] as? String == "failed", "25：没有暂存包时应报告失败")
    try makeApp(at: updater.staged, version: "1.0.4", missingModule: "host")
    do { try updater.check(); expect(false, "25：离线查询应失败") } catch { updater.fail(error) }
    expect(status(updater)["state"] as? String == "failed", "25：缺普通模块的暂存包在离线时被标为就绪")
    try fm.removeItem(at: updater.staged)
    try makeApp(at: updater.staged, version: "1.0.4")
    updater.prepare(automatic: true)
    expect(status(updater)["state"] as? String == "ready", "H3：完整暂存包在启动时没有就绪")
    do { try updater.check(); expect(false, "25：离线查询应失败") } catch { updater.fail(error) }
    expect(status(updater)["state"] as? String == "ready" && status(updater)["latest"] as? String == "1.0.4",
           "25：离线查询没有保留就绪版本")
    expect(try updater.apply() == "1.0.4", "25：离线时完整包未替换")
}

try testTransportLimits()

try? fm.removeItem(at: sandbox)
if failures.isEmpty { print("updater：版本比较、接收限额与 16 个更新场景全部通过") }
else { FileHandle.standardError.write(Data(("updater 失败：\n" + failures.joined(separator: "\n") + "\n").utf8)); exit(1) }
