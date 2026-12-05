/**
 * [INPUT]: 手动启动入口或监听器提供启动请求。官方客户端提供本机 CEF 端口。page-modules.mjs 提供页面模块的注入调用与失败上报。playback-style.mjs 提供播放页样式。render-symbols 从系统生成控件图标。
 *           核对两种已知目录拼写与包标识。跳过缺少 bundleURL 的进程记录。官方客户端的目录和主程序先还原成磁盘上的大小写，再与 ps、LaunchServices 的路径比较。
 * [OUTPUT]: 按模块注入字体和播放页。失败模块写入带时间的日志。首次接管成功后，后续目标的接管错误按目标限报。分别报告发现及首次接管成功的 PID。成功接管重开会话时附带启动时间。officialPaths 还原路径，findOfficialPaths 核对候选包身份。
 *           经 glass-bridge.mjs 把播放页的「更多」请求交给 AppKit 菜单。经 update-bridge.mjs 推送版本状态，转交检查请求。
 *           可见时分批检查 CSSOM 内的字体声明。以 CSSOM 读取现有及新增节点的内联字体。保留以 dolphin 或 dolphin-s 开头的图标字体栈。逐模块记录页内 JS 来源。样式节点记录实际写入的 CSS 来源。
 *           先装入播放控件和歌词，再启用依赖播放时钟的背景。模块异常统一经 reportPageFailure 上报。
 * [POS]: 跟随官方主进程的生命周期。监听模式下，端口已验证但网页未就绪时继续退避等待。注入前的连接超时可限时重试。watch-player.swift 串行调度自动接管，只有监听器明确提供更新能力时才转发手动检查。
 *           Windows 入口复用页面装配、字体规则巡检与 CDP 注册，字体栈从页面变量读取。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { fileURLToPath, pathToFileURL } from 'node:url';
import { backdropCall, hostSource, lyricMotionCall, playbackCall, reportPageFailure } from './page-modules.mjs';
import { playbackStyle } from './playback-style.mjs';
import { installResizeGuard } from './resize-guard.mjs';
import { startGlass } from './glass-bridge.mjs';
import { bundleVersion, startUpdateBridge } from './update-bridge.mjs';
import { installUpdateNotice } from './update-notice.mjs';
import { execFile, execFileSync } from 'node:child_process';
import { realpathSync } from 'node:fs';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

// ============ 官方客户端路径 ============
// 宗卷不区分大小写。App Store 新装的目录是 NeteaseMusic.app，较早的安装是 NetEaseMusic.app。
// ps 与 LaunchServices 报告磁盘上的拼写，所以先还原成磁盘拼写再逐字比较。
export function officialPaths(app = '/Applications/NetEaseMusic.app') {
  const real = path => { try { return realpathSync.native(path); } catch { return path; } };
  const root = real(app);
  return { app: root, executable: real(root + '/Contents/MacOS/NeteaseMusic') };
}

const run = promisify(execFile);
const address = '127.0.0.1';
let app, executable;
const bundleId = 'com.netease.163music';
export function findOfficialPaths(applications = '/Applications') {
  const paths = new Map();
  for (const name of ['NetEaseMusic.app', 'NeteaseMusic.app']) {
    const candidate = officialPaths(applications + '/' + name);
    if (paths.has(candidate.app)) continue;
    try {
      const id = execFileSync('/usr/bin/plutil', ['-extract', 'CFBundleIdentifier', 'raw', '-o', '-',
        candidate.app + '/Contents/Info.plist'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
      if (id.trim() === bundleId) paths.set(candidate.app, candidate);
    } catch { /* 候选不是可读取的应用包。 */ }
  }
  if (paths.size === 1) return paths.values().next().value;
}
const testedHosts = new Set(['3.1.12']);
const report = message => console.error(new Date().toISOString(),message);

async function officialPID(quitPID = 0, includeLaunch = false) {
  const script = `
    ObjC.import('AppKit');
    const running = $.NSRunningApplication.runningApplicationsWithBundleIdentifier('${bundleId}');
    let pid = 0, launched;
    for (let i = 0; i < running.count; i++) {
      const entry = running.objectAtIndex(i);
      const url = entry.bundleURL;
      if (!url || url.isNil()) continue;
      if (ObjC.unwrap(url.URLByResolvingSymlinksInPath.path) !== ${JSON.stringify(app)}) continue;
      pid = Number(entry.processIdentifier);
      if (${includeLaunch}) launched = Number(entry.launchDate.timeIntervalSince1970);
      if (pid === ${quitPID} && !entry.terminate) pid = -pid;
      break;
    }
    ${includeLaunch} ? pid + ' ' + launched : pid;
  `;
  const { stdout } = await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script]);
  if (!includeLaunch) return Number(stdout.trim());
  const [pid, launched] = stdout.trim().split(' ').map(Number);
  return { pid, launched };
}

