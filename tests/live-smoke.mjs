/**
 * [INPUT]: 已运行的官方网易云回环调试端口。host.mjs 提供 DOM 与 React 状态入口。
 * [OUTPUT]: JSON 记录逐格断言、绘制轨道、输入命中与遮挡结构、会话异常历史和版本。
 * [POS]: 独占巡检入口。仅在前台页发起操作。异常后核对原生窗口与页面初态。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { execFile } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { homedir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';
import { promisify, isDeepStrictEqual } from 'node:util';
import { createHostAdapter } from '../src/host.mjs';

const run = promisify(execFile);
const address = '127.0.0.1';
const reason = error => error.message;
const modes = ['classic', 'lyric', 'cover'];
const views = ['lyrics', 'queue', 'none'];

async function plist(path) {
  return run('/usr/bin/plutil', ['-extract', 'CFBundleShortVersionString', 'raw', '-o', '-', path], { timeout: 1500 })
    .then(({ stdout }) => stdout.trim(), () => null);
}

// 宗卷不区分大小写。ps 报告磁盘上的拼写，先还原成磁盘拼写再逐字比较。
function officialPaths(app = '/Applications/NetEaseMusic.app') {
  const real = path => { try { return realpathSync.native(path); } catch { return path; } };
  const root = real(app);
  return { app: root, executable: real(root + '/Contents/MacOS/NeteaseMusic') };
}

async function officialSession() {
  const { app, executable } = officialPaths();
  const { stdout } = await run('/bin/ps', ['-ww', '-ax', '-o', 'pid=,command='], { timeout: 1500 });
  const listeners = [];
  for (const line of stdout.split('\n')) {
    const match = /^\s*(\d+)\s+(.+)$/.exec(line);
    if (!match || !match[2].startsWith(executable + ' ')) continue;
    const port = Number(/(?:^|\s)--remote-debugging-port=(\d+)(?:\s|$)/.exec(match[2])?.[1]);
    if (!Number.isInteger(port) || port < 1 || port > 65535) continue;
    const { stdout: sockets } = await run('/usr/sbin/lsof',
      ['-nP', '-a', '-p', match[1], '-iTCP:' + port, '-sTCP:LISTEN', '-Fn'], { timeout: 1500 })
      .catch(error => { if (error.code === 1) return { stdout: '' }; throw error; });
    const names = sockets.split('\n').filter(entry => entry.startsWith('n'));
    if (names.length && names.every(entry => entry === 'n' + address + ':' + port)) listeners.push(port);
  }
  if (listeners.length !== 1) return { skip: '未找到唯一由官方网易云进程监听的回环调试端口' };
  const [client, installedSkin] = await Promise.all([
    plist(app + '/Contents/Info.plist'),
    plist(homedir() + '/Library/Application Support/io.github.hypersheep1.hyperlyrics/MeloLyrics.app/Contents/Info.plist'),
  ]);
  return { port: listeners[0], client, installedSkin };
}

export async function openPage(port, fixtureUrl = null) {
  if (fixtureUrl && new URL(fixtureUrl).hostname !== address) throw new Error('夹具只接受回环页面');
  const protocol = fixtureUrl ? 'http:' : 'orpheus:';
  const endpoint = new URL('http://' + address + ':' + port);
  const get = async path => {
    const response = await fetch(new URL(path, endpoint), { signal: AbortSignal.timeout(1500), redirect: 'error' });
    if (!response.ok) throw new Error('调试端点返回 HTTP ' + response.status);
    return response.json();
  };
  const [targets, version] = await Promise.all([get('/json/list'), get('/json/version')]);
  const pages = targets.filter(target => target.type === 'page' && target.webSocketDebuggerUrl &&
    (fixtureUrl ? target.url === fixtureUrl : target.url.startsWith(protocol)));
  if (pages.length !== 1) return { skip: '调试端口没有唯一的匹配页面' };
  const target = pages[0];
  const url = new URL(target.webSocketDebuggerUrl);
  if (url.protocol !== 'ws:' || url.host !== endpoint.host || url.username || url.password ||
      url.pathname !== '/devtools/page/' + target.id || url.search || url.hash) {
    throw new Error('页面调试地址不匹配回环端口及目标编号');
  }

  const socket = new WebSocket(url);
  function opened(resolve, reject) {
    const timer = setTimeout(() => reject(new Error('连接页面超时')), 1500);
    socket.addEventListener('open', () => { clearTimeout(timer); resolve(); }, { once: true });
    socket.addEventListener('error', () => { clearTimeout(timer); reject(new Error('连接页面失败')); }, { once: true });
  }
  try { await new Promise(opened); }
  catch (error) { socket.close(); throw error; }
  let id = 0;
  const pending = new Map();
  const errors = [];
  socket.addEventListener('close', () => {
    for (const finish of pending.values()) finish({ error: { message: '页面连接已断开' } });
  });
  socket.addEventListener('message', event => {
    const message = JSON.parse(event.data);
    pending.get(message.id)?.(message);
    if (message.method === 'Runtime.exceptionThrown') {
      const { exceptionDetails, timestamp } = message.params;
      errors.push({ message: exceptionDetails.text + ' ' + (exceptionDetails.exception?.className ?? ''), timestamp });
    }
    if (message.method === 'Log.entryAdded' && message.params.entry.level === 'error' &&
        ['javascript', 'rendering'].includes(message.params.entry.source)) {
      const { source, timestamp } = message.params.entry;
      errors.push({ message: source + ' 日志错误', timestamp });
    }
  });
  function command(method, params = {}, timeout = 2500) {
    if (socket.readyState !== WebSocket.OPEN) throw new Error('页面连接不可用');
    return new Promise((resolve, reject) => {
      const n = ++id;
      const finish = message => {
        clearTimeout(timer);
        pending.delete(n);
        if (message.error) reject(new Error(method + ' ' + message.error.message));
        else resolve(message.result);
      };
      const timer = setTimeout(() => finish({ error: { message: '回复超时' } }), timeout);
      pending.set(n, finish);
      try { socket.send(JSON.stringify({ id: n, method, params })); }
      catch (error) { finish({ error }); }
    });
  }
  // ============ 固定页面入口 ============
  async function page(action = 'read', value = null, restoring = false) {
    const result = await command('Runtime.evaluate', {
      expression: '(' + pageOperation + ')(' + [protocol, action, value, restoring].map(item => JSON.stringify(item)).join(',') +
        ',(' + createHostAdapter + ')())',
      returnByValue: true, awaitPromise: true,
    }, action === 'idle' ? 9000 : 2500);
    if (result.exceptionDetails) throw new Error('页面操作异常: ' + (result.exceptionDetails.exception?.description ??
      result.exceptionDetails.text).split('\n')[0].slice(0, 200));
    return result.result.value;
  }
  return {
    command, page, errors, close: () => socket.close(), targetId: target.id,
    engine: { product: version.Browser ?? null, protocol: version['Protocol-Version'] ?? null,
      chromium: /(?:Chrome|Chromium)\/([\d.]+)/.exec(version.Browser ?? '')?.[1] ??
        /(?:Chrome|Chromium)\/([\d.]+)/.exec(version['User-Agent'] ?? '')?.[1] ?? null },
  };
}

function pageOperation(protocol, action, value, restoring, host) {
  if (location.protocol !== protocol) throw new Error('页面协议已改变');
  const page = document.querySelector(host.page);
  const find = selector => page?.querySelector(selector);
  const footer = find('.page-footer');
  const store = host.storeOf(footer?.querySelector('.middle')) || host.storeOf(page);
  const state = store?.getState();
  const scene = state?.['page:vinylPage'];
  const effects = state?.['page:vinylEffect'];
  const tabs = find('[class^="TrackDisplayContainer_"] > .tab-group');
  const menu = find('.page-header .right.draggable :is(button,[role="button"])[aria-haspopup="menu"][aria-controls][aria-expanded]');
  const modeLabels = { classic: '经典模式', lyric: '歌词模式', cover: '封面模式' };
  const menuRoot = menu && document.getElementById(menu.getAttribute('aria-controls'));
  const toggle = page?.id && [...document.querySelectorAll('button[aria-expanded][aria-controls]')]
    .filter(node => node.getAttribute('aria-controls') === page.id &&
      ['展开播放页', '收起播放页'].includes(node.getAttribute('aria-label')));
  const collapse = toggle?.length === 1 && !page.contains(toggle[0]) ? toggle[0] : null;
  const collapsed = collapse ? collapse.getAttribute('aria-expanded') === 'false' : null;
  const queue = document.getElementById('page_pc_playlist');
  const queueButton = document.querySelector('[data-testid="tid_playbar_playlist_btn"]');
  const storedLyrics = () => {
    try { return localStorage.getItem('hl-lyrics'); } catch { return undefined; }
  };
  const buttons = { lyrics: find('.hl-view-lyrics'), queue: find('.hl-view-queue') };

  function bounds(node, { blockers = false } = {}) {
    if (!node) return null;
    const rect = node.getBoundingClientRect();
    const left = Math.max(0, rect.left), top = Math.max(0, rect.top);
    const right = Math.min(innerWidth, rect.right), bottom = Math.min(innerHeight, rect.bottom);
    let exposed = right > left && bottom > top;
    for (let el = node; el && exposed; el = el.parentElement) {
      const css = getComputedStyle(el);
      exposed = css.display !== 'none' && css.visibility === 'visible' && Number(css.opacity) > .01;
    }
    const points = exposed ? [[.5, .5], [.1, .5], [.9, .5], [.5, .1], [.5, .9]] : [];
    const topElements = new Set();
    const hit = points.some(([x, y]) => {
      const element = document.elementFromPoint(left + (right - left) * x, top + (bottom - top) * y);
      if (blockers && element) topElements.add(element);
      return node.contains(element);
    });
    const result = { visible: exposed, hit,
      rect: [rect.x, rect.y, rect.width, rect.height].map(n => Math.round(n)) };
    if (blockers && !hit && exposed) {
      result.blockers = [...topElements].map(element => ({
        tag: element.localName,
        classes: [...element.classList].filter(name => /^[a-zA-Z_-][a-zA-Z0-9_-]{0,63}$/.test(name)).slice(0, 6),
        pointerEvents: getComputedStyle(element).pointerEvents,
      }));
    }
    return result;
  }
  function click(node) {
    // 操作自身使页面隐藏时，仍可在焦点未转移的页面执行反向操作。
    if ((document.hidden && !restoring) || !document.hasFocus() || !node?.isConnected || node.matches(':disabled,[aria-disabled="true"]') || !bounds(node)?.hit) {
      throw new Error('目标控件当前不可点');
    }
    node.click();
  }
  if (action === 'wake') {
    if (scene?.externalBarHidden === true && page && !document.hidden && document.hasFocus()) {
      const rect = page.getBoundingClientRect();
      page.dispatchEvent(new MouseEvent('mousemove', {
        bubbles: true, clientX: Math.round(rect.width / 2 + rect.left), clientY: Math.round(rect.height / 2 + rect.top),
      }));
    }
    return;
  }
  if (action === 'idle') return new Promise(resolve => {
    const foreground = () => !document.hidden && document.hasFocus();
    const sample = { foregroundAtStart: foreground(), footerHovered: Boolean(footer?.matches(':hover')),
      moves: 0, input: 0, visibilityChanges: 0, focusLosses: 0 };
    if (!sample.foregroundAtStart) return resolve({ ...sample, seconds: 0, foregroundAtEnd: false });
    const listeners = new AbortController();
    const options = { capture: true, signal: listeners.signal };
    window.addEventListener('mousemove', () => sample.moves++, options);
    for (const event of ['pointerdown', 'wheel', 'keydown']) window.addEventListener(event, () => sample.input++, options);
    document.addEventListener('visibilitychange', () => sample.visibilityChanges++, options);
    window.addEventListener('blur', () => sample.focusLosses++, options);
    setTimeout(() => {
      listeners.abort();
      resolve({ ...sample, foregroundAtEnd: foreground() });
    }, 7000);
  });
  if (action === 'frame') return new Promise(resolve => {
    const start = performance.now();
    const timeout = setTimeout(() => { cancelAnimationFrame(frame); resolve(null); }, 650);
    const frame = requestAnimationFrame(() => {
      clearTimeout(timeout);
      resolve(performance.now() - start);
    });
  });
  if (action === 'menu') {
    if (!menu) throw new Error('模式菜单缺席');
    if ((menu.getAttribute('aria-expanded') === 'true') !== value) click(menu);
    return;
  }
  if (action === 'mode') {
    const items = [...(menuRoot?.querySelectorAll('[role="menuitemradio"]') ?? [])];
    const byMode = Object.fromEntries(Object.entries(modeLabels).map(([key, label]) =>
      [key, items.filter(node => (node.getAttribute('aria-label') || node.textContent.trim()) === label)]));
    if (Object.values(byMode).some(nodes => nodes.length !== 1 || !bounds(nodes[0])?.hit ||
        nodes[0].matches(':disabled,[aria-disabled="true"]')) ||
        byMode[effects?.displayMode]?.[0]?.getAttribute('aria-checked') !== 'true') return false;
    if (effects.displayMode !== value) click(byMode[value][0]);
    return true;
  }
  if (action === 'collapse') {
    if (collapsed === null) throw new Error('收起与展开按钮缺席');
    if (collapsed !== value) click(collapse);
    return;
  }
  if (action === 'view') {
    const current = page?.dataset.hlView;
    if (value === current) return;
    click(value === 'queue' || current === 'queue' ? buttons.queue : buttons.lyrics);
    return;
  }
  if (action === 'restoreLyricsKey') {
    if ((storedLyrics() !== 'off') !== (value !== 'off')) throw new Error('歌词开关与初态不同');
    if (value === null) localStorage.removeItem('hl-lyrics');
    else localStorage.setItem('hl-lyrics', value);
    return;
  }
  if (action !== 'read') throw new Error('未知页面操作');

  const stage = find('.hl-stage');
  const current = stage?.querySelector('.hl-line[aria-current="true"]');
  const words = [...(current?.querySelectorAll('.hl-words > :is(.hl-word,.hl-phrase)') ?? [])];
  const partial = words.filter(node => node.dataset.fill === 'partial' && !node.hasAttribute('data-drawn'));
  const clip = partial.map(node => getComputedStyle(node).webkitBackgroundClip);
  const marking = partial.find(node => bounds(node)?.visible);
  const r = marking?.getBoundingClientRect();
  const sample = r && r.x >= 0 && r.y >= 0 && r.right <= innerWidth && r.bottom <= innerHeight &&
    r.width > 0 && r.height > 0 && r.width <= 400 && r.height <= 180 ?
    { x: r.x + scrollX, y: r.y + scrollY, width: r.width, height: r.height, scale: 1 } : null;
  const styleIds = { playback: 'hl-playback-style', 'lyric-motion': 'hl-motion-style', backdrop: 'hl-backdrop-style' };
  const jsVersions = Object.fromEntries([...Object.keys(styleIds), 'resize-guard', 'typography', 'update-notice']
    .map(name => [name, window.__hlJsVersions?.[name] ?? null]));
  const cssVersions = Object.fromEntries(Object.entries(styleIds)
    .map(([name, id]) => [name, document.getElementById(id)?.dataset.hlCssVersion ?? null]));
  const control = (node, options) => ({ ...bounds(node, { blockers: true, ...options }),
    enabled: Boolean(node && !node.matches(':disabled,[aria-disabled="true"]')) });
  const rail = footer?.querySelector(host.rail);
  const track = rail?.querySelector('.track');
  const trackBounds = bounds(track);
  const trackCss = track && getComputedStyle(track);
  // 原生输入只接收事件。合成轨道的底色即使在进度为零时仍应绘制。
  const painted = Boolean(trackCss && (trackCss.backgroundImage !== 'none' ||
    !/^(?:transparent|rgba\(.*?,\s*0(?:\.0+)?\))$/.test(trackCss.backgroundColor)));
  return {
    page: Boolean(page), styled: Boolean(page?.dataset.hlPlayer), expanded: collapsed === null ?
      Boolean(page?.hasAttribute('data-hl-covered') || (bounds(footer)?.visible && !footer?.hasAttribute('data-hl-offstage'))) : !collapsed,
    covered: Boolean(page?.hasAttribute('data-hl-covered')), collapsed, collapseReady: Boolean(bounds(collapse)?.hit),
    hostMode: effects?.displayMode ?? null, resource: effects?.currentResourceId === 'default' ? 'default' :
      effects?.currentResourceId ? 'custom' : null,
    pageFreeze: scene?.pageFreeze ?? null, externalBarHidden: scene?.externalBarHidden ?? null,
    scene: page?.dataset.hlScene ?? null, menuOpen: menu ? menu.getAttribute('aria-expanded') === 'true' : null,
    menuReady: Boolean(bounds(menu)?.hit),
    view: page?.dataset.hlView ?? null, lyricsKey: storedLyrics(), queue: bounds(queue),
    queueReady: Boolean(queueButton && !queueButton.matches(':disabled,[aria-disabled="true"]')),
    // 视图键先于原生侧栏切换。两者不一致时侧栏仍在挂载或退场。
    queuePending: (page?.dataset.hlView === 'queue') !== Boolean(document.querySelector('#page_pc_playlist:not(.cmd-sidesheet-inner[class*="content_hide"] *)')),
    viewReady: Object.values(buttons).every(node => bounds(node)?.hit),
    art: bounds(find('.hl-artwork')), footer: bounds(footer, { blockers: true }), footerHovered: Boolean(footer?.matches(':hover')),
    viewport: [innerWidth, innerHeight], dpr: devicePixelRatio, domFullscreen: Boolean(document.fullscreenElement),
    reducedMotion: matchMedia('(prefers-reduced-motion: reduce)').matches,
    focus: document.hasFocus(), documentHidden: document.hidden,
    skinVersion: new Set(Object.values(jsVersions)).size === 1 ? jsVersions.playback : null,
    jsVersions, cssVersions,
    controlsVersion: document.getElementById('hl-playback-style')?.dataset.controlsVersion ?? null,
    styles: Object.fromEntries(Object.values(styleIds).map(id => {
      const sheet = document.getElementById(id)?.sheet;
      return [id, Boolean(sheet && !sheet.disabled && sheet.cssRules.length)];
    })),
    failures: Array.isArray(window.__hlFailures) ? window.__hlFailures.slice(0, 30) : null,
    play: control(footer?.querySelector('.middle .play-btn')),
    progress: {
      track: { ...trackBounds, painted, visible: Boolean(trackBounds?.visible && painted) },
      // 网易云的 range 输入为 0×0，指针事件由滑块容器接收。命中测试针对容器。
      hit: control(rail),
    },
    volume: control(footer?.querySelector('.hl-volume input[type="range"]')),
    tabs: bounds(tabs), tabsExpected: Boolean(page?.hasAttribute('data-hl-covered') &&
      page.dataset.hlView === 'lyrics' && page.dataset.hlScene !== 'comment' &&
      tabs?.matches('[data-hl-near],:hover,:has(:focus-visible)')),
    nativeLyrics: Boolean(find(host.list + ' li.line')), stage: bounds(stage),
    active: Boolean(current), words: words.length, drawn: words.filter(node => node.querySelector(':scope[data-drawn] > .hl-ink')).length,
    clip, sample, backdropPainted: Boolean(page?.hasAttribute('data-hl-painted')),
  };
}

function assertions(state, errors, expectControls) {
  const checks = [];
  function check(name, ok, detail) {
    checks.push({ name, status: ok === null ? 'skipped' : ok ? 'passed' : 'failed', detail });
  }
  for (const [name, enabled] of Object.entries(state.styles)) check(name, enabled);
  check('注入失败', state.failures?.length === 0, state.failures);
  check('页面错误', errors.length === 0, errors);
  for (const [name, control] of Object.entries({ play: state.play, volume: state.volume })) {
    check(name, expectControls ? Boolean(control.visible && control.hit && control.enabled) : null,
      expectControls ? control : '收起、评论页或原版布局');
  }
  check('progress-track', expectControls ? state.progress.track.visible : null, state.progress?.track);
  check('progress-hit', expectControls ? state.progress.hit.hit === true : null, state.progress?.hit);
  const lyricView = expectControls && state.view === 'lyrics';
  check('歌词舞台', lyricView && state.nativeLyrics ? state.stage?.visible === true :
    expectControls && ['queue', 'none'].includes(state.view) ? !state.stage?.visible : null,
    lyricView && !state.nativeLyrics ? '没有可用歌词' : state.view);
  check('当前歌词行', lyricView && state.nativeLyrics ? state.active : null);
  check('当前行填色', lyricView && state.words > 0 && (state.clip.length || state.drawn) ?
    state.clip.every(clip => clip === 'text') : null,
    state.clip.length || state.drawn ? { drawn: state.drawn, clip: state.clip } : '当前行无逐词绘制或未处于部分填色');
  check('顶部标签', expectControls ? (state.tabs?.visible === true) === state.tabsExpected : null,
    { expected: state.tabsExpected, actual: state.tabs });
  if (expectControls && state.view === 'queue') check('队列面板', state.queue?.visible === true);
  if (expectControls && state.view === 'none') check('封面', state.art?.visible === true);
  check('背景绘制', null, state.backdropPainted ? '已绘制，未测 GPU 帧时间' : '无绘制标记，硬件能力未确认');
  return checks;
}

async function until(read, done, label) {
  const end = Date.now() + 2000;
  do {
    const value = await read();
    if (done(value)) return value;
    await delay(80);
  } while (Date.now() < end);
  throw new Error(label + '未在时限内稳定');
}

const restoredFields = ['view', 'lyricsKey', 'hostMode', 'collapsed', 'menuOpen', 'reducedMotion', 'domFullscreen', 'viewport'];
const compare = (initial, after) => restoredFields.filter(key => !isDeepStrictEqual(initial[key], after[key]));

export function smokeStatus({ cases, finalError, differences }, aborted = false) {
  if (aborted || finalError || differences?.length ||
      cases.some(result => result.status === 'failed' || result.pageErrors?.length)) return 'failed';
  const passed = cases.filter(result => result.status === 'passed').length;
  if (!passed) return 'skipped';
  return passed === cases.length ? 'passed' : 'partial';
}

export async function inspect(session, versions = {}, interrupted = () => false) {
  const { command, page, errors, engine, targetId } = session;
  const report = { versions: { ...versions, engine }, cases: [] };
  const startedAt = Date.now();
  const fresh = entry => Number.isFinite(entry.timestamp) && entry.timestamp > startedAt;
  const newErrors = offset => errors.slice(offset).filter(fresh).map(entry => entry.message);
  const history = () => errors.filter(entry => !fresh(entry)).map(({ message, timestamp }) => ({
    message, timestamp: Number.isFinite(timestamp) ? timestamp : null,
  }));
  let windowId, bounds;
  try {
    await command('Runtime.enable');
    report.logDomain = await command('Log.enable').then(() => true, () => false);
    report.performance = await command('Performance.enable').then(() => 'CDP Performance', () => null);
    try {
      const window = await command('Browser.getWindowForTarget', { targetId });
      const confirmed = await command('Browser.getWindowBounds', { windowId: window.windowId });
      bounds = confirmed.bounds;
      windowId = window.windowId;
    } catch (error) {
      bounds = null;
      report.windowUnavailable = reason(error);
    }
    report.initial = { page: await page(), window: bounds };
  } catch (error) {
    return { ...report, sessionHistory: history(), status: 'failed', reason: reason(error) };
  }
  const initial = report.initial.page;
  report.initial.pageErrors = newErrors(0);
  report.sessionHistory = history();
  report.versions.pageSkin = initial.skinVersion;
  report.versions.pageJs = initial.jsVersions;
  report.versions.pageCss = initial.cssVersions;
  report.versions.controls = initial.controlsVersion;
  if (!initial.page && !Object.values(initial.styles).some(Boolean)) {
    return { ...report, status: 'skipped', reason: '目标未加载 MeloLyrics 或播放详情' };
  }
  const readWindow = () => windowId == null ? null : command('Browser.getWindowBounds', { windowId }).then(data => data.bounds);
  const setBounds = next => command('Browser.setWindowBounds', { windowId, bounds: next });
  const media = features => command('Emulation.setEmulatedMedia', { features });
  const metrics = async () => {
    if (!report.performance) return null;
    const data = await command('Performance.getMetrics').catch(() => null);
    return data && Object.fromEntries(data.metrics.filter(item =>
      ['TaskDuration', 'ScriptDuration', 'LayoutCount', 'RecalcStyleCount'].includes(item.name))
      .map(item => [item.name, item.value]));
  };
  let dirty = false;
  async function cell(name, { skip, change, expected, restore, idle = false, collapsed = false } = {}) {
    const result = { name };
    report.cases.push(result);
    if (dirty || interrupted() || skip) {
      Object.assign(result, { status: 'skipped', reason: dirty ? '上一格恢复失败' : interrupted() ? '巡检已中断' : skip });
      return result;
    }
    const errorStart = name === '正常' ? 0 : errors.length;
    let changed = false;
    try {
      result.before = { page: await page(), window: await readWindow() };
      const differences = compare(initial, result.before.page);
      if (differences.length || !isDeepStrictEqual(bounds, result.before.window)) {
        dirty = true;
        throw new Error('进入前状态已改变 ' + differences.join(', '));
      }
      if (change && (result.before.page.documentHidden || !result.before.page.focus)) {
        throw new Skip('页面不在前台，未发起状态切换');
      }
      if (change) { changed = true; await change(result); }
      if (expected) await until(page, expected, name);
      await delay(950);
      result.metricsBefore = await metrics();
      const metricsStart = performance.now();
      if (!idle && result.metricsBefore) await delay(300);
      if (idle) result.idle = { seconds: 7, ...await page('idle') };
      result.observed = await page();
      result.window = await readWindow();
      result.metricsAfter = await metrics();
      if (result.metricsAfter) result.metricsElapsedMs = performance.now() - metricsStart;
      const observed = result.observed;
      // 闲置时仍按展开态检查。页脚的消失是待查缺陷。
      const expectControls = !collapsed && initial.expanded && observed.styled && observed.scene !== 'comment';
      result.checks = assertions(observed, newErrors(errorStart), expectControls);
      if (expected && !expected(observed)) result.checks.push({ name: '目标状态', status: 'failed' });
      const foreground = !observed.documentHidden && observed.focus;
      if (foreground && observed.sample && expectControls && observed.view === 'lyrics') {
        try {
          const image = await command('Page.captureScreenshot', { format: 'png', clip: observed.sample,
            fromSurface: true, captureBeyondViewport: false });
          result.wordPngBase64 = image.data;
        } catch (error) { result.pixelEvidence = reason(error); }
      } else result.pixelEvidence = foreground ? '无适合截图的部分填色词' : '页面不在前台，未截图';
      result.status = result.checks.some(check => check.status === 'failed') ? 'failed' : 'passed';
      if (!idle && !foreground) {
        result.reason = '观察时页面不在前台，保留窗口与控件读数';
        result.status = 'skipped';
      }
      if (idle) {
        const sample = result.idle;
        const interference = [];
        if (sample.moves || sample.input) interference.push('检测到鼠标或键盘输入');
        if (!sample.foregroundAtStart || !sample.foregroundAtEnd || sample.visibilityChanges || sample.focusLosses ||
            observed.documentHidden || !observed.focus) interference.push('页面离开前台或失去焦点');
        if (sample.footerHovered !== observed.footerHovered) {
          interference.push('页脚悬停发生变化');
        }
        if (interference.length) {
          result.reason = interference.join('，');
          result.status = 'skipped';
        }
      }
    } catch (error) {
      result.reason = reason(error);
      result.status = error instanceof Skip ? 'skipped' : 'failed';
    } finally {
      if (changed) {
        const recoveryErrors = [];
        try { await restore?.(); } catch (error) { recoveryErrors.push(reason(error)); }
        try {
          const snapshot = async () => ({ page: await page(), window: await readWindow() });
          result.restored = await snapshot();
          result.restored = await until(async () => {
            result.restored = await snapshot();
            return result.restored;
          }, state => !compare(initial, state.page).length && isDeepStrictEqual(bounds, state.window), '恢复');
          result.recoveryFrameMs = result.restored.page.documentHidden ? null :
            await page('frame').catch(error => { result.recoveryFrameUnavailable = reason(error); return null; });
        } catch (error) { recoveryErrors.push(reason(error)); }
        if (recoveryErrors.length) {
          dirty = true;
          result.status = 'failed';
          result.recoveryErrors = recoveryErrors;
        }
      }
      result.pageErrors = newErrors(errorStart);
      if (result.pageErrors.length && result.status !== 'skipped') result.status = 'failed';
    }
    return result;
  }
  class Skip extends Error {}
  async function setMode(mode, restoring = false) {
    try {
      await page('menu', true, restoring);
      await delay(250);
      if (!await page('mode', mode, restoring)) throw new Skip('未找到三种模式及匹配当前读数的原生菜单项');
      await until(page, state => state.hostMode === mode, '宿主模式');
    } finally {
      if ((await page()).menuOpen !== initial.menuOpen) await page('menu', initial.menuOpen, true);
    }
  }
  async function restoreMode() {
    const current = await page();
    if (current.externalBarHidden && !initial.externalBarHidden) {
      await page('wake');
      await until(page, state => !state.externalBarHidden && state.menuReady, '唤回页头');
    }
    if (current.hostMode !== initial.hostMode) await setMode(initial.hostMode, true);
  }
  async function setView(view, restoring = false) {
    for (let i = 0; i < 2; i++) {
      const previous = await page();
      if (previous.view === view) return;
      await page('view', view, restoring);
      await until(page, state => state.view !== previous.view && !state.queuePending &&
        (state.queue?.visible === true) === (state.view === 'queue'), '皮肤视图');
    }
    if ((await page()).view !== view) throw new Error('未到达目标皮肤视图');
  }
  async function restoreView() {
    try { await setView(initial.view, true); }
    finally {
      if ((await page()).lyricsKey !== initial.lyricsKey) await page('restoreLyricsKey', initial.lyricsKey);
    }
  }
  function windowChange(next) {
    return async result => {
      result.requestedWindow = next;
      try { await setBounds(next); }
      catch (error) {
        if (isDeepStrictEqual(bounds, await readWindow())) throw new Skip(reason(error));
        throw error;
      }
      await until(async () => {
        result.lastWindow = await readWindow();
        return result.lastWindow;
      }, state => Object.entries(next).every(([key, value]) => state[key] === value), '原生窗口');
    };
  }
  async function restoreWindow() {
    const current = await readWindow();
    if (isDeepStrictEqual(current, bounds)) return;
    const { windowState, ...geometry } = bounds;
    if (current.windowState !== 'normal') await setBounds({ windowState: 'normal' });
    const normal = await until(readWindow, state => state.windowState === 'normal', '窗口退出全屏');
    // Chromium 116 无头模式会因重复写入相同的窗口位置隐藏页面。
    if (Object.entries(geometry).some(([key, value]) => normal[key] !== value)) await setBounds(geometry);
    if (windowState !== 'normal') await setBounds({ windowState });
  }

  const active = initial.expanded && initial.styled;
  const usableWindow = bounds?.windowState === 'normal' && !initial.domFullscreen && !initial.documentHidden &&
    ['left', 'top', 'width', 'height'].every(key => Number.isInteger(bounds[key]));
  const modeSkip = active && !initial.externalBarHidden && modes.includes(initial.hostMode) && initial.menuReady ? null : '原生模式菜单或初始模式不可验证';
  const viewSkip = active && initial.scene !== 'comment' && views.includes(initial.view) && initial.viewReady &&
    initial.view !== 'queue' && !initial.queue?.visible && !initial.queuePending &&
    [null, 'on', 'off'].includes(initial.lyricsKey) &&
    (initial.view === 'lyrics') === (initial.lyricsKey !== 'off') ? null : '视图、歌词设置或队列初态不可可靠恢复';
  const collapseSkip = active && initial.collapseReady && initial.collapsed === false ? null : '未确认同一原生按钮支持收起与重新展开';

  await cell('正常');
  await cell('减少动态效果', {
    change: async () => {
      try { await media([{ name: 'prefers-reduced-motion', value: 'reduce' }]); }
      catch (error) { throw new Skip(reason(error)); }
    },
    expected: state => state.reducedMotion,
    restore: async () => {
      try { await media([]); } catch (error) {
        if ((await page()).reducedMotion !== initial.reducedMotion) throw error;
      }
    },
  });
  for (const mode of ['lyric', 'cover']) {
    await cell('宿主模式 ' + mode, {
      skip: initial.hostMode === mode && active ? null : modeSkip,
      change: initial.hostMode === mode ? undefined : () => setMode(mode),
      expected: state => state.hostMode === mode,
      restore: restoreMode,
    });
  }
  await cell('窗口全屏', {
    skip: bounds?.windowState === 'fullscreen' || usableWindow ? null : '调试目标未提供可恢复的窗口几何',
    change: bounds?.windowState === 'fullscreen' ? undefined : windowChange({ windowState: 'fullscreen' }),
    restore: restoreWindow,
  });
  const closed = await cell('收起播放页', { skip: collapseSkip, collapsed: true, change: () => page('collapse', true),
    expected: state => state.collapsed === true, restore: () => page('collapse', false, true) });
  await cell('重新展开播放页', { skip: collapseSkip || (!closed.observed?.collapsed ? '未观察到收起状态' : null),
    expected: state => state.collapsed === false && state.expanded });
  for (const view of views) {
    await cell('皮肤视图 ' + view, {
      skip: initial.view === view && active ? null : viewSkip || (view === 'queue' && !initial.queueReady ?
        '未找到原生队列按钮' : null),
      change: initial.view === view ? undefined : () => setView(view), expected: state => state.view === view,
      restore: restoreView,
    });
  }
  if (usableWindow || bounds?.windowState === 'fullscreen') {
    await cell('窗口全屏 × 闲置 7 秒', {
      idle: true, skip: active ? null : '播放页初态未展开或皮肤未启用',
      change: bounds.windowState === 'fullscreen' ? undefined : windowChange({ windowState: 'fullscreen' }),
      restore: async () => {
        await restoreWindow();
        if (!initial.externalBarHidden) await page('wake');
      },
    });
  } else await cell('窗口全屏 × 闲置 7 秒', { skip: '调试目标未提供可恢复的窗口几何' });
  await cell('闲置 7 秒', { idle: true, skip: active ? null : '播放页初态未展开或皮肤未启用' });
  for (const mode of ['lyric', 'cover']) {
    await cell('宿主模式 ' + mode + ' × 闲置 7 秒', {
      skip: !active ? '播放页初态未展开或皮肤未启用' : initial.hostMode === mode ? null : modeSkip,
      change: initial.hostMode === mode ? undefined : () => setMode(mode),
      expected: state => state.hostMode === mode, idle: true,
      restore: restoreMode,
    });
  }
  // 缩放后的可见性受宿主窗口影响。把缩放放在闲置检查之后。
  const resizeWidth = usableWindow ? bounds.width + (bounds.width >= 900 ? -80 : 80) : null;
  await cell('窗口缩放', {
    skip: resizeWidth ? null : '调试目标未提供可恢复的窗口几何',
    change: resizeWidth ? windowChange({ width: resizeWidth }) : undefined,
    expected: state => !isDeepStrictEqual(initial.viewport, state.viewport), restore: restoreWindow,
  });
  try {
    report.final = { page: await page(), window: await readWindow() };
    report.differences = compare(initial, report.final.page);
    if (!isDeepStrictEqual(bounds, report.final.window)) report.differences.push('window');
  } catch (error) { report.finalError = reason(error); }
  report.sessionHistory = history();
  report.status = smokeStatus(report, interrupted() || dirty);
  return report;
}

async function main() {
  if (process.argv.length !== 2) throw new Error('用法: node tests/live-smoke.mjs');
  const { port, skip, ...versions } = await officialSession();
  if (skip) return { status: 'skipped', reason: skip };
  const session = await openPage(port);
  if (session.skip) return { status: 'skipped', reason: session.skip, versions };
  let interrupted = false;
  const stop = () => { interrupted = true; };
  process.on('SIGINT', stop);
  process.on('SIGTERM', stop);
  try { return await inspect(session, versions, () => interrupted); }
  finally {
    session.close();
    process.off('SIGINT', stop);
    process.off('SIGTERM', stop);
  }
}
if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  const report = await main().catch(error => ({ status: 'failed', reason: reason(error) }));
  console.log(JSON.stringify(report, null, 2));
  process.exitCode = report.status === 'failed' ? 1 : 0;
}
