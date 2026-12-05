/**
 * [INPUT]: Applications 中两个已知目录及各自的包标识。
 * [OUTPUT]: 返回唯一的官方客户端路径。两个拼写指向同一目录时只计一次。
 * [POS]: single-dock 与 watch-player 共用的宿主路径选择。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import Foundation

enum OfficialPlayer {
    static let bundleID = "com.netease.163music"
    static let applications = URL(fileURLWithPath: "/Applications", isDirectory: true)

    static func candidates(in directory: URL) -> [URL] {
        ["NetEaseMusic.app", "NeteaseMusic.app"].map {
            directory.appendingPathComponent($0, isDirectory: true).resolvingSymlinksInPath()
        }
    }

    static func find(in directory: URL = applications) -> URL? {
        let official = Set(candidates(in: directory).filter { Bundle(url: $0)?.bundleIdentifier == bundleID })
        return official.count == 1 ? official.first : nil
    }
}