async function playerArguments(pid) {
  try {
    const { stdout } = await run('/bin/ps', ['-ww', '-p', String(pid), '-o', 'command=']);
    const command = stdout.trim();
    if (command === executable || command.startsWith(executable + ' ')) return command;
  } catch (error) {
    if (error.code !== 1) throw error;
  }
  return null;
}

function localPort(command) {
  const port = Number(/(?:^|\s)--remote-debugging-port=(\d+)(?:\s|$)/.exec(command)?.[1]);
  return port > 0 && port < 65536 && /(?:^|\s)--remote-debugging-address=127\.0\.0\.1(?:\s|$)/.test(command) ? port : 0;
}

function alive(pid) {
  try { process.kill(pid, 0); return true; } catch { return false; }
}

async function quitPlayer(pid) {
  if (await officialPID(pid) !== pid) return false;
  for (let attempt = 0; attempt < 40 && alive(pid); attempt++) await delay(200);
  if (alive(pid)) throw new Error('网易云仍在运行，已保留当前窗口。');
  return await officialPID() === 0;
}

async function launchPlayer() {
  const server = createServer();
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, address, resolve);
  });
  const { port } = server.address();
  await new Promise(resolve => server.close(resolve));
  await run('/usr/bin/open', [
    '-a', app, '--args', '--remote-debugging-address=' + address,
    '--remote-debugging-port=' + port,
    // AppKit 在创建原生窗口前读取进程参数，单位为点。
    '-NSConvolutionOverride1', '26',
  ]);
  const deadline = Date.now() + 15000;
  while (Date.now() < deadline) {
    const { pid, launched } = await officialPID(0, true);
    if (pid > 0) return { pid, port, launched };
    await delay(160);
  }
  throw new Error('未找到启动后的网易云主进程。');
}

async function selectPlayer(watchPID, existing) {
  const paths = findOfficialPaths();
  if (!paths) throw new Error('请在应用程序目录保留一份官方网易云音乐。');
  ({ app, executable } = paths);
  const current = watchPID || await officialPID();
  if (current) {
    const args = await playerArguments(current);
    if (args === null) {
      // 监听器已核对应用标识和目录。命令行仍对不上时写入日志，不静默退出。
      if (watchPID && alive(current)) report('网易云主进程的启动路径不是 ' + executable + '，已跳过接管。');
      return null;
    }
    const port = localPort(args);
    if (port) return { pid: current, port };
    if (existing || /(?:^|\s)--remote-debugging-(?:address|port|pipe)\b/.test(args)) return null;
    if (!await quitPlayer(current)) return null;
  }
  return launchPlayer();
}

async function ownsListener(pid, port) {
  try {
    const { stdout } = await run('/usr/sbin/lsof', ['-nP', '-a', '-p', String(pid),
      '-iTCP:' + port, '-sTCP:LISTEN', '-Fn']);
    return stdout.split('\n').includes('n' + address + ':' + port);
  } catch (error) {
    if (error.code !== 1) throw error;
    return false;
  }
}

