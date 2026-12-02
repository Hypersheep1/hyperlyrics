/**
 * [INPUT]: 网易云用 vinyl-mode 标记详情。Mac 网页桥接收原生窗口命令。玻璃助手报告主屏顶部。
 * [OUTPUT]: installLyricWindow 在详情内解除桌面尺寸下限，退出时还原窗口大小与常规下限。
 * [POS]: apply-fonts.mjs 在主文档安装一次。拖动由 macOS 处理。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export function installLyricWindow() {
  if (location.protocol !== 'orpheus:' || window.top !== window || window.__hlLyricWindow) return;
  if (!document.body) {
    document.addEventListener('DOMContentLoaded', installLyricWindow, { once: true });
    return;
  }
  window.__hlLyricWindow = true;
  let entry, lastExit, waitForNormal = false, serial = 0;
  const ready = new MutationObserver(sync);
  function send(bridge, command, ...params) {
    bridge.postMessage({ method: 'call', command: 'winhelper.' + command, params, seq: 'hyperlyrics-window-' + ++serial });
  }
  function limit(bridge, x, y) {
    send(bridge, 'setWindowSizeLimit', { x, y }, { x: 0, y: 0 });
  }
  function fullScreen() {
    return document.fullscreenElement || (outerWidth === screen.width && outerHeight === screen.height);
  }
  function restore(leavingDocument = false) {
    ready.disconnect();
    if (!entry) return;
    if (!leavingDocument && fullScreen()) { waitForNormal = true; return; }
    const { bridge, frame, minimum } = entry;
    entry = undefined;
    lastExit = { frame, time: performance.now() };
    const changed = outerWidth !== frame.width || outerHeight !== frame.height || screenX !== frame.x || screenY !== frame.y;
    const restoreFrame = changed && !fullScreen();
    if (restoreFrame) {
      const top = window.__hlPrimaryScreenTop ?? screen.height;
      send(bridge, 'setWindowPosition', { ...frame, y: top - frame.y - frame.height, topmost: false });
    }
    // 定位命令同时把目标尺寸设为下限。还原大窗后再放开到网易云的常规下限。
    if (!restoreFrame || minimum.x !== frame.width || minimum.y !== frame.height) limit(bridge, minimum.x, minimum.y);
  }
  function sync() {
    if (!document.body.classList.contains('vinyl-mode')) { restore(); return; }
    if (entry) return;
    if (fullScreen()) { waitForNormal = true; return; }
    const bridge = window.ncmChannelOSX;
    if (!bridge?.postMessage || !document.querySelector('#page_pc_mini_bar')) {
      ready.observe(document.body, { subtree: true, childList: true });
      return;
    }
    ready.disconnect();
    // 快速收起又展开时，上一条原生还原命令仍可能在队列中。
    const frame = lastExit && performance.now() - lastExit.time < 400 ? lastExit.frame :
      { x: screenX, y: screenY, width: outerWidth, height: outerHeight };
    lastExit = undefined;
    if (frame.width <= 0 || frame.height <= 0) return;
    const minimum = { x: Math.min(1056, frame.width), y: Math.min(752, frame.height, screen.availHeight - 80) };
    entry = { bridge, frame, minimum };
    // 传两个零会让 Mac 客户端保留旧下限。一点把可拖范围交给 AppKit。
    limit(bridge, 1, 1);
  }
  new MutationObserver(sync).observe(document.body, { attributes: true, attributeFilter: ['class'] });
  // 全屏没有可拖动的边框。退出全屏后再取普通窗口尺寸。
  function resumeNormal() {
    if (waitForNormal && !fullScreen()) { waitForNormal = false; sync(); }
  }
  window.addEventListener('resize', resumeNormal);
  document.addEventListener('fullscreenchange', resumeNormal);
  window.addEventListener('pagehide', () => { waitForNormal = false; restore(true); });
  window.addEventListener('pageshow', sync);
  window.addEventListener('load', sync, { once: true });
  sync();
}
