/**
 * [INPUT]: 依赖网易云页面 #root 的 React 树。按 foundation.calcPosition、adapter 与 containerEl 识别 Semi 提示框组件。
 * [OUTPUT]: 导出 installResizeGuard()。隐藏的提示框在窗口缩放时不再测量和重排。
 * [POS]: 经 toString 注入页面，与 playback.mjs 并列。只拦截提示框的缩放回调，不改显示与定位流程。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export function installResizeGuard() {
  if (location.protocol !== 'orpheus:' || window.__hlResizeGuard) return;
  window.__hlResizeGuard = true;

  // ============ 缩放卡顿的来源 ============
  // 网易云的 Semi 提示框挂载后常驻 window resize 监听，隐藏时也不解绑。
  // 每次缩放，每个提示框读三次矩形并同步 setState。三十余个提示框逐帧强制排版。
  // 缩放回调以无参数调用 calcPosition。弹层未插入时跳过；显示流程先插入弹层，照常定位。
  const RESCAN = 1000; // 尚未找到组件类时，两次扫描的最短间隔，毫秒。
  let tooltipClass = null, lastScan = -Infinity;

  function isTooltip(node) {
    return Boolean(node?.adapter && 'containerEl' in node && typeof node.foundation?.calcPosition === 'function');
  }
  function guard(component) {
    const foundation = component.foundation;
    if (!foundation || foundation.__hlGuarded || typeof foundation.calcPosition !== 'function') return;
    const calcPosition = foundation.calcPosition;
    foundation.calcPosition = function (...args) {
      if (!args.length && !component.containerEl?.current) return;
      return calcPosition.apply(this, args);
    };
    foundation.__hlGuarded = true;
  }
  // 找到组件类后改写其挂载钩子，之后挂载的提示框不再需要扫描。
  function adopt(Component) {
    if (tooltipClass) return;
    tooltipClass = Component;
    const mount = Component.prototype.componentDidMount;
    Component.prototype.componentDidMount = function (...args) {
      guard(this);
      return mount?.apply(this, args);
    };
  }
  function scan() {
    lastScan = performance.now();
    const container = document.getElementById('root')?._reactRootContainer;
    const root = container?._internalRoot?.current || container?.current;
    if (!root) return;
    for (const stack = [root]; stack.length;) {
      const fiber = stack.pop();
      if (isTooltip(fiber.stateNode)) {
        guard(fiber.stateNode);
        adopt(fiber.stateNode.constructor);
      }
      if (fiber.child) stack.push(fiber.child);
      if (fiber.sibling) stack.push(fiber.sibling);
    }
  }
  // 文档开始时注册，先于网易云的监听执行。
  window.addEventListener('resize', () => {
    if (!tooltipClass && performance.now() - lastScan >= RESCAN) scan();
  }, true);
  if (document.readyState !== 'loading') scan();
  else document.addEventListener('DOMContentLoaded', scan, { once: true });
}