function applyTypography(windows = false) {
  if (location.protocol !== 'orpheus:' || window.__neteaseTypography) return;
  if (!document.body) {
    document.addEventListener('DOMContentLoaded', () => applyTypography(windows), { once: true });
    return;
  }

  const families = windows ? 'var(--hl-ui-font)' : 'system-ui, "PingFang SC", sans-serif';
  const textFonts = windows ? /PingFang|SFPro|Helvetica|Arial|Segoe UI|Microsoft YaHei|微软雅黑|MiSans|system-ui|desktop-ui-tag-font/i
    : /PingFang SC|SFPro-Regular|Helvetica|Arial|MiSans|desktop-ui-tag-font/i;
  const ignored = /monospace|^(["']?)dolphin(?:-s)?\1\s*(?:,|$)/i;
  const fixedTagSizes = new Map([['small', '9px'], ['medium', '11px'], ['large', '11px']]);
  let changes = 0;

  function replaceFont(style, selector = '') {
    const current = style.fontFamily;
    if (!current || current === families || ignored.test(current)) return;
    // 歌词组件从 CSS 自定义属性读取字体。改写使用该属性的声明。
    const lyricFont = current.startsWith('var(') &&
      selector.startsWith('.LyricDisplayInnerContainer_') && selector.endsWith(' .lyric');
    if (!lyricFont && !textFonts.test(current)) return;
    style.setProperty('font-family', families, style.getPropertyPriority('font-family'));
    changes++;
  }

  function* updateRules(rules) {
    for (const rule of rules) {
      if (rule.type === CSSRule.STYLE_RULE) {
        replaceFont(rule.style, rule.selectorText);
        const fontSize = rule.style.fontSize;
        if (!windows && (fontSize === '18px' || fontSize === '22px')) {
          const size = /\.cmd-tag-sizeAdjustSupport\.cmd-tag-size-(small|medium|large)\b/.exec(rule.selectorText);
          if (size) rule.style.fontSize = fixedTagSizes.get(size[1]);
        }
      }
      yield;
      const nested = rule.cssRules;
      if (nested) yield* updateRules(nested);
      else if (rule.styleSheet) yield* updateSheet(rule.styleSheet);
    }
  }

  function* updateSheet(sheet) {
    yield;
    try {
      const rules = sheet.cssRules;
      if (rules) yield* updateRules(rules);
    } catch (error) {
      if (error.name !== 'SecurityError') throw error;
    }
  }

  function* scanSheets() {
    for (const sheet of document.styleSheets) {
      if (!['hl-motion-style','hl-playback-style','hl-backdrop-style','hl-windows-font-style','hl-windows-font-values'].includes(sheet.ownerNode?.id)) yield* updateSheet(sheet);
    }
  }

  // CSSOM 原地写入不会触发 DOM 变更。可见时轮转检查，每批最多访问 512 条规则或样式表。
  let cursor, timer;
  function scanBatch(limit = 512) {
    cursor ??= scanSheets();
    for (let i = 0; i < limit; i++) {
      if (cursor.next().done) {
        cursor = undefined;
        break;
      }
    }
  }
  function syncScan(limit) {
    if (windows) return;
    if (document.hidden) {
      clearInterval(timer);
      timer = undefined;
    } else if (timer === undefined) {
      scanBatch(limit);
      timer = setInterval(scanBatch, 250);
    }
  }

  const inlineFont = '[style*="font" i]';
  function scanInline(node) {
    if (!(node instanceof Element)) return;
    if (windows && typeof node.className === 'string' && node.className.startsWith('hl-')) return;
    if (node.style.fontFamily) replaceFont(node.style);
    for (const child of node.querySelectorAll(inlineFont)) replaceFont(child.style);
  }

  if (windows) {
    scanBatch(Infinity);
    const headObserver = new MutationObserver(() => {
      if (!document.hidden) scanBatch(64);
    });
    if (document.head) headObserver.observe(document.head, { childList: true });
  } else {
    syncScan(Infinity);
    document.addEventListener('visibilitychange', () => syncScan());
  }
  scanInline(document.body);
  document.body.style.fontFamily = families;
  const observer = new MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'attributes') {
        if (record.target.style?.fontFamily) replaceFont(record.target.style);
      } else {
        for (const node of record.addedNodes) scanInline(node);
      }
    }
  });
  observer.observe(document.documentElement, {
    subtree: true, childList: true, attributes: true, attributeFilter: ['style'],
  });
  window.__neteaseTypography = { families, changes };
  return window.__neteaseTypography;
}

function installModules(modules, version, report) {
  if (location.protocol !== 'orpheus:') return;
  // 空数组表示已注入且没有失败。巡检据此区分「未注入」与「无失败」。
  window.__hlFailures ||= [];
  const versions = version ? (window.__hlJsVersions ||= Object.create(null)) : window.__hlJsVersions;
  for (const [name,install,marker] of modules) {
    function start() {
      try {
        if (!versions) { install(); return; }
        const style = marker.startsWith('hl-');
        const installed = () => style ? document.getElementById(marker) : window[marker];
        const before = installed();
        const priorCss = style ? before?.textContent : undefined;
        let current;
        try { install(); }
        finally {
          current = installed();
          if (style && current && (current !== before || current.textContent !== priorCss)) {
            if (version) current.dataset.hlCssVersion = version;
            else delete current.dataset.hlCssVersion;
          }
        }
        if (!current) return;
        // 旧守卫只能证明模块已经存在。重入不能补写旧 JS 的来源。
        if (!(name in versions)) versions[name] = before ? null : version;
        else if (!before && versions[name] !== version) versions[name] = null;
      } catch (error) {
        report(name, error);
      }
    }
    if (name === 'resize-guard' || document.body) start();
    else document.addEventListener('DOMContentLoaded',start,{once:true});
  }
}
export function documentSource(css, version = null) {
  const modules = [
    ['resize-guard','('+installResizeGuard+')()','__hlResizeGuard'],
    ['typography','('+applyTypography+')()','__neteaseTypography'],
    ['playback',playbackCall(JSON.stringify(css)),'hl-playback-style'],
    ['update-notice','('+installUpdateNotice+')()','__hlUpdate'],
    ['lyric-motion',lyricMotionCall(),'hl-motion-style'],
    ['backdrop',backdropCall(),'hl-backdrop-style'],
  ].map(([name,call,marker]) => '['+JSON.stringify(name)+',()=>'+call+','+JSON.stringify(marker)+']');
  return '(()=>{const host='+hostSource+';('+installModules+')(['+modules.join(',')+'],'+JSON.stringify(version)+','+reportPageFailure+');})()';
}
async function pageSource() {
  const renderer = fileURLToPath(new URL('../MacOS/render-symbols', import.meta.url));
  let icons = {miniIcon:'',transport:'',speakers:''};
  try { icons = JSON.parse((await run(renderer, [])).stdout); }
  catch (error) { report('render-symbols: '+error.message); }
  return documentSource(playbackStyle(icons), bundleVersion() || null);
}

