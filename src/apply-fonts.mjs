/**
 * [INPUT]: 手动启动入口或监听器提供启动请求。官方客户端提供本机 CEF 端口。包内提供播放页脚本与样式。render-symbols 从系统生成控件图标。
 * [OUTPUT]: 启动网易云时设置原生窗框圆角。向页面加载字体、窗口尺寸策略、缩放护栏与播放页，向监听器报告已接管的 PID。
 *           经 glass-bridge.mjs 把播放页的「更多」请求交给 AppKit 菜单。
 * [POS]: 跟随官方主进程的生命周期。watch-player.swift 串行调度自动接管。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { fileURLToPath } from 'node:url';
import { createWordEmphasis } from './word-emphasis.mjs';
import { installLyricMotion } from './lyric-motion.mjs';
import { installBackdrop } from './backdrop.mjs';
import { createBeatTap } from './beat-tap.mjs';
import { installPlayback } from './playback.mjs';
import { installLyricWindow } from './lyric-window.mjs';
import { playbackStyle } from './playback-style.mjs';
import { installResizeGuard } from './resize-guard.mjs';
import { startGlass } from './glass-bridge.mjs';
import { execFile } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';

const run = promisify(execFile);
const address = '127.0.0.1';
const app = '/Applications/NetEaseMusic.app';
const bundleId = 'com.netease.163music';

async function officialPID(quitPID = 0) {
  const script = `
    ObjC.import('AppKit');
    const running = $.NSRunningApplication.runningApplicationsWithBundleIdentifier('${bundleId}');
    let pid = 0;
    for (let i = 0; i < running.count; i++) {
      const entry = running.objectAtIndex(i);
      if (ObjC.unwrap(entry.bundleURL.path) !== '${app}') continue;
      pid = Number(entry.processIdentifier);
      if (pid === ${quitPID} && !entry.terminate) pid = -pid;
      break;
    }
    pid;
  `;
  const { stdout } = await run('/usr/bin/osascript', ['-l', 'JavaScript', '-e', script]);
  return Number(stdout.trim());
}

async function playerArguments(pid) {
  const executable = app + '/Contents/MacOS/NeteaseMusic';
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
    const pid = await officialPID();
    if (pid > 0) return { pid, port };
    await delay(160);
  }
  throw new Error('未找到启动后的网易云主进程。');
}

async function selectPlayer(watchPID, existing) {
  const current = watchPID || await officialPID();
  if (current) {
    const args = await playerArguments(current);
    if (args === null) return null;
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

function applyTypography() {
  if (location.protocol !== 'orpheus:' || window.__neteaseTypography) return;
  if (!document.body) {
    document.addEventListener('DOMContentLoaded', applyTypography, { once: true });
    return;
  }

  const families = 'system-ui, "PingFang SC", sans-serif';
  const textFonts = /PingFang SC|SFPro-Regular|Helvetica|Arial|MiSans|desktop-ui-tag-font/i;
  const ignored = /monospace|^dolphin(?:-s)?$/i;
  const fixedTagSizes = new Map([['small', '9px'], ['medium', '11px'], ['large', '11px']]);
  const seenSheets = new WeakMap();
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

  function updateRules(rules) {
    for (const rule of rules) {
      if (rule.type === CSSRule.STYLE_RULE) {
        replaceFont(rule.style, rule.selectorText);
        const size = /\.cmd-tag-sizeAdjustSupport\.cmd-tag-size-(small|medium|large)\b/.exec(rule.selectorText);
        if (size && ['18px', '22px'].includes(rule.style.fontSize)) {
          rule.style.fontSize = fixedTagSizes.get(size[1]);
        }
      }
      if (rule.cssRules) updateRules(rule.cssRules);
      else if (rule.styleSheet) updateSheet(rule.styleSheet);
    }
  }

  function updateSheet(sheet) {
    try {
      const rules = sheet.cssRules;
      if (!rules || seenSheets.get(sheet) === rules.length) return;
      updateRules(rules);
      seenSheets.set(sheet, rules.length);
    } catch (error) {
      if (error.name !== 'SecurityError') throw error;
    }
  }

  function scanSheets() {
    for (const sheet of document.styleSheets) {
      if (!['hl-motion-style','hl-playback-style','hl-backdrop-style'].includes(sheet.ownerNode?.id)) updateSheet(sheet);
    }
  }

  const inlineFont = '[style*="font-family"], [style*="font:"]';
  function scanInline(node) {
    if (!(node instanceof Element)) return;
    if (node.matches(inlineFont)) replaceFont(node.style);
    for (const child of node.querySelectorAll(inlineFont)) replaceFont(child.style);
  }

  scanSheets();
  scanInline(document.body);
  document.body.style.fontFamily = families;
  const observer = new MutationObserver(records => {
    for (const record of records) {
      if (record.type === 'attributes') {
        replaceFont(record.target.style);
      } else {
        for (const node of record.addedNodes) scanInline(node);
      }
    }
  });
  observer.observe(document.documentElement, {
    subtree: true, childList: true, attributes: true, attributeFilter: ['style'],
  });
  // CSS-in-JS 通过 insertRule 添加样式时不会触发 DOM 变更。
  setInterval(scanSheets, 1000);
  window.__neteaseTypography = { families, changes };
  return window.__neteaseTypography;
}

async function pageSource() {
  const renderer = fileURLToPath(new URL('../MacOS/render-symbols', import.meta.url));
  const {stdout} = await run(renderer, []);
  const css = playbackStyle(JSON.parse(stdout));
  return [
    '(' + applyTypography.toString() + ')()',
    '(' + installResizeGuard.toString() + ')()',
    '(' + installLyricWindow.toString() + ')()',
    '(' + installPlayback.toString() + ')(' + JSON.stringify(css) + ')',
    '(' + installBackdrop.toString() + ')(' + createBeatTap.toString() + ')',
    '(' + installLyricMotion.toString() + ')(' + createWordEmphasis.toString() + ')',
  ].join(';');
}

async function attach(url, source) {
  const socket = new WebSocket(url);
  const pending = new Map();
  let serial = 0;
  try {
    await new Promise((resolve, reject) => {
      const timeout = setTimeout(() => reject(new Error('连接 DevTools 超时')), 3000);
      socket.addEventListener('open', () => { clearTimeout(timeout); resolve(); }, { once: true });
      socket.addEventListener('error', () => { clearTimeout(timeout); reject(new Error('无法连接 DevTools')); }, { once: true });
    });
    socket.addEventListener('message', event => {
      const { id, result, error } = JSON.parse(event.data);
      const finish = pending.get(id);
      if (finish) finish(result, error);
    });
    function send(method, params) {
      const id = ++serial;
      return new Promise((resolve, reject) => {
        const timeout = setTimeout(() => {
          pending.delete(id);
          reject(new Error(method + ' 超时'));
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
    await send('Page.addScriptToEvaluateOnNewDocument', { source });
    const evaluation = await send('Runtime.evaluate', { expression: source, returnByValue: true });
    if (evaluation.exceptionDetails) throw new Error('网页未能应用字体');
    return socket;
  } catch (error) {
    socket.close();
    throw error;
  }
}

async function main() {
  if (typeof WebSocket !== 'function') throw new Error('启动器需要 Node.js 22 或更新版本。');
  const options = process.argv.slice(2);
  if (options.length && (options[0] !== '--watch-pid' || !/^[1-9]\d{0,9}$/.test(options[1] || '') ||
      options.length > 3 || (options.length === 3 && options[2] !== '--existing'))) throw new Error('监听参数无效。');
  const watchPID = Number(options[1]) || 0;
  const parent = process.ppid;
  const player = await selectPlayer(watchPID, options[2] === '--existing');
  if (!player) return;
  const { pid, port } = player;
  if (watchPID) process.stdout.write('WATCHED_PID ' + pid + '\n');
  if (localPort(await playerArguments(pid) || '') !== port) throw new Error('官方主进程未接收本机端口参数。');
  const endpoint = 'http://' + address + ':' + port;
  const allowedHost = new URL(endpoint).host;
  const source = await pageSource();
  const glass = startGlass(pid);
  const sessions = new Map();
  const startupDeadline = Date.now() + 20000;
  let verified = false;
  let attached = false;
  try {
    while (alive(pid) && (!watchPID || (parent > 1 && process.ppid === parent))) {
      try {
        if (!verified) verified = await ownsListener(pid, port);
        if (!verified) throw new Error('官方主进程尚未监听本机端口。');
        const response = await fetch(endpoint + '/json/list', { signal: AbortSignal.timeout(1200), redirect: 'error' });
        if (!response.ok) throw new Error('DevTools 尚未就绪');
        const targets = await response.json();
        for (const target of targets) {
          if (target.type !== 'page' || !target.url.startsWith('orpheus:') || !target.webSocketDebuggerUrl) continue;
          const url = new URL(target.webSocketDebuggerUrl);
          if (url.protocol !== 'ws:' || url.host !== allowedHost || !url.pathname.startsWith('/devtools/page/')) continue;
          if (sessions.get(target.id)?.readyState === WebSocket.OPEN) continue;
          try {
            const socket = await attach(url, source);
            sessions.set(target.id, socket);
            glass.connect(socket);
            attached = true;
          } catch {
            // 页面切换时旧目标会关闭。下一轮连接新目标。
          }
        }
        const active = new Set(targets.map(target => target.id));
        for (const [id, socket] of sessions) {
          if (active.has(id)) continue;
          socket.close();
          sessions.delete(id);
        }
      } catch {
        verified = false;
      }

      if (!attached && Date.now() > startupDeadline) {
        throw new Error('网易云音乐已打开，但未能连接它的网页界面。');
      }
      await delay(1000);
    }
  } finally {
    for (const socket of sessions.values()) socket.close();
    glass.stop();
  }
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
