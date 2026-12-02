/**
 * [INPUT]: apply-fonts.mjs 经标准输入逐行传入播放页状态 JSON。CGWindowList 提供网易云主窗的位置与层级。
 * [OUTPUT]: 在网易云主窗上方绘制原生 Liquid Glass 标签切换，指针悬停时显示。
 *           按页面请求弹出「更多」系统菜单。点击与菜单选择经标准输出回报。右下视图键由网页绘制，随窗口同帧缩放。
 * [POS]: apply-fonts.mjs 的子进程，随字体进程退出。网页只提供锚点和状态，本进程只负责绘制与命中。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import AppKit
import SwiftUI

// ============ 协议 ============
// 输入：{"shown":Bool,"viewport":[w,h],"tabs":{"x","cy","items","selected"}?}
// 坐标为网页 CSS 像素，原点在窗口左上角。网易云无原生标题栏，CSS 像素等于点。
// 输出：{"ready":true} | {"tap":"tab","index":N} | {"tap":"menu","index":N}
private struct PageState: Decodable {
    struct Tabs: Decodable { let x: Double; let cy: Double; let items: [String]; let selected: Int }
    let shown: Bool
    let viewport: [Double]
    let tabs: Tabs?
}

// 「更多」菜单：{"menu":{"x","y","items":[{"title","checked"} | {"separator":true}]}}，坐标为菜单左上角。
private struct MenuRequest: Decodable {
    struct Item: Decodable { let title: String?; let checked: Bool?; let separator: Bool? }
    let x: Double
    let y: Double
    let items: [Item]
}
private struct Envelope: Decodable { let menu: MenuRequest? }

private func emit(_ object: [String: Any]) {
    guard let data = try? JSONSerialization.data(withJSONObject: object) else { return }
    FileHandle.standardOutput.write(data + Data("\n".utf8))
}

// ============ 界面 ============
private final class Model: ObservableObject {
    @Published var tabs: [String] = []
    @Published var selected = 0
}

private let spring = Animation.spring(response: 0.38, dampingFraction: 0.82)

private struct TabsView: View {
    @ObservedObject var model: Model
    @Namespace private var thumb

    var body: some View {
        HStack(spacing: 0) {
            ForEach(Array(model.tabs.enumerated()), id: \.offset) { index, title in
                let chosen = index == model.selected
                Button {
                    withAnimation(spring) { model.selected = index }
                    emit(["tap": "tab", "index": index])
                } label: {
                    Text(title)
                        .font(.system(size: 13, weight: .semibold))
                        .foregroundStyle(.white.opacity(chosen ? 1 : 0.6))
                        .padding(.horizontal, 15)
                        .frame(height: 28)
                        .background {
                            if chosen {
                                Capsule().fill(.white.opacity(0.2))
                                    .matchedGeometryEffect(id: "thumb", in: thumb)
                            }
                        }
                        .contentShape(Capsule())
                }
                .buttonStyle(.plain)
            }
        }
        .padding(3)
        .glassEffect(.regular.interactive(), in: .capsule)
        .animation(spring, value: model.selected)
        .padding(Overlay.margin)
    }
}

// ============ 悬浮窗 ============
// 非激活面板不抢网易云的键盘焦点。首次点击直接触发按钮。
private final class Host<Content: View>: NSHostingView<Content> {
    override func acceptsFirstMouse(for event: NSEvent?) -> Bool { true }
}

private final class Overlay {
    static let margin: CGFloat = 14
    let panel: NSPanel
    private let host: NSView
    private(set) var visible = false

    init<Content: View>(_ content: Content) {
        panel = NSPanel(contentRect: .zero, styleMask: [.borderless, .nonactivatingPanel], backing: .buffered, defer: true)
        panel.isOpaque = false
        panel.backgroundColor = .clear
        panel.hasShadow = false
        panel.hidesOnDeactivate = false
        panel.becomesKeyOnlyIfNeeded = true
        panel.isReleasedWhenClosed = false
        panel.appearance = NSAppearance(named: .darkAqua)
        panel.collectionBehavior = [.canJoinAllSpaces, .fullScreenAuxiliary, .ignoresCycle]
        panel.alphaValue = 0
        host = Host(rootView: content)
        panel.contentView = host
    }

    var size: CGSize { host.fittingSize }

    func place(origin: CGPoint) {
        let frame = CGRect(origin: origin, size: size).integral
        if panel.frame != frame { panel.setFrame(frame, display: true) }
    }

    func show(_ shown: Bool) {
        guard shown != visible else { return }
        visible = shown
        if shown { panel.orderFront(nil) }
        NSAnimationContext.runAnimationGroup({ context in
            context.duration = shown ? 0.22 : 0.16
            panel.animator().alphaValue = shown ? 1 : 0
        }, completionHandler: { [weak self] in
            // 淡出途中可能再次显示。以当前状态为准，不按透明度判断。
            if let self, !self.visible { self.panel.orderOut(nil) }
        })
    }
}

private final class MenuTarget: NSObject {
    @objc func choose(_ sender: NSMenuItem) { emit(["tap": "menu", "index": sender.tag]) }
}

// ============ 跟随主窗 ============
private final class Controller {
    private let pid: pid_t
    private let model = Model()
    private lazy var tabs = Overlay(TabsView(model: model))
    private var state: PageState?
    private var timer: Timer?
    private var playerActive = false
    private var revealUntil = Date.distantPast
    private var tick = 0

    init(pid: pid_t) { self.pid = pid }

    func start() {
        let events = NSWorkspace.shared.notificationCenter
        events.addObserver(forName: NSWorkspace.didActivateApplicationNotification, object: nil, queue: .main) { [self] note in
            let app = note.userInfo?[NSWorkspace.applicationUserInfoKey] as? NSRunningApplication
            playerActive = app?.processIdentifier == pid
            schedule()
            track()
        }
        playerActive = NSWorkspace.shared.frontmostApplication?.processIdentifier == pid
        schedule()
        emit(["ready": true])
    }

    func receive(_ line: Data) {
        if let request = (try? JSONDecoder().decode(Envelope.self, from: line))?.menu {
            // 菜单跟踪是模态的，下一轮运行循环再弹出，不阻塞当前输入处理。
            DispatchQueue.main.async { [self] in popUp(request) }
            return
        }
        guard let next = try? JSONDecoder().decode(PageState.self, from: line) else { return }
        state = next
        if let t = next.tabs {
            if model.tabs != t.items { model.tabs = t.items }
            if model.selected != t.selected { withAnimation(spring) { model.selected = t.selected } }
        }
        track()
    }

    // ============ 系统菜单 ============
    // 与网易云自己的右键菜单同为 NSMenu，外观由系统绘制。选中项按序号回传页面。
    private let menuTarget = MenuTarget()
    private func popUp(_ request: MenuRequest) {
        guard let window = playerWindow(), let primary = NSScreen.screens.first?.frame.height else { return }
        let menu = NSMenu()
        menu.autoenablesItems = false
        menu.appearance = NSAppearance(named: .darkAqua)
        for (index, item) in request.items.enumerated() {
            if item.separator == true { menu.addItem(.separator()); continue }
            let entry = NSMenuItem(title: item.title ?? "", action: #selector(MenuTarget.choose(_:)), keyEquivalent: "")
            entry.target = menuTarget
            entry.tag = index
            entry.state = item.checked == true ? .on : .off
            menu.addItem(entry)
        }
        let point = CGPoint(x: window.frame.minX + request.x, y: primary - window.frame.minY - request.y)
        menu.popUp(positioning: nil, at: point, in: nil)
    }

    // 网易云在前台时逐帧跟随拖动，后台时降频。
    private func schedule() {
        timer?.invalidate()
        let timer = Timer(timeInterval: playerActive ? 1.0 / 60 : 0.1, repeats: true) { [weak self] _ in self?.track() }
        RunLoop.main.add(timer, forMode: .common)
        self.timer = timer
    }

    // 按 PID 与网页视口尺寸识别主窗。迷你播放器与桌面歌词的尺寸不同。
    private func playerWindow() -> (frame: CGRect, number: Int)? {
        guard let state, state.viewport.count == 2,
              let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [[String: Any]]
        else { return nil }
        for info in list {
            guard (info[kCGWindowOwnerPID as String] as? pid_t) == pid,
                  (info[kCGWindowLayer as String] as? Int) == 0,
                  let bounds = info[kCGWindowBounds as String] as? NSDictionary,
                  let rect = CGRect(dictionaryRepresentation: bounds),
                  abs(rect.width - state.viewport[0]) < 5, abs(rect.height - state.viewport[1]) < 5,
                  let number = info[kCGWindowNumber as String] as? Int else { continue }
            return (rect, number)
        }
        return nil
    }

    private func track() {
        // 窗口列表查询占用 WindowServer，缩放主窗时尤其明显。标签隐藏且指针不在标签附近时，每 15 拍查询一次。
        tick += 1
        if !tabs.visible && !nearTabs(NSEvent.mouseLocation) && tick % 15 != 0 { return }
        guard let state, state.shown, let window = playerWindow(),
              let primary = NSScreen.screens.first?.frame.height else {
            tabs.show(false)
            return
        }
        // CGWindowList 原点在主屏左上，AppKit 原点在主屏左下。
        let top = primary - window.frame.minY, left = window.frame.minX
        let margin = Overlay.margin
        if let t = state.tabs {
            let size = tabs.size
            tabs.place(origin: CGPoint(x: left + t.x - margin, y: top - t.cy - size.height / 2))
        }
        let revealed = state.tabs != nil && hovering(tabs.panel.frame, below: top)
        arrange(tabs.panel, above: window.number)
        tabs.show(revealed)
    }

    // 标签面板保留最后一次位置。向外放宽 80 点，指针接近时提前恢复逐帧跟随。
    private func nearTabs(_ point: CGPoint) -> Bool {
        tabs.panel.frame.insetBy(dx: -80, dy: -80).contains(point)
    }

    // 标签平时隐藏。指针进入标签及其上方到窗顶的区域时显示，离开 0.7 秒后淡出。
    private func hovering(_ frame: CGRect, below top: CGFloat) -> Bool {
        let inset = Overlay.margin
        let zone = CGRect(x: frame.minX + inset - 24, y: frame.minY + inset - 16,
                          width: frame.width - inset * 2 + 48, height: top - frame.minY - inset + 16)
        if zone.contains(NSEvent.mouseLocation) { revealUntil = Date().addingTimeInterval(0.7) }
        return Date() < revealUntil
    }

    // 前台时浮于同层窗口之上，避免点击网易云后被盖住。后台时紧贴主窗，其他应用的窗口照常遮挡。
    private func arrange(_ panel: NSPanel, above number: Int) {
        let level: NSWindow.Level = playerActive ? .floating : .normal
        if panel.level != level { panel.level = level }
        if !playerActive, panel.isVisible { panel.order(.above, relativeTo: number) }
    }
}

// ============ 入口 ============
guard CommandLine.arguments.count == 2, let pid = pid_t(CommandLine.arguments[1]), pid > 0 else {
    FileHandle.standardError.write(Data("用法：glass-controls <网易云 PID>\n".utf8))
    exit(EX_USAGE)
}
let app = NSApplication.shared
app.setActivationPolicy(.accessory)
private let controller = Controller(pid: pid)
private var buffer = Data()
FileHandle.standardInput.readabilityHandler = { handle in
    let chunk = handle.availableData
    // 字体进程退出时标准输入关闭，悬浮窗随之退出。
    if chunk.isEmpty { DispatchQueue.main.async { exit(EXIT_SUCCESS) }; return }
    DispatchQueue.main.async {
        buffer.append(chunk)
        while let end = buffer.firstIndex(of: 0x0A) {
            let line = buffer[buffer.startIndex..<end]
            buffer.removeSubrange(buffer.startIndex...end)
            if !line.isEmpty { controller.receive(Data(line)) }
        }
    }
}
controller.start()
app.run()