class RetryableAttachError extends Error {}

async function attach(url, source, log = report, binding) {
  const socket = new WebSocket(url);
  const pending = new Map();
  let serial = 0;
  let canRetry = true;
  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new RetryableAttachError('连接 DevTools 超时')), 3000);
      socket.addEventListener('open', () => { clearTimeout(timeout); resolve(); }, { once: true });
      socket.addEventListener('error', () => { clearTimeout(timeout); reject(new RetryableAttachError('无法连接 DevTools')); }, { once: true });
    });
    socket.addEventListener('message', event => {
      const { id, result, error, method, params } = JSON.parse(event.data);
      if (method === 'Runtime.bindingCalled' && params.name === 'hlModuleFailed') {
        log(String(params.payload).replace(/[\r\n]/g,' ').slice(0,540));
      }
      if (method === 'Runtime.bindingCalled' && params.name === binding?.name) {
        const expression = binding.onMessage(params.payload);
        if (expression) send('Runtime.evaluate', {expression, contextId:params.executionContextId})
          .catch(error => log('页面设置回执失败：' + error.message));
      }
      const finish = pending.get(id);
      if (finish) finish(result, error);
    });
    function send(method, params) {
      const id = ++serial;
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          pending.delete(id);
          const Failure = canRetry ? RetryableAttachError : Error;
          reject(new Failure(method + ' 超时'));
        }, 3000);
        pending.set(id, (result, error) => {
          clearTimeout(timeout);
          pending.delete(id);
          if (error) reject(new Error(error.message));
          else resolve(result);
        });
        socket.send(JSON.stringify({ id, method, params }));
      });
    }
    // CEF 只在 Page 域启用后执行新文档脚本。缺少此步时，页面重载会丢失定制界面。
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Runtime.addBinding',{name:'hlModuleFailed'});
    if (binding) await send('Runtime.addBinding', {name:binding.name});
    // 登记发送后，超时无法证明脚本未安装。停止重试该目标，避免重复注入。
    canRetry = false;
    const registration = await send('Page.addScriptToEvaluateOnNewDocument', { source });
    socket.restorePage = async () => {
      await send('Page.removeScriptToEvaluateOnNewDocument', {identifier:registration.identifier});
      await send('Page.reload', {});
    };
    const evaluation = await send('Runtime.evaluate', { expression: source, returnByValue: true });
    if (evaluation.exceptionDetails) throw new Error('页面脚本无法解析：'+(evaluation.exceptionDetails.exception?.description || evaluation.exceptionDetails.text));
    return socket;
  } catch (error) {
    socket.close();
    throw error;
  }
}

