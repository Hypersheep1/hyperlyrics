/**
 * [INPUT]: AppKit 提供本机的 SF Symbols。
 * [OUTPUT]: 向标准输出写入播放、翻译、视图切换、音量和迷你播放器图标的 PNG 数据 URL。
 * [POS]: attach-player 在每次客户端会话中调用一次，结果填入 page.js 的图标占位符。网页用各格透明度绘制控件。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import AppKit
import Darwin

private let cell = 128
private typealias Symbol = (String, NSFont.Weight)

private enum RenderError: LocalizedError {
    case bitmap, symbol(String)
    var errorDescription: String? {
        switch self {
        case .bitmap: return "无法创建图标位图。"
        case .symbol(let name): return "无法绘制系统图标 " + name
        }
    }
}

private func bitmap(_ width: Int, _ height: Int) throws -> NSBitmapImageRep {
    guard let rep = NSBitmapImageRep(bitmapDataPlanes: nil, pixelsWide: width, pixelsHigh: height,
        bitsPerSample: 8, samplesPerPixel: 4, hasAlpha: true, isPlanar: false,
        colorSpaceName: .deviceRGB, bytesPerRow: width * 4, bitsPerPixel: 32) else { throw RenderError.bitmap }
    return rep
}

private func draw(_ image: NSImage, into rep: NSBitmapImageRep, center: NSPoint, extent: CGFloat) throws {
    guard let context = NSGraphicsContext(bitmapImageRep: rep),
          max(image.size.width, image.size.height) > 0 else { throw RenderError.bitmap }
    let scale = extent / max(image.size.width, image.size.height)
    let w = image.size.width * scale, h = image.size.height * scale
    NSGraphicsContext.saveGraphicsState()
    defer { NSGraphicsContext.restoreGraphicsState() }
    NSGraphicsContext.current = context
    context.imageInterpolation = .high
    image.draw(in: NSRect(x: center.x - w/2, y: center.y - h/2, width: w, height: h),
               from: .zero, operation: .sourceOver, fraction: 1)
}

private func trim(_ image: NSImage) throws -> NSImage {
    let rep = try bitmap(256, 256)
    try draw(image, into: rep, center: NSPoint(x: 128, y: 128), extent: 216)
    guard let data = rep.bitmapData else { throw RenderError.bitmap }
    var left = 256, right = -1, top = 256, bottom = -1
    for y in 0..<256 {
        for x in 0..<256 where data[y * rep.bytesPerRow + x * 4 + 3] > 3 {
            left = min(x, left); right = max(x, right)
            top = min(y, top); bottom = max(y, bottom)
        }
    }
    guard right >= left, bottom >= top else { throw RenderError.bitmap }
    let bounds = CGRect(x: left, y: top, width: right-left+1, height: bottom-top+1)
    guard let cropped = rep.cgImage?.cropping(to: bounds) else { throw RenderError.bitmap }
    return NSImage(cgImage: cropped, size: bounds.size)
}

private func atlas(_ symbols: [Symbol], trimMargins: Bool) throws -> String {
    let rep = try bitmap(cell * symbols.count, cell)
    for (index, item) in symbols.enumerated() {
        guard let image = NSImage(systemSymbolName: item.0, accessibilityDescription: nil)?
            .withSymbolConfiguration(.init(pointSize: trimMargins ? 140 : 80, weight: item.1))
            else { throw RenderError.symbol(item.0) }
        let glyph = trimMargins ? try trim(image) : image
        try draw(glyph, into: rep, center: NSPoint(x: index * cell + cell/2, y: cell/2),
                 extent: trimMargins ? 120 : CGFloat(cell))
    }
    guard let png = rep.representation(using: .png, properties: [:]) else { throw RenderError.bitmap }
    return "data:image/png;base64," + png.base64EncodedString()
}

do {
    let translate = NSImage(systemSymbolName: "translate", accessibilityDescription: nil) == nil
        ? "character.bubble" : "translate"
    let controls: [Symbol] = [
        ("backward.fill", .regular), ("play.fill", .regular), ("pause.fill", .regular),
        ("forward.fill", .regular), ("shuffle", .bold), ("repeat", .bold), ("repeat.1", .bold),
        ("ellipsis", .bold), ("star", .semibold), ("star.fill", .semibold),
        ("quote.bubble", .semibold), ("list.bullet", .semibold), (translate, .semibold)
    ]
    let volume: [Symbol] = [("speaker.fill", .semibold), ("speaker.slash.fill", .semibold),
                             ("speaker.wave.3.fill", .semibold)]
    let output = try ["transport": atlas(controls, trimMargins: true),
                      "speakers": atlas(volume, trimMargins: false),
                      "miniIcon": atlas([("pip.enter", .regular)], trimMargins: true)]
    FileHandle.standardOutput.write(try JSONSerialization.data(withJSONObject: output))
} catch {
    FileHandle.standardError.write(Data((error.localizedDescription + "\n").utf8))
    exit(EXIT_FAILURE)
}
