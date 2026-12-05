/**
 * [INPUT]: attach-player 的 UpdateBridge 经 window.__hlUpdate 推送版本状态。playback.mjs 创建「更多」菜单的 .hl-actions 列表。
 * [OUTPUT]: installUpdateNotice 在「更多」菜单末尾维护一行版本状态。可检查时，点按经 hlUpdateRequest 请求立即检查。
 * [POS]: 独立的页面模块，按函数源码注入。菜单打开前补上版本行，系统菜单与网页菜单读取同一列表。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export function installUpdateNotice() {
  if (location.protocol !== 'orpheus:' || window.__hlUpdate) return;
  let status;
  // 返回 [标题, 能否点按]。进行中的状态不可点按，避免重复请求。
  function describe({ version, state, latest, canCheck }) {
    const name = 'MeloLyrics ' + version;
    if (!canCheck) return [name, false];
    switch (state) {
      case 'checking': return ['正在检查更新…', false];
      case 'downloading': return ['正在下载 MeloLyrics ' + latest + '…', false];
      case 'ready': return ['MeloLyrics ' + latest + ' 已就绪，退出网易云后自动安装', false];
      case 'current': return [name + ' · 已是最新版本', true];
      case 'failed': return [name + ' · 检查更新失败，点按重试', true];
      case 'off': return [name + ' · 自动更新已关闭，点按检查', true];
      default: return [name + ' · 检查更新', true];
    }
  }
  function render(line) {
    const [title, actionable] = describe(status);
    if (line.textContent !== title) line.textContent = title;
    line.disabled = !actionable;
  }
  function ensure(list) {
    let line = list.querySelector(':scope > .hl-version');
    if (!line) {
      line = document.createElement('button');
      line.type = 'button';
      line.className = 'hl-version';
      line.onclick = () => { line.closest('details').open = false; window.hlUpdateRequest?.('check'); };
      list.append(document.createElement('hr'), line);
    }
    render(line);
  }
  // 「更多」菜单会随歌名重建。捕获阶段先于菜单自身的点击处理，打开前补上版本行。
  document.addEventListener('click', event => {
    const summary = event.target.closest?.('.hl-actions > summary');
    if (summary && status) ensure(summary.nextElementSibling);
  }, true);
  window.__hlUpdate = next => {
    status = next;
    for (const line of document.querySelectorAll('.hl-actions .hl-version')) render(line);
  };
  window.hlUpdateRequest?.('hello');
}
