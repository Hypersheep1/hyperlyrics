/**
 * [INPUT]: 当前用户的 Dock、LaunchAgents 与本包签名资源。
 * [OUTPUT]: 部署带日志的监听器，登录项只传监听器路径。校验 attach-player、页面脚本与签名。health 只读查询已识别且正在运行的登录项。查询失败时保留现有注册与部署。最近项写入失败时仅在列表仍匹配本次写入的情况下还原。安装失败时回收本次创建的空日志目录。回滚保留原始错误。remove 在官方应用缺失时保留固定项，并清理部署、自动更新暂存目录、1.1.0 及更早版本下载的 Node 运行环境及普通专用日志，保留日志软链。
 * [POS]: 发布后台副本，固定网易云，清除重复的最近入口。未固定时保留一个最近入口。watch-player 监听启动事件。install 把原名 HyperLyrics 的部署迁移到 MeloLyrics.app。
 *        1.1.0 及更早的登录项带 Node 与脚本两个参数。existingAgent 仍认这种格式，install 改写为单参数。
 *        official-path 供安装和 Finder 查询唯一的官方宿主。Dock 沿用该路径。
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
let legacyID = "local.netease.sf-pro-launcher"
let legacyLabel = "local.netease.sf-pro-watch"
let officialID = OfficialPlayer.bundleID
let applications = OfficialPlayer.applications
let selectedOfficial = OfficialPlayer.find(in: applications)
let official = selectedOfficial ?? OfficialPlayer.candidates(in: applications)[0]
let source = URL(fileURLWithPath: CommandLine.arguments[0]).standardizedFileURL.resolvingSymlinksInPath()
    .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
let home = fm.homeDirectoryForCurrentUser
let support = home.appendingPathComponent("Library/Application Support/" + launcherID, isDirectory: true)
let installed = support.appendingPathComponent("MeloLyrics.app", isDirectory: true)
let watcher = installed.appendingPathComponent("Contents/MacOS/watch-player")
let attacher = installed.appendingPathComponent("Contents/MacOS/attach-player")
let page = installed.appendingPathComponent("Contents/Resources/page.js")
let agent = home.appendingPathComponent("Library/LaunchAgents/" + label + ".plist")
let logs = home.appendingPathComponent("Library/Logs/MeloLyrics", isDirectory: true)
let logFile = logs.appendingPathComponent("watch.log")
// 产品原名 HyperLyrics。1.0.2 及更早的部署使用旧包名和旧日志目录，install 迁移，remove 一并清理。
let previousInstalled = support.appendingPathComponent("HyperLyrics.app", isDirectory: true)
let previousWatcher = previousInstalled.appendingPathComponent("Contents/MacOS/watch-player")
let previousLogs = home.appendingPathComponent("Library/Logs/HyperLyrics", isDirectory: true)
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
func fileType(_ url: URL) throws -> FileAttributeType? {
    do { return try fm.attributesOfItem(atPath: url.path)[.type] as? FileAttributeType }
    catch let error as NSError where error.domain == NSCocoaErrorDomain && error.code == NSFileReadNoSuchFileError { return nil }
}
func existingAgent(at url: URL = agent, expectedLabel: String = label, expectedWatchers: [URL] = [watcher, previousWatcher],
                   expectedClient: URL? = nil) throws -> Data? {
    guard let type = try fileType(url) else { return nil }
    guard type == .typeRegular else { throw Failure("登录项不是普通文件，已保留：" + url.path) }
    let data = try Data(contentsOf: url), record = try parse(data)
    guard record["Label"] as? String == expectedLabel, let args = record["ProgramArguments"] as? [String],
          let first = args.first, expectedWatchers.contains(where: { $0.path == first }),
          expectedClient == nil || (args.count == 3 && args.last == expectedClient?.path) else {
        throw Failure("同名登录项由其他程序创建，已保留：" + url.path)
    }
    return data
}
// 1.0.0 使用旧应用标识和原产品名 HyperLyrics。这里的名称用于识别那次发布，不随产品名改。
func legacyRelease(_ url: URL) -> Bool {
    guard let info = Bundle(url: url)?.infoDictionary else { return false }
    return info["CFBundleIdentifier"] as? String == legacyID && info["CFBundleName"] as? String == "HyperLyrics" &&
           info["CFBundleDisplayName"] as? String == "HyperLyrics" && info["CFBundleShortVersionString"] as? String == "1.0.0"
}
func makeAgent() throws -> Data {
    try plistData(["Label":label, "ProgramArguments":[watcher.path],
                          "StandardOutPath":logFile.path, "StandardErrorPath":logFile.path, "LimitLoadToSessionType":"Aqua",
                          "RunAtLoad":true, "KeepAlive":["SuccessfulExit":false], "ThrottleInterval":10] as Plist)
}
enum WatchJob {
    case unregistered, foreign, starting, stopped, running
}

func watchJob(config: Data?, service: String = job, configPath: URL = agent) throws -> WatchJob {
    let (status, output) = try run("/bin/launchctl", ["print", service], check: false)
    let name = service.split(separator: "/").last ?? ""
    let lines = output.split(separator: "\n")
    if status != 0 {
        if lines.contains(where: { $0.hasPrefix("Could not find service \"\(name)\" in domain ") }) {
            return .unregistered
        }
        throw Failure("无法确认登录项注册状态。\n" + output)
    }
    guard let config, let expected = try parse(config)["ProgramArguments"] as? [String] else {
        return .foreign
    }
    guard lines.contains(Substring("\tpath = " + configPath.path)),
          let start = lines.firstIndex(of: "\targuments = {") else { return .foreign }
    let arguments = lines.dropFirst(start + 1).prefix { $0.hasPrefix("\t\t") }.map { String($0.dropFirst(2)) }
    guard arguments == expected else { return .foreign }
    if lines.contains("\tstate = running"),
       let pid = lines.first(where: { $0.hasPrefix("\tpid = ") }),
       let value = Int32(pid.dropFirst("\tpid = ".count)), value > 0 {
        return .running
    }
    return lines.contains("\tstate = not running") ? .stopped : .starting
}

func waitForWatchJob(config: Data) throws {
    let deadline = ProcessInfo.processInfo.systemUptime + 3
    repeat {
        let status = try watchJob(config: config)
        if status == .running { return }
        if status == .foreign { break }
        Thread.sleep(forTimeInterval: 0.1)
    } while ProcessInfo.processInfo.systemUptime < deadline
    throw Failure("登录项未进入运行状态。")
}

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
    return URL(string: str)?.resolvingSymlinksInPath()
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
    return [official.path, source.path, installed.path, previousInstalled.path].contains(path)
}
func deduplicatedRecent(_ list: [Plist], pinned: Bool) -> [Plist] {
    let playerIndices = list.indices.filter { isPlayerTile(list[$0]) }
    let retained = pinned ? nil : playerIndices.first {
        dataOf(list[$0])["bundle-identifier"] as? String == officialID || tileURL(list[$0])?.path == official.path
    } ?? playerIndices.first
    return list.indices.filter { $0 == retained || !isPlayerTile(list[$0]) }.map { list[$0] }
}
func refreshAfterCleaningRecent(pinChanged: Bool, pinned: Bool = true) throws {
    let original = try recentTiles(), kept = deduplicatedRecent(original, pinned: pinned)
    if kept.count == original.count {
        if pinChanged { try refreshDock() }
        return
    }
    guard (try recentTiles() as NSArray).isEqual(original as NSArray) else { throw Failure("最近项目已变更，请重试。") }
    CFPreferencesSetAppValue(recentKey, kept as CFPropertyList, dockDomain)
    do {
        guard (try recentTiles() as NSArray).isEqual(kept as NSArray) else { throw Failure("写入 Dock 最近项目失败。") }
        try refreshDock()
    } catch {
        var rollback = Rollback()
        rollback.attempt("恢复 Dock 最近项目") {
            let current = try recentTiles() as NSArray
            if current.isEqual(original as NSArray) { return }
            guard current.isEqual(kept as NSArray) else { throw Failure("最近项目已由其他操作变更，已保留。") }
            CFPreferencesSetAppValue(recentKey, original as CFPropertyList, dockDomain)
            guard (try recentTiles() as NSArray).isEqual(original as NSArray) else { throw Failure("写回 Dock 最近项目失败。") }
        }
        throw rollback.result(error)
    }
}
func refreshDock() throws { try run("/usr/bin/killall", ["-TERM", "-u", NSUserName(), "Dock"]) }
func slot(in tiles: [Plist], includingLegacy: Bool = false) throws -> Int? {
    let indices = tiles.indices.filter { index in
        let id = dataOf(tiles[index])["bundle-identifier"] as? String
        if id == launcherID || id == officialID { return true }
        guard let url = tileURL(tiles[index]) else { return false }
        if id == nil && [official.path, installed.path, previousInstalled.path].contains(url.path) { return true }
        guard includingLegacy && (id == nil || id == legacyID) else { return false }
        if id == legacyID && dataOf(tiles[index])["file-label"] as? String == "HyperLyrics" && !fm.fileExists(atPath: url.path) {
            return true // 无法核对的失效入口交给下面的完整路径校验。
        }
        return legacyRelease(url)
    }
    if indices.isEmpty { return nil }
    guard indices.count == 1, let i = indices.first, tiles[i]["tile-type"] as? String == "file-tile",
          let url = tileURL(tiles[i]), url.path == official.path || Bundle(url: url)?.bundleIdentifier == launcherID || (includingLegacy && legacyRelease(url)) else {
        throw Failure("请检查 Dock 中重复的网易云入口或失效的固定路径。")
    }
    return i
}
func checkPin(_ target: URL, includingLegacy: Bool = false) throws -> Int? {
    let list = try pins()
    guard let index = try slot(in: list, includingLegacy: includingLegacy) else { return nil }
    guard tileURL(list[index])?.path == target.path,
          dataOf(list[index])["bundle-identifier"] as? String == (target.path == official.path ? officialID : Bundle(url: target)?.bundleIdentifier),
          let bookmark = dataOf(list[index])["book"] as? Data else { throw Failure("Dock 的路径或书签不正确。") }
    var stale = false
    let resolved = try URL(resolvingBookmarkData: bookmark, options: [.withoutUI, .withoutMounting],
                           relativeTo: nil, bookmarkDataIsStale: &stale)
    guard resolved.standardizedFileURL.path == target.path else { throw Failure("Dock 书签指向了其他应用。") }
    return index
}
func setPin(_ target: URL, removeRecentDuplicates: Bool = false, includingLegacy: Bool = false) throws {
    var list = try pins()
    let before = list
    guard let index = try slot(in: list, includingLegacy: includingLegacy) else {
        if removeRecentDuplicates { try refreshAfterCleaningRecent(pinChanged: false, pinned: false) }
        return
    }
    if (try? checkPin(target, includingLegacy: includingLegacy)) == index {
        if removeRecentDuplicates { try refreshAfterCleaningRecent(pinChanged: false) }
        return
    }
    var data = dataOf(list[index])
    data["file-data"] = ["_CFURLString":target.absoluteString, "_CFURLStringType":15] as Plist
    data["bundle-identifier"] = target.path == official.path ? officialID : Bundle(url: target)?.bundleIdentifier
    data["file-label"] = target.deletingPathExtension().lastPathComponent
    data["book"] = try target.bookmarkData(options: [], includingResourceValuesForKeys: nil, relativeTo: nil)
    data.removeValue(forKey: "file-mod-date")
    data.removeValue(forKey: "parent-mod-date")
    list[index]["tile-data"] = data
    guard (try pins() as NSArray).isEqual(before as NSArray) else { throw Failure("Dock 已变更，请重试。") }
    CFPreferencesSetAppValue(dockKey, list as CFPropertyList, dockDomain)
    guard CFPreferencesAppSynchronize(dockDomain), try checkPin(target, includingLegacy: includingLegacy) == index else { throw Failure("写入 Dock 失败。") }
    let now = try pins()
    guard now.count == before.count, before.indices.allSatisfy({ $0 == index || (now[$0] as NSDictionary).isEqual(before[$0] as NSDictionary) })
    else { throw Failure("Dock 的其他固定项目已变更。") }
    if removeRecentDuplicates { try refreshAfterCleaningRecent(pinChanged: true) }
    else { try refreshDock() }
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
struct Rollback {
    private var failures: [String] = []
    mutating func attempt(_ step: String, _ undo: () throws -> Void) {
        do { try undo() } catch { failures.append(step + "：" + String(describing: error)) }
    }
    func result(_ original: Error) -> Error {
        failures.isEmpty ? original : Failure("\(original)\n回滚未完成：\n" + failures.joined(separator: "\n"))
    }
}
func install() throws {
    let originalList = try pins(), originalIndex = try slot(in: originalList)
    let originalPin = originalIndex.flatMap { tileURL(originalList[$0]) }
    let oldAgent = try existingAgent(), previousJob = try watchJob(config: oldAgent)
    guard previousJob != .foreign else { throw Failure("同名后台任务已由其他配置注册。") }
    let wasLoaded = previousJob != .unregistered
    guard Bundle(url: source)?.bundleIdentifier == launcherID, selectedOfficial != nil,
          fm.isExecutableFile(atPath: source.appendingPathComponent("Contents/MacOS/watch-player").path),
          source.path != installed.path else { throw Failure("请从解压后的 MeloLyrics.app 安装，并检查官方网易云是否位于应用程序目录。") }
    let wantedHash = try signature(source), config = try makeAgent()
    if let type = try fileType(logs), type != .typeDirectory { throw Failure("日志目录类型无效：" + logs.path) }
    if let type = try fileType(logFile), type != .typeRegular { throw Failure("日志文件类型无效：" + logFile.path) }
    let existed = fm.fileExists(atPath: installed.path)
    if existed && Bundle(url: installed)?.bundleIdentifier != launcherID { throw Failure("后台路径已由其他应用占用。") }
    let update = !existed || (try? signature(installed)) != wantedHash
    let stage = support.appendingPathComponent(".install-" + UUID().uuidString + ".app", isDirectory: true)
    var staged = false, changedApp = false, changedConfig = false, stopped = false, started = false
    var createdLogInode: NSNumber?
    defer { if staged { try? fm.removeItem(at: stage) } }
    do {
        try fm.createDirectory(at: logs.deletingLastPathComponent(), withIntermediateDirectories: true)
        if mkdir(logs.path, 0o700) == 0 {
            createdLogInode = try fm.attributesOfItem(atPath: logs.path)[.systemFileNumber] as? NSNumber
        } else if errno != EEXIST || (try? fileType(logs)) != .typeDirectory {
            throw Failure("无法创建日志目录：" + logs.path)
        }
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
        if wasLoaded, !stopped, previousJob == .stopped, try watchJob(config: config) == .stopped {
            try run("/bin/launchctl", ["kickstart", job])
        }
        try waitForWatchJob(config: config)
        try setPin(official, removeRecentDuplicates: true)
    } catch {
        var rollback = Rollback()
        if started { rollback.attempt("停止登录项") { try unload() } }
        if changedApp {
            rollback.attempt("恢复后台副本 " + stage.path) {
                if existed {
                    staged = false
                    try exchange(stage, installed)
                    staged = true
                } else { try fm.removeItem(at: installed) }
            }
        }
        if changedConfig {
            rollback.attempt("恢复登录项配置") {
                if let previous = oldAgent { try previous.write(to: agent, options: .atomic) } else { try fm.removeItem(at: agent) }
            }
        }
        if stopped { rollback.attempt("重新载入登录项") { try load() } }
        if let originalPin { rollback.attempt("恢复 Dock") { try setPin(originalPin) } }
        if let createdLogInode {
            rollback.attempt("回收空日志目录") {
                guard try fileType(logs) == .typeDirectory,
                      try fm.attributesOfItem(atPath: logs.path)[.systemFileNumber] as? NSNumber == createdLogInode else { return }
                if rmdir(logs.path) != 0 && errno != ENOENT && errno != ENOTEMPTY {
                    throw Failure(String(cString: strerror(errno)))
                }
            }
        }
        throw rollback.result(error)
    }
    // 新包名的登录项接管后才移除旧副本。清理失败不影响已完成的安装。
    do { try retirePrevious() } catch { print("旧名称 HyperLyrics 的文件未能清理：\(error)") }
}
// 只移除带本应用标识的旧副本和已知的旧日志文件。旧日志目录清空后才删除。
func retirePrevious() throws {
    if try fileType(previousInstalled) == .typeDirectory, Bundle(url: previousInstalled)?.bundleIdentifier == launcherID {
        try fm.removeItem(at: previousInstalled)
    }
    try removeLogs(in: previousLogs)
}

func removeLogs(in directory: URL) throws {
    guard let type = try fileType(directory) else { return }
    guard type == .typeDirectory else {
        print("已保留异常日志目录：" + directory.path)
        return
    }
    let log = directory.appendingPathComponent("watch.log")
    if let type = try fileType(log) {
        if type == .typeRegular { try fm.removeItem(at: log) }
        else { print("已保留非普通日志：" + log.path) }
    }
    // 仅删除空目录，保留其他日志。
    if rmdir(directory.path) != 0 && errno != ENOENT && errno != ENOTEMPTY {
        throw Failure("清理目录失败：" + directory.path + " " + String(cString: strerror(errno)))
    }
}
func uninstall(pin target: URL?, includingLegacy: Bool = false) throws {
    let originalPin: URL?
    if target != nil {
        let list = try pins()
        originalPin = try slot(in: list, includingLegacy: includingLegacy).flatMap { tileURL(list[$0]) }
    } else {
        originalPin = nil
    }
    let config = try existingAgent(), status = try watchJob(config: config)
    guard status != .foreign else { throw Failure("同名后台任务由其他配置注册。") }
    let active = status != .unregistered
    do {
        if let target { try setPin(target, includingLegacy: includingLegacy) }
        if active { try unload() }
        if config != nil { try fm.removeItem(at: agent) }
    } catch {
        var rollback = Rollback()
        if active { rollback.attempt("重新载入登录项") { if try watchJob(config: config) == .unregistered { try load() } } }
        if let originalPin { rollback.attempt("恢复 Dock") { try setPin(originalPin, includingLegacy: includingLegacy) } }
        throw rollback.result(error)
    }
}
// runtime/ 是 1.1.0 及更早版本由 Install.command 下载的 Node。1.1.1 起不再需要，随部署一并清理。
func deployedFiles() throws -> [URL] {
    let updates = support.appendingPathComponent("update")
    let runtime = support.appendingPathComponent("runtime")
    var files: [URL] = []
    for url in [installed, updates, runtime] {
        guard let actual = try fileType(url) else { continue }
        guard actual == .typeDirectory else {
            throw Failure("部署路径的文件类型已改变，已保留：" + url.path)
        }
        if url == installed, Bundle(url: url)?.bundleIdentifier != launcherID {
            throw Failure("后台路径已由其他应用占用。")
        }
        files.append(url)
    }
    return files
}
func removeLegacyRelease(pin target: URL?) throws {
    let directory = home.appendingPathComponent("Library/Application Support/" + legacyID)
    let app = directory.appendingPathComponent("网易云音乐（SF Pro）.app")
    let plist = home.appendingPathComponent("Library/LaunchAgents/" + legacyLabel + ".plist")
    let oldJob = gui + "/" + legacyLabel
    let ambiguous = Failure("无法确认旧后台项是否来自 HyperLyrics 1.0.0，已保留。请核对 " + plist.path)
    let descriptor = open(directory.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW)
    if descriptor < 0 {
        guard errno == ENOENT, try fileType(plist) == nil,
              try watchJob(config: nil, service: oldJob, configPath: plist) == .unregistered else { throw ambiguous }
        return
    }
    defer { close(descriptor) }
    guard flock(descriptor, LOCK_EX | LOCK_NB) == 0 else { throw Failure("旧版安装或卸载正在运行。") }
    let type = try fileType(app)
    guard type == nil || type == .typeDirectory else { throw ambiguous }
    // 同标识的独立启动器使用中文包名。只有签名的 HyperLyrics 1.0.0 属于旧发布版。
    if let info = Bundle(url: app)?.infoDictionary,
       info["CFBundleIdentifier"] as? String == legacyID,
       info["CFBundleName"] as? String == "网易云音乐（SF Pro）" {
        print("已保留独立的「网易云音乐（SF Pro）」启动器。")
        return
    }
    let config = try existingAgent(at: plist, expectedLabel: legacyLabel, expectedWatchers: [app.appendingPathComponent("Contents/MacOS/watch-player")],
                                   expectedClient: app.appendingPathComponent("Contents/Resources/apply-fonts.mjs"))
    let status = try watchJob(config: config, service: oldJob, configPath: plist)
    if type == nil, config == nil, status == .unregistered { return }
    guard status != .foreign, legacyRelease(app) else { throw ambiguous }
    _ = try signature(app)
    if let target { try setPin(target, includingLegacy: true) }
    if status != .unregistered { try run("/bin/launchctl", ["bootout", oldJob]) }
    if config != nil { try fm.removeItem(at: plist) }
    try fm.removeItem(at: app)
}
func main() throws {
    let mode = CommandLine.arguments.dropFirst()
    guard mode.count == 1, let verb = mode.first, ["official-path","health","install","verify","uninstall","remove"].contains(verb) else {
        throw Failure("用法：single-dock official-path | health | install | verify | uninstall | remove")
    }
    if verb == "official-path" {
        guard let selectedOfficial else { throw Failure("请在应用程序目录保留一份官方网易云音乐。") }
        print(selectedOfficial.path)
        return
    }
    if verb == "health" {
        if try watchJob(config: existingAgent()) != .running { exit(EXIT_FAILURE) }
        return
    }
    guard verb == "remove" || source.path != installed.path else { throw Failure("请从解压后的 MeloLyrics.app 运行此命令。") }
    if verb == "verify" {
        guard selectedOfficial != nil else { throw Failure("请在应用程序目录保留一份官方网易云音乐。") }
        guard let config = try existingAgent(), try watchJob(config: config) == .running, try signature(installed) == signature(source) else {
            throw Failure("登录项或后台副本未通过校验。")
        }
        guard try parse(config)["ProgramArguments"] as? [String] == [watcher.path]
        else { throw Failure("登录项仍是旧版参数，请重新运行 Install.command。") }
        guard fm.isExecutableFile(atPath: attacher.path), try fileType(page) == .typeRegular,
              fm.isReadableFile(atPath: page.path) else {
            throw Failure("后台副本缺少 attach-player 或页面脚本，请重新运行 Install.command。")
        }
        let dockIndex = try checkPin(official)
        let recent = try recentTiles()
        if deduplicatedRecent(recent, pinned: dockIndex != nil).count != recent.count {
            throw Failure("Dock 最近项目仍有重复的网易云入口。")
        }
        print(dockIndex.map { "单图标模式已启用，Dock 第 \($0 + 1) 项。" } ?? "单图标模式已启用，网易云未固定在 Dock。")
        return
    }
    try fm.createDirectory(at: support, withIntermediateDirectories: true)
    let fd = open(support.path, O_RDONLY | O_DIRECTORY | O_NOFOLLOW)
    guard fd >= 0 else { throw Failure("无法打开后台副本目录。") }
    defer { close(fd) }
    guard flock(fd, LOCK_EX | LOCK_NB) == 0 else { throw Failure("已有安装或卸载正在运行。") }
    var target: URL? = verb == "uninstall" ? source : official
    if verb == "remove", selectedOfficial == nil {
        if try OfficialPlayer.candidates(in: applications).contains(where: { try fileType($0) != nil }) {
            throw Failure("无法确认唯一的官方网易云音乐，已保留 Dock 固定项。")
        }
        print("未找到官方网易云音乐，保留 Dock 固定项。")
        target = nil
    }
    if verb == "install" {
        try install()
    } else {
        let files = verb == "remove" ? try deployedFiles() : []
        try uninstall(pin: target, includingLegacy: verb == "remove")
        for file in files { try fm.removeItem(at: file) }
        if verb == "remove" {
            try retirePrevious()
            try removeLegacyRelease(pin: target)
            try removeLogs(in: logs)
        }
    }
    if let target { _ = try checkPin(target) }
    print("已完成 \(verb)。")
}
do { try main() }
catch { FileHandle.standardError.write(Data(("\(error)\n").utf8)); exit(1) }