async function main() {
  if (typeof WebSocket !== 'function') throw new Error('启动器需要 Node.js 22 或更新版本。');
  const options = process.argv.slice(2);
  const updateCheck = options.at(-1) === '--update-check';
  if (updateCheck) options.pop();
  if ((options.length || updateCheck) && (options[0] !== '--watch-pid' || !/^[1-9]\d{0,9}$/.test(options[1] || '') ||
      options.length > 3 || (options.length === 3 && options[2] !== '--existing'))) throw new Error('监听参数无效。');
  const watchPID = Number(options[1]) || 0;
  const parent = process.ppid;
  const player = await selectPlayer(watchPID, options[2] === '--existing');
  if (!player) return;
  const { pid, port, launched } = player;
  if (watchPID) process.stdout.write('WATCHED_PID ' + pid + '\n');
  const version = await run('/usr/bin/plutil',['-extract','CFBundleShortVersionString','raw','-o','-',app+'/Contents/Info.plist'])
    .then(r=>r.stdout.trim(),()=>'未知');
  if (!testedHosts.has(version)) report('网易云音乐 '+version+' 尚未实测，继续加载定制界面。');
  if (localPort(await playerArguments(pid) || '') !== port) throw new Error('官方主进程未接收本机端口参数。');
  const endpoint = 'http://' + address + ':' + port;
  const allowedHost = new URL(endpoint).host;
  const source = await pageSource();
  const glass = startGlass(pid);
  // 只有监听器启动的进程才转交检查请求。手动启动时父进程是启动脚本，信号会结束它。
  const updates = startUpdateBridge({
    requestCheck: updateCheck && parent > 1 ? () => {
      if (process.ppid === parent) process.kill(parent, 'SIGUSR1');
    } : null,
  });
  const sessions = new Map();
  const startupDeadline = Date.now() + 20000;
  let verified = false;
  const attachRetryDeadline = startupDeadline + 40000;
  const failedTargets = new Map();
  const reportedTargets = new Set();
  let attached = false, transientAttachError;
  let retryDelay = 1000;
  try {
    while (alive(pid) && (!watchPID || (parent > 1 && process.ppid === parent))) {
      let owned = false;
      try {
        if (!verified) verified = await ownsListener(pid, port);
        if (!verified) throw new Error('官方主进程尚未监听本机端口。');
        owned = true;
        const response = await fetch(endpoint + '/json/list', { signal: AbortSignal.timeout(1200), redirect: 'error' });
        if (!response.ok) throw new Error('DevTools 尚未就绪');
        const targets = await response.json();
        if (!Array.isArray(targets)) throw new Error('DevTools 页面列表格式无效');
        const active = new Set();
        for (const target of targets) {
          const id = target?.id;
          if (typeof id !== 'string' || !id) continue;
          active.add(id);
          if (target.type !== 'page' || typeof target.url !== 'string' || !target.url.startsWith('orpheus:') ||
              typeof target.webSocketDebuggerUrl !== 'string') continue;
          let url;
          try { url = new URL(target.webSocketDebuggerUrl); } catch { continue; }
          if (url.protocol !== 'ws:' || url.host !== allowedHost || !url.pathname.startsWith('/devtools/page/')) continue;
          if (sessions.get(id)?.readyState === WebSocket.OPEN || failedTargets.has(id)) continue;
          try {
            const socket = await attach(url, source);
            sessions.set(id, socket);
            glass.connect(socket);
            updates.connect(socket);
            if (!attached && watchPID) {
              const birth = Number.isFinite(launched) ? ' ' + launched : '';
              process.stdout.write('ATTACHED_PID ' + pid + birth + '\n');
            }
            attached = true;
          } catch (error) {
            if (error instanceof RetryableAttachError) transientAttachError = error.message;
            else failedTargets.set(id, error.message);
            if (attached && !reportedTargets.has(id)) {
              reportedTargets.add(id);
              const targetId = id.replace(/[\r\n]/g, ' ').slice(0, 80);
              const detail = String(error.message).replace(/[\r\n]/g, ' ').slice(0, 500);
              report('网易云网页接管失败（' + targetId + '）：' + detail);
            }
          }
        }
        for (const id of reportedTargets) {
          if (!active.has(id)) reportedTargets.delete(id);
        }
        for (const id of failedTargets.keys()) {
          if (!active.has(id)) failedTargets.delete(id);
        }
        for (const [id, socket] of sessions) {
          if (active.has(id)) continue;
          socket.close();
          sessions.delete(id);
        }
      } catch {
        verified = false;
      }

      if (!attached && Date.now() > startupDeadline) {
        const permanentError = failedTargets.values().next().value;
        if (!watchPID || !owned || permanentError || (transientAttachError && Date.now() >= attachRetryDeadline)) {
          throw new Error('网易云音乐已打开，但未能连接它的网页界面。' + (permanentError || transientAttachError || ''));
        }
        if (retryDelay === 1000) report('网易云网页尚未就绪，继续等待。');
        retryDelay = Math.min(retryDelay * 2, 8000);
        verified = false;
      }
      await delay(attached ? 1000 : retryDelay);
    }
  } finally {
    for (const socket of sessions.values()) socket.close();
    glass.stop();
    updates.stop();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { await main(); }
  catch (error) { report(error.message); process.exitCode = 1; }
}

export { applyTypography, attach, installModules, RetryableAttachError };
