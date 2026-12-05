/**
 * [INPUT]: 托盘提供已验证的网易云路径、本机或外部字体、动态回环端口和已运行的候选 PID。
 * [OUTPUT]: 启动并只连接该客户端拥有的回环 CEF 页面，报告模块错误。
 * [POS]: 托盘为每个网易云会话启动一个接入进程。
 */
import { spawn, execFile } from 'node:child_process';
import { createServer } from 'node:net';
import { createServer as createFontServer } from 'node:http';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { createReadStream, existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { applyTypography, attach, installModules, RetryableAttachError } from '../src/apply-fonts.mjs';
import { backdropCall, hostSource, lyricMotionCall, playbackCall, reportPageFailure } from '../src/page-modules.mjs';
import { playbackStyle } from '../src/playback-style.mjs';
import { installResizeGuard } from '../src/resize-guard.mjs';
import { installUpdateNotice } from '../src/update-notice.mjs';
import { installClientTheme } from './client-theme.mjs';

const VERSION = '1.1.1';
const address = '127.0.0.1';
const log = message => console.log(new Date().toISOString() + ' ' + message);
const run = promisify(execFile);

export async function buildPageBundle(version = VERSION) {
  const [iconsCss, radiusCss, clientCss] = await Promise.all(['icons.css', 'radius.css', 'client.css'].map(name =>
    readFile(new URL('./kit/' + name, import.meta.url), 'utf8')));
  const icons = { iconsCss, clientCss: radiusCss + '\n' + clientCss };
  return pageSource(icons, '__HL_BUNDLED_FONTS_PLACEHOLDER__', version);
}

export function pageSource(icons = { miniIcon:'', transport:'', speakers:'' }, bundledFonts = [], version = VERSION) {
  const modules = [
    ['resize-guard', '(' + installResizeGuard + ')()', '__hlResizeGuard'],
    ['client-theme', '(' + installClientTheme + ')(' + [bundledFonts, icons.clientCss || ''].map(value => JSON.stringify(value)).join(',') + ')', 'hl-windows-font-style'],
    ['typography', '(' + applyTypography + ')(true)', '__neteaseTypography'],
    ['playback', playbackCall(JSON.stringify(playbackStyle(icons, true))), 'hl-playback-style'],
    ['update-notice', '(' + installUpdateNotice + ')()', '__hlUpdate'],
    ['lyric-motion', lyricMotionCall(), 'hl-motion-style'],
    ['backdrop', backdropCall(), 'hl-backdrop-style'],
  ].map(([name, call, marker]) => '[' + JSON.stringify(name) + ',()=>' + call + ',' + JSON.stringify(marker) + ']');
  return '(()=>{const host={...' + hostSource + ',windows:true};(' + installModules + ')([' +
    modules.join(',') + '],' + JSON.stringify(version) + ',' + reportPageFailure + ');window.__hlUpdate?.(' +
    JSON.stringify({ version, state: 'idle', canCheck: false }) + ');})()';
}

function resolveFontFile(name) {
  const localDir = join(dirname(fileURLToPath(import.meta.url)), 'fonts');
  const localPath = join(localDir, name + '.ttf');
  if (existsSync(localPath)) return localPath;
  const userBase = process.env.LOCALAPPDATA;
  if (userBase) {
    const userPath = join(userBase, 'MeloLyrics-Windows', 'fonts', name + '.ttf');
    if (existsSync(userPath)) return userPath;
  }
  return null;
}

async function serveBundledFonts() {
  const token = randomBytes(24).toString('hex');
  const candidates = [
    ['SF Pro', '1 1000', 'SF-Pro'],
    ['PingFang SC', '400', 'PingFangSC-Regular'],
    ['PingFang SC', '500 600', 'PingFangSC-Medium'],
    ['PingFang SC', '700', 'PingFangSC-Bold'],
  ];
  const available = [];
  const routes = new Map();
  for (const [family, weight, name] of candidates) {
    const file = resolveFontFile(name);
    if (!file) continue;
    available.push([family, weight, name]);
    routes.set('/' + token + '/' + name + '.ttf', file);
  }
  if (!available.length) return { faces: [], close() {} };
  const server = createFontServer((request, response) => {
    const font = request.method === 'GET' && routes.get(request.url);
    if (!font) { response.writeHead(404).end(); return; }
    const stream = createReadStream(font);
    stream.on('error', error => {
      log('外部字体读取失败：' + error.code);
      if (response.headersSent) response.destroy(); else response.writeHead(404).end();
    });
    stream.on('open', () => {
      response.writeHead(200, {
        'Content-Type': 'font/ttf',
        'Access-Control-Allow-Origin': '*',
        'Cross-Origin-Resource-Policy': 'cross-origin',
        'Cache-Control': 'private, max-age=3600',
      });
      stream.pipe(response);
    });
    response.on('close', () => stream.destroy());
  }).listen(0, address);
  await once(server, 'listening');
  const base = 'http://' + address + ':' + server.address().port + '/' + token + '/';
  return {
    faces: available.map(([family, weight, name]) => [family, weight, base + name + '.ttf']),
    close() { server.close(); server.closeAllConnections(); },
  };
}

async function requireAvailablePort(port) {
  const server = createServer().listen({ port, host: address, exclusive: true });
  try { await once(server, 'listening'); }
  catch (error) {
    if (error.code === 'EADDRINUSE') throw new Error('本机端口 ' + port + ' 已占用。请关闭占用端口的程序后再试。');
    throw error;
  }
  await new Promise(resolve => server.close(resolve));
}

async function listenerPid(port, expected) {
  const tool = join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'netstat.exe');
  const { stdout } = await run(tool, ['-ano', '-p', 'tcp'], {
    windowsHide: true,
    timeout: 4000,
    maxBuffer: 8 * 1024 * 1024,
  });
  // Netstat 的状态文字可能本地化。监听项没有对端端口，PID 位于行尾。
  const listeners = stdout.split(/\r?\n/).map(line => line.trim().split(/\s+/))
    .filter(parts => parts.length >= 4 && parts[0] === 'TCP' && parts[1]?.endsWith(':' + port) &&
      /^(?:0\.0\.0\.0|\[::\]):0$/.test(parts[2] || ''));
  if (!listeners.length) return null;
  const pid = Number(listeners[0][listeners[0].length - 1]);
  if (listeners.length !== 1 || listeners[0][1] !== address + ':' + port || !expected.includes(pid)) {
    throw new Error('本机端口 ' + port + ' 的监听地址或进程与网易云不符。');
  }
  return pid;
}

