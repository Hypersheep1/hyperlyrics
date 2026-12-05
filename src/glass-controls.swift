/**
 * [INPUT]: 菜单桥经标准输入传入菜单项、网页视口及按钮位置。
 * [OUTPUT]: 弹出 AppKit 系统菜单，按请求序号回报选项或取消。不可点按的菜单项显示为灰色。
 * [POS]: attach-player 的子进程，标准输入关闭即退出。只在打开菜单时查询网易云窗口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import AppKit

private struct Request: Decodable {
    struct Item: Decodable { let title: String?; let checked: Bool?; let separator: Bool?; let enabled: Bool? }
    let id: Int
    let x: Double
    let y: Double
    let viewport: [Double]
    let items: [Item]
}

private func emit(_ object: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: object) else { return }
    FileHandle.standardOutput.write(data + Data("\n".utf8))
}

private final class Selection: NSObject {
    var index: Int?
    @objc func choose(_ sender: NSMenuItem) { index = sender.tag }
}

// ============ 系统菜单 ============
private func playerFrame(pid: pid_t, viewport: [Double]) -> CGRect? {
    guard viewport.count == 2,
          let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
    else { return nil }
    for info in list {
        guard (info[kCGWindowOwnerPID as String] as? pid_t) == pid,
              (info[kCGWindowLayer as String] as? Int) == 0,
              let bounds = info[kCGWindowBounds as String] as? NSDictionary,
              let rect = CGRect(dictionaryRepresentation: bounds),
              abs(rect.width - viewport[0]) < 5, abs(rect.height - viewport[1]) < 5 else { continue }
        return rect
    }
    return nil
}

private func popUp(_ request: Request, pid: pid_t) {
    guard let window = playerFrame(pid: pid, viewport: request.viewport),
          let primary = NSScreen.screens.first?.frame.maxY else {
        emit(["id": request.id, "fallback": true])
        return
    }
    let menu = NSMenu()
    let choice = Selection()
    menu.autoenablesItems = false
    menu.appearance = NSAppearance(named: .darkAqua)
    for (index, item) in request.items.enumerated() {
        if item.separator == true { menu.addItem(.separator()); continue }
        let entry = NSMenuItem(title: item.title ?? "", action: #selector(Selection.choose(_:)), keyEquivalent: "")
        entry.target = choice
        entry.tag = index
        entry.state = item.checked == true ? .on : .off
        entry.isEnabled = item.enabled != false
        menu.addItem(entry)
    }
    let point = CGPoint(x: window.minX + request.x, y: primary - window.minY - request.y)
    menu.popUp(positioning: nil, at: point, in: nil)
    emit(["id": request.id, "index": choice.index ?? -1])
}

// ============ 入口 ============
guard CommandLine.arguments.count == 2, let pid = pid_t(CommandLine.arguments[1]), pid > 0 else {
    FileHandle.standardError.write(Data("用法：glass-controls <网易云 PID>\n".utf8))
    exit(EX_USAGE)
}
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
private var buffer = Data()
FileHandle.standardInput.readabilityHandler = { handle in
    let chunk = handle.availableData
    if chunk.isEmpty { DispatchQueue.main.async { exit(EXIT_SUCCESS) }; return }
    DispatchQueue.main.async {
        buffer.append(chunk)
        while let end = buffer.firstIndex(of: 0x0A) {
            let line = Data(buffer[..<end])
            buffer.removeSubrange(...end)
            guard let request = try? JSONDecoder().decode(Request.self, from: line) else { continue }
            popUp(request, pid: pid)
        }
    }
}
emit(["ready": true])
app.run()
