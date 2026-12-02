/**
 * [INPUT]: 依赖 node:child_process 的 spawn 启动 ../MacOS/glass-controls。apply-fonts.mjs 交来已注入页面的 DevTools 连接。
 * [OUTPUT]: 导出 startGlass(pid)，返回 { connect(socket), stop() }。悬浮窗不存在或启动失败时返回空操作。
 * [POS]: apply-fonts.mjs 与 glass-controls 之间的中继。页面经绑定 hlGlassState 上报状态，悬浮窗经标准输出回报点击。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// 与 apply-fonts.mjs 的请求序号错开。此处的命令不等待回复。
let serial = 1e6;
function command(socket, method, params) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ id: ++serial, method, params }));
}
function call(socket, expression) {
  command(socket, 'Runtime.evaluate', { expression });
}

export function startGlass(pid) {
  const binary = fileURLToPath(new URL('../MacOS/glass-controls', import.meta.url));
  if (!existsSync(binary)) return { connect() {}, stop() {} };
  const sockets = new Set();
  let ready = false;
  let latest = null;
  const helper = spawn(binary, [String(pid)], { stdio: ['pipe', 'pipe', 'ignore'] });
  const toggle = (socket, on) => call(socket, `window.__hlGlass?.(${on})`);
  let pending = '';
  helper.stdout.setEncoding('utf8');
  helper.stdout.on('data', chunk => {
    pending += chunk;
    for (let end; (end = pending.indexOf('\n')) >= 0;) {
      const line = pending.slice(0, end);
      pending = pending.slice(end + 1);
      let message;
      try { message = JSON.parse(line); } catch { continue; }
      if (message.ready) {
        ready = true;
        for (const socket of sockets) toggle(socket, true);
      } else if (message.tap && latest) {
        call(latest, `window.__hlGlassTap?.(${JSON.stringify(line)})`);
      }
    }
  });
  // 悬浮窗退出后，页面恢复网页版标签与视图键。
  helper.on('exit', () => {
    ready = false;
    for (const socket of sockets) toggle(socket, false);
  });
  helper.on('error', () => {});
  helper.stdin.on('error', () => {});

  function connect(socket) {
    sockets.add(socket);
    socket.addEventListener('close', () => {
      sockets.delete(socket);
      if (latest === socket) latest = null;
    });
    socket.addEventListener('message', event => {
      const { method, params } = JSON.parse(event.data);
      if (method !== 'Runtime.bindingCalled' || params?.name !== 'hlGlassState') return;
      if (params.payload === '{"hello":true}') {
        if (ready) toggle(socket, true);
        return;
      }
      latest = socket;
      if (ready && helper.stdin.writable) helper.stdin.write(params.payload + '\n');
    });
    // 绑定跨页面重载保留。重载后的页面以 hello 握手。
    command(socket, 'Runtime.addBinding', { name: 'hlGlassState' });
    if (ready) toggle(socket, true);
  }
  // 子进程的管道使 Node 保持运行。字体进程收尾时主动关闭。
  function stop() {
    helper.stdin.end();
    helper.kill();
  }
  return { connect, stop };
}