function pageUrl(target, authority) {
  try {
    if (target.type !== 'page') return null;
    const page = new URL(target.url);
    if (page.protocol !== 'orpheus:' || page.hostname !== 'orpheus' || page.pathname !== '/pub/app.html') return null;
    const socket = new URL(target.webSocketDebuggerUrl);
    if (socket.protocol === 'ws:' && socket.host === authority && !socket.username && !socket.password &&
        /^\/devtools\/page\/[a-z0-9-]+$/i.test(socket.pathname)) return socket;
  } catch {}
  return null;
}

async function main(exe, portText, existing = '') {
  const port = Number(portText);
  if (!exe || !Number.isInteger(port) || port < 1024 || port > 65535 ||
      (existing && !/^\d+(,\d+)*$/.test(existing))) throw new Error('请通过 MeloLyrics Windows 启动。');
  const [iconsCss, radiusCss, clientCss] = await Promise.all(['icons.css', 'radius.css', 'client.css'].map(name =>
    readFile(new URL('./kit/' + name, import.meta.url), 'utf8')));
  const icons = { iconsCss, clientCss: radiusCss + '\n' + clientCss };
  const authority = address + ':' + port;
  const endpoint = 'http://' + authority;
  let player, pid;
  if (existing) {
    pid = await listenerPid(port, existing.split(',').map(Number));
    if (!pid) return;
  } else {
    await requireAvailablePort(port);
    player = spawn(exe, ['--remote-debugging-address=' + address, '--remote-debugging-port=' + port],
      { cwd: dirname(exe), stdio: 'ignore', windowsHide: false });
    await once(player, 'spawn');
    pid = player.pid;
  }
  const alive = () => {
    if (player) return player.exitCode === null && player.signalCode === null;
    try { return process.kill(pid, 0); } catch { return false; }
  };
  log('等待网易云进程 ' + pid + '，端口 ' + port + '。');
  const fontSource = await serveBundledFonts();
  const until = Date.now() + 25000;
  const sockets = new Map(), failed = new Set();
  let attached = false, restoring = false, verified = false, loggedBrowser = false;
  const sleepControl = new AbortController();
  process.stdin.setEncoding('utf8');
  let command = '';
  function receive(chunk) {
    command = (command + chunk).slice(-64);
    if (command.trim() === 'restore') {
      restoring = true;
      sleepControl.abort();
    }
  }
  process.stdin.on('data', receive);
  try {
    while (alive() && !restoring) {
      if (!attached && Date.now() > until) throw new Error('未能接入网易云播放页。请从托盘退出网易云后再试。');
      try {
        if (!verified) verified = Boolean(await listenerPid(port, [pid]));
        if (verified) {
          const targets = await fetch(endpoint + '/json/list', { signal: AbortSignal.timeout(1400), redirect: 'error' })
            .then(response => response.ok ? response.json() : null).catch(() => null);
          if (!Array.isArray(targets)) {
            verified = false;
          } else {
            if (!loggedBrowser) {
              loggedBrowser = true;
              fetch(endpoint + '/json/version', { signal: AbortSignal.timeout(1000), redirect: 'error' })
                .then(r => r.ok ? r.json() : null)
                .then(info => { if (info?.Browser) log('宿主内核：' + info.Browser); })
                .catch(() => {});
            }
            const present = new Set(targets.map(target => target?.id));
            for (const [id, socket] of sockets) if (!present.has(id)) { socket.close(); sockets.delete(id); }
            for (const id of failed) if (!present.has(id)) failed.delete(id);
            for (const target of targets) {
              if (!target?.id || failed.has(target.id) || sockets.get(target.id)?.readyState === WebSocket.OPEN) continue;
              const url = pageUrl(target, authority);
              if (!url) continue;
              if (!await listenerPid(port, [pid])) { verified = false; break; }
              try {
                sockets.set(target.id, await attach(url, pageSource(icons, fontSource.faces), log));
                if (!attached) log('Windows 播放页已接入。');
                attached = true;
              } catch (error) {
                if (!(error instanceof RetryableAttachError)) {
                  log('播放页初始化失败：' + error.message);
                  failed.add(target.id);
                }
              }
            }
          }
        }
      } catch (error) {
        verified = false;
        if (!attached && error.message?.includes('与网易云不符')) throw error;
      }
      try { await delay(attached ? 1000 : 300, undefined, { signal: sleepControl.signal }); }
      catch (error) { if (error.name !== 'AbortError') throw error; }
    }
    if (!attached) throw new Error('网易云在接入前退出。请确认托盘中没有其他网易云实例。');
  } finally {
    process.stdin.off('data', receive);
    process.stdin.pause();
    if (restoring) await Promise.allSettled([...sockets.values()].filter(s => s.readyState === WebSocket.OPEN).map(s => s.restorePage()));
    for (const socket of sockets.values()) socket.close();
    fontSource.close();
    player?.unref();
  }
}

if (process.argv[1] && pathToFileURL(process.argv[1]).href === import.meta.url) {
  try { await main(...process.argv.slice(2)); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
