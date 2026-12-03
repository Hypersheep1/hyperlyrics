/**
 * [INPUT]: apply-fonts.mjs 提供页面连接和检查请求的去向。watch-player 写入 update/status.json。包内 Info.plist 提供版本。
 * [OUTPUT]: startUpdateBridge 返回 connect 和 stop。页面问候或状态文件变化时，经 window.__hlUpdate 推送版本状态。
 *           页面经 hlUpdateRequest 请求检查时调用 requestCheck。bundleVersion 与 readStatus 读取本机文件。
 * [POS]: 与 glass-bridge.mjs 平行的页面桥。只读本机状态，不联网。没有 requestCheck 时，页面只显示版本。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { readFileSync, unwatchFile, watchFile } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { command } from './glass-bridge.mjs';

export const statusPath = join(homedir(), 'Library/Application Support/io.github.hypersheep1.hyperlyrics/update/status.json');

export function bundleVersion(plist = fileURLToPath(new URL('../Info.plist', import.meta.url))) {
  try { return /<key>CFBundleShortVersionString<\/key>\s*<string>([^<]+)<\/string>/.exec(readFileSync(plist, 'utf8'))?.[1] ?? ''; }
  catch { return ''; }
}

// 状态文件属于正在运行的监听器。版本不一致说明它来自另一份副本，按未检查处理。
export function readStatus(file, version) {
  try {
    const status = JSON.parse(readFileSync(file, 'utf8'));
    if (status?.version === version && typeof status.state === 'string') return status;
  } catch {}
  return { version, state: 'idle' };
}

export function startUpdateBridge({ file = statusPath, version = bundleVersion(), requestCheck = null, interval = 1000 } = {}) {
  const sockets = new Set();
  let status = readStatus(file, version);
  const push = socket => command(socket, 'Runtime.evaluate',
    { expression: `window.__hlUpdate?.(${JSON.stringify({ ...status, canCheck: Boolean(requestCheck) })})` });
  const changed = () => {
    status = readStatus(file, version);
    for (const socket of sockets) push(socket);
  };
  // 监听器整文件替换状态。按路径轮询，文件尚不存在时也能等到它出现。
  watchFile(file, { interval, persistent: false }, changed);
  function connect(socket) {
    sockets.add(socket);
    socket.addEventListener('close', () => sockets.delete(socket));
    socket.addEventListener('message', event => {
      const { method, params } = JSON.parse(event.data);
      if (method !== 'Runtime.bindingCalled' || params?.name !== 'hlUpdateRequest') return;
      if (params.payload === 'check') requestCheck?.();
      else if (params.payload === 'hello') push(socket);
    });
    command(socket, 'Runtime.addBinding', { name: 'hlUpdateRequest' });
    push(socket);
  }
  return { connect, stop() { unwatchFile(file, changed); sockets.clear(); } };
}
