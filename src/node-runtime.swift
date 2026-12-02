/**
 * [INPUT]: 已配置的 Node 路径、当前用户的部署目录和 PATH。
 * [OUTPUT]: NodeRuntime 校验 Node 主版本，按部署顺序查找可用运行时。
 * [POS]: single-dock 与 watch-player 共用同一套查找和校验规则。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import Foundation

enum NodeRuntime {
    static func usable(_ path: String) -> Bool {
        guard path.hasPrefix("/"), FileManager.default.isExecutableFile(atPath: path) else { return false }
        let process = Process()
        process.executableURL = URL(fileURLWithPath: path)
        process.arguments = ["-e", "process.exit(Number(process.versions.node.split('.')[0]) >= 22 ? 0 : 1)"]
        process.standardOutput = FileHandle.nullDevice
        process.standardError = FileHandle.nullDevice
        do { try process.run() } catch { return false }
        process.waitUntilExit()
        return process.terminationStatus == 0
    }

    static func find(preferred: String?, support: URL) -> String? {
        let home = FileManager.default.homeDirectoryForCurrentUser
        let directories = [support.appendingPathComponent("runtime/bin").path, home.appendingPathComponent(".local/bin").path,
                           "/opt/homebrew/bin", "/usr/local/bin"]
            + (ProcessInfo.processInfo.environment["PATH"] ?? "").split(separator: ":").map(String.init)
        var tried = Set<String>()
        let paths = [preferred].compactMap { $0 } + directories.map { $0 + "/node" }
        return paths.first { tried.insert($0).inserted && usable($0) }
    }
}
