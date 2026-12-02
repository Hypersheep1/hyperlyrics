/**
 * [INPUT]: 当前用户的 Dock、LaunchAgents、可用的 Node 与本包签名资源。
 * [OUTPUT]: install、verify、uninstall 切换或检查单图标模式。
 * [POS]: 发布后台副本，固定网易云，清除重复的最近入口。watch-player 监听启动事件。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import Foundation
import CoreFoundation
import Darwin

typealias Plist = [String: Any]
struct Failure: Error, CustomStringConvertible { let description: String; init(_ text: String) { description = text } }
let fm = FileManager.default
let label = "io.github.hypersheep1.hyperlyrics.watch"
let launcherID = "io.github.hypersheep1.hyperlyrics"
let officialID = "com.netease.163music"
let official = URL(fileURLWithPath: "/Applications/NetEaseMusic.app", isDirectory: true)
let source = URL(fileURLWithPath: CommandLine.arguments[0]).standardizedFileURL.resolvingSymlinksInPath()
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
let home = fm.homeDirectoryForCurrentUser
let support = home.appendingPathComponent("Library/Application Support/" + launcherID, isDirectory: true)
let installed = support.appendingPathComponent("HyperLyrics.app", isDirectory: true)
let watcher = installed.appendingPathComponent("Contents/MacOS/watch-player")
let client = installed.appendingPathComponent("Contents/Resources/apply-fonts.mjs")
let agent = home.appendingPathComponent("Library/LaunchAgents/" + label + ".plist")
let gui = "gui/\(getuid())"
let job = gui + "/" + label
let dockDomain = "com.apple.dock" as CFString
let dockKey = "persistent-apps" as CFString
let recentKey = "recent-apps" as CFString

@discardableResult
func run(_ executable: String, _ args: [String], check: Bool = true) throws -> (Int32, String) {
    let proc = Process(), pipe = Pipe()
    proc.executableURL = URL(fileURLWithPath: executable)
    proc.arguments = args
    proc.standardOutput = pipe
    proc.standardError = pipe
    try proc.run()
    let output = String(decoding: pipe.fileHandleForReading.readDataToEndOfFile(), as: UTF8.self)
    proc.waitUntilExit()
    if check && proc.terminationStatus != 0 { throw Failure(executable + " " + args.joined(separator: " ") + "\n" + output) }
    return (proc.terminationStatus, output)
}

func plistData(_ object: Any) throws -> Data {
    try PropertyListSerialization.data(fromPropertyList: object, format: .xml, options: 0)
}
func parse(_ data: Data) throws -> Plist {
    guard let value = try PropertyListSerialization.propertyList(from: data, format: nil) as? Plist else {
        throw Failure("属性列表无效。")
    }
    return value
}
func existingAgent() throws -> Data? {
    guard fm.fileExists(atPath: agent.path) else { return nil }
    let data = try Data(contentsOf: agent), record = try parse(data)
    guard record["Label"] as? String == label,
          (record["ProgramArguments"] as? [String])?.first == watcher.path else {
        throw Failure("同名登录项由其他程序创建，无法替换。")
    }
    return data
}
func makeAgent() throws -> Data {
    let env = ProcessInfo.processInfo.environment
    let dirs = (env["PATH"] ?? "").split(separator: ":").map(String.init)
    let paths = [support.appendingPathComponent("runtime/bin").path, home.appendingPathComponent(".local/bin").path,
                 "/opt/homebrew/bin", "/usr/local/bin"] + dirs
    let candidates = [env["HYPERLYRICS_NODE"]].compactMap { $0 } + paths.map { $0 + "/node" }
    let versionCheck = ["-e", "process.exit(Number(process.versions.node.split('.')[0]) >= 22 ? 0 : 1)"]
    guard let node = candidates.first(where: { $0.hasPrefix("/") && fm.isExecutableFile(atPath: $0)
        && (try? run($0, versionCheck, check: false).0) == 0 }) else { throw Failure("需要 Node.js 22 或更新版本。") }
    return try plistData(["Label":label, "ProgramArguments":[watcher.path, node, client.path],
                          "LimitLoadToSessionType":"Aqua", "RunAtLoad":true, "KeepAlive":true, "ThrottleInterval":10] as Plist)
}
func loaded() throws -> Bool { try run("/bin/launchctl", ["print", job], check: false).0 == 0 }
func unload() throws { try run("/bin/launchctl", ["bootout", job]) }
func load() throws { try run("/bin/launchctl", ["bootstrap", gui, agent.path]) }

func pins() throws -> [Plist] {
    guard CFPreferencesAppSynchronize(dockDomain) else { throw Failure("读取 Dock 固定项目失败。") }
    guard let value = CFPreferencesCopyAppValue(dockKey, dockDomain) else { return [] }
    guard let list = value as? [Plist] else { throw Failure("Dock 固定项目格式无效。") }
    return list
}
func dataOf(_ tile: Plist) -> Plist { tile["tile-data"] as? Plist ?? [:] }
func tileURL(_ tile: Plist) -> URL? {
    guard let f = dataOf(tile)["file-data"] as? Plist, let str = f["_CFURLString"] as? String else { return nil }
    return URL(string: str)?.standardizedFileURL
}
func recentTiles() throws -> [Plist] {
    guard CFPreferencesAppSynchronize(dockDomain) else { throw Failure("无法读取 Dock 最近项目。") }
    guard let value = CFPreferencesCopyAppValue(recentKey, dockDomain) else { return [] }
    guard let list = value as? [Plist] else { throw Failure("Dock 最近项目格式无效。") }
    return list
}
func isPlayerTile(_ tile: Plist) -> Bool {
    let id = dataOf(tile)["bundle-identifier"] as? String
    if id == officialID || id == launcherID { return true }
    guard let path = tileURL(tile)?.path else { return false }
    return [official.path, source.path, installed.path].contains(path)
}
@discardableResult
func cleanRecentTiles() throws -> Bool {
    let original = try recentTiles(), kept = original.filter { !isPlayerTile($0) }
    guard kept.count != original.count else { return false }
    guard (try recentTiles() as NSArray).isEqual(original as NSArray) else { throw Failure("最近项目已变更，请重试。") }
    CFPreferencesSetAppValue(recentKey, kept as CFPropertyList, dockDomain)
    guard (try recentTiles() as NSArray).isEqual(kept as NSArray) else { throw Failure("写入 Dock 最近项目失败。") }
    return true
}
func refreshDock() throws { try run("/usr/bin/killall", ["-TERM", "-u", NSUserName(), "Dock"]) }
func slot(in tiles: [Plist]) throws -> Int? {
    let indices = tiles.indices.filter { index in
        let id = dataOf(tiles[index])["bundle-identifier"] as? String
        return id == launcherID || id == officialID
    }
    if indices.isEmpty { return nil }
    guard indices.count == 1, let i = indices.first, tiles[i]["tile-type"] as? String == "file-tile",
          let url = tileURL(tiles[i]), url.path == official.path || Bundle(url: url)?.bundleIdentifier == launcherID else {
        throw Failure("请检查 Dock 中重复的网易云入口或失效的固定路径。")
    }
    return i
}
func checkPin(_ target: URL) throws -> Int? {
    let list = try pins()
    guard let index = try slot(in: list) else { return nil }
    guard tileURL(list[index])?.path == target.path,
          dataOf(list[index])["bundle-identifier"] as? String == (target.path == official.path ? officialID : launcherID),
          let bookmark = dataOf(list[index])["book"] as? Data else { throw Failure("Dock 的路径或书签不正确。") }
    var stale = false
    let resolved = try URL(resolvingBookmarkData: bookmark, options: [.withoutUI, .withoutMounting],
                           relativeTo: nil, bookmarkDataIsStale: &stale)
    guard resolved.standardizedFileURL.path == target.path else { throw Failure("Dock 书签指向了其他应用。") }
    return index
}
func setPin(_ target: URL, removeRecentDuplicates: Bool = false) throws {
    var list = try pins()
    let before = list
    guard let index = try slot(in: list) else { return }
    if (try? checkPin(target)) == index {
        if removeRecentDuplicates, try cleanRecentTiles() { try refreshDock() }
        return
    }
    var data = dataOf(list[index])
    data["file-data"] = ["_CFURLString":target.absoluteString, "_CFURLStringType":15] as Plist
    data["bundle-identifier"] = target.path == official.path ? officialID : launcherID
    data["file-label"] = target.deletingPathExtension().lastPathComponent
    data["book"] = try target.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil)
    data.removeValue(forKey: "file-mod-date")
    data.removeValue(forKey: "parent-mod-date")
    list[index]["tile-data"] = data
    guard (try pins() as NSArray).isEqual(before as NSArray) else { throw Failure("Dock 已变更，请重试。") }
    CFPreferencesSetAppValue(dockKey, list as CFPropertyList, dockDomain)
    guard CFPreferencesAppSynchronize(dockDomain), try checkPin(target) == index else { throw Failure("写入 Dock 失败。") }
    let now = try pins()
    guard now.count == before.count, before.indices.allSatisfy({ $0 == index || (now[$0] as NSDictionary).isEqual(before[$0] as NSDictionary) })
    else { throw Failure("Dock 的其他固定项目已变更。") }
    if removeRecentDuplicates { try cleanRecentTiles() }
    try refreshDock()
}

func signature(_ app: URL) throws -> String {
    try run("/usr/bin/codesign", ["--verify", "--strict", app.path])
    let output = try run("/usr/bin/codesign", ["-d", "--verbose=3", app.path]).1
    guard let hash = output.split(separator: "\n").first(where: { $0.hasPrefix("CDHash=") }) else {
        throw Failure("无法读取应用签名。")
    }
    return String(hash)
}
func exchange(_ a: URL, _ b: URL) throws {
    guard renamex_np(a.path, b.path, UInt32(RENAME_SWAP)) == 0 else {
        throw Failure("交换后台副本失败：" + String(cString: strerror(errno)))
    }
}
func install() throws {
    let originalList = try pins(), originalIndex = try slot(in: originalList)
    let originalPin = originalIndex.flatMap { tileURL(originalList[$0]) }
    let oldAgent = try existingAgent(), wasLoaded = try loaded()
    guard !wasLoaded || oldAgent != nil else { throw Failure("同名后台任务已由其他配置注册。") }
    guard Bundle(url: source)?.bundleIdentifier == launcherID, Bundle(url: official)?.bundleIdentifier == officialID,
          fm.isExecutableFile(atPath: source.appendingPathComponent("Contents/MacOS/watch-player").path),
          source.path != installed.path else { throw Failure("请从解压后的 HyperLyrics.app 安装，并检查官方网易云是否位于应用程序目录。") }
    let wantedHash = try signature(source), config = try makeAgent()
    let existed = fm.fileExists(atPath: installed.path)
    if existed && Bundle(url: installed)?.bundleIdentifier != launcherID { throw Failure("后台路径已由其他应用占用。") }
    let update = !existed || (try? signature(installed)) != wantedHash
    let stage = support.appendingPathComponent(".install-" + UUID().uuidString + ".app", isDirectory: true)
    var staged = false, changedApp = false, changedConfig = false, stopped = false, started = false
    defer { if staged { try? fm.removeItem(at: stage) } }
    do {
        if update {
            staged = true
            try fm.copyItem(at: source, to: stage)
            guard try signature(stage) == wantedHash else { throw Failure("后台副本签名不一致。") }
        }
        if wasLoaded && (update || config != oldAgent) { try unload(); stopped = true }
        if update {
            if existed { try exchange(stage, installed) } else { try fm.moveItem(at: stage, to: installed) }
            changedApp = true
        }
        if config != oldAgent {
            try fm.createDirectory(at: agent.deletingLastPathComponent(), withIntermediateDirectories: true)
            try config.write(to: agent, options: .atomic)
            changedConfig = true
        }
        if !wasLoaded || stopped { try load(); started = true }
        guard try loaded() else { throw Failure("登录项未启动。") }
        try setPin(official, removeRecentDuplicates: true)
    } catch {
        if started { try? unload() }
        if changedApp {
            if existed { try exchange(stage, installed) } else { try fm.removeItem(at: installed) }
        }
        if changedConfig {
            if let previous = oldAgent { try previous.write(to: agent, options: .atomic) } else { try fm.removeItem(at: agent) }
        }
        if stopped { try load() }
        if let originalPin { try setPin(originalPin) }
        throw error
    }
}
func uninstall() throws {
    let list = try pins(), index = try slot(in: list)
    let originalPin = index.flatMap { tileURL(list[$0]) }
    let config = try existingAgent(), active = try loaded()
    guard !active || config != nil else { throw Failure("同名后台任务由其他配置注册。") }
    try setPin(source)
    do {
        if active { try unload() }
        if config != nil { try fm.removeItem(at: agent) }
    } catch {
        if active, try !loaded() { try load() }
        if let originalPin { try setPin(originalPin) }
        throw error
    }
}
func main() throws {
    let mode = CommandLine.arguments.dropFirst()
    guard mode.count == 1, let verb = mode.first, ["install","verify","uninstall"].contains(verb) else {
        throw Failure("用法：single-dock install | verify | uninstall")
    }
    guard source.path != installed.path else { throw Failure("请从解压后的 HyperLyrics.app 运行此命令。") }
    if verb == "verify" {
        guard try existingAgent() != nil, try loaded(), try signature(installed) == signature(source) else {
            throw Failure("登录项或后台副本未通过校验。")
        }
        let dockIndex = try checkPin(official)
        if dockIndex != nil, try recentTiles().contains(where: isPlayerTile) { throw Failure("Dock 最近项目仍有重复的网易云入口。") }
        print(dockIndex.map { "单图标模式已启用，Dock 第 \($0 + 1) 项。" } ?? "单图标模式已启用，网易云未固定在 Dock。")
        return
    }
    try fm.createDirectory(at: support, withIntermediateDirectories: true)
    let fd = open(support.path, O_RDONLY)
    guard fd >= 0 else { throw Failure("无法打开后台副本目录。") }
    defer { close(fd) }
    guard flock(fd, LOCK_EX | LOCK_NB) == 0 else { throw Failure("已有安装或卸载正在运行。") }
    if verb == "install" { try install() } else { try uninstall() }
    _ = try checkPin(verb == "install" ? official : source)
    print("已完成 \(verb)。")
}
do { try main() }
catch { FileHandle.standardError.write(Data(("\(error)\n").utf8)); exit(1) }
