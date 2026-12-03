/**
 * [INPUT]: apply-fonts.mjs 提供网易云 PID 和已注入的页面连接。
 * [OUTPUT]: startGlass(pid) 返回 connect 和 stop。打开系统菜单时交换请求和选择。command 向页面发送不等待回复的 CDP 指令。
 * [POS]: 按请求序号将结果返回发起页面。助手不可用时使用网页菜单。update-bridge.mjs 共用同一指令序号。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

// 序号从 1e6 起，不与 apply-fonts.mjs 等待回复的指令冲突。
let serial = 1e6;
export function command(socket, method, params) {
  if (socket.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ id: ++serial, method, params }));
}
function call(socket, expression) {
  command(socket, 'Runtime.evaluate', { expression });
}

export function startGlass(pid) {
  const binary = fileURLToPath(new URL('../MacOS/glass-controls', import.meta.url));
  if (!existsSync(binary)) return { connect() {}, stop() {} };
  const helper = spawn(binary, [String(pid)], { stdio: ['pipe', 'pipe', 'ignore'] });
  const sockets = new Set(), requests = new Map();
  let ready = false, pending = '';
  // 正播放的旧页面退回内置网页标签，等下次打开再载入新版组件。
  const toggle = (socket,on) => call(socket, `window.__hlMenuReady ? window.__hlMenuReady(${on}) : window.__hlGlass?.(false)`);
  const reply = (socket,result) => call(socket, `window.__hlMenuReply?.(${JSON.stringify(result)})`);
  helper.stdout.setEncoding('utf8');
  helper.stdout.on('data',chunk=>{
    pending+=chunk;
    for(let end;(end=pending.indexOf('\n'))>=0;) {
      const line=pending.slice(0,end);
      pending=pending.slice(end+1);
      let message;
      try { message=JSON.parse(line); } catch { continue; }
      if(message.ready) {
        ready=true;
        for(const socket of sockets) toggle(socket,true);
      } else if(requests.has(message.id)) {
        reply(requests.get(message.id),message);
        requests.delete(message.id);
      }
    }
  });
  function unavailable() {
    ready=false;
    for(const socket of requests.values()) reply(socket,{fallback:true});
    requests.clear();
    for(const socket of sockets) toggle(socket,false);
  }
  helper.on('exit',unavailable);
  helper.on('error',unavailable);
  helper.stdin.on('error',unavailable);
  function connect(socket) {
    sockets.add(socket);
    socket.addEventListener('close',()=>{
      sockets.delete(socket);
      for(const [id,owner] of requests) if(owner===socket) requests.delete(id);
    });
    socket.addEventListener('message',event=>{
      const { method,params }=JSON.parse(event.data);
      if(method!=='Runtime.bindingCalled' || params?.name!=='hlMenuRequest') return;
      if(params.payload==='hello') {toggle(socket,ready);return;}
      if(!ready || !helper.stdin.writable) {reply(socket,{fallback:true});return;}
      let menu;
      try {menu=JSON.parse(params.payload);} catch {return;}
      const id=++serial;
      requests.set(id,socket);
      helper.stdin.write(JSON.stringify({...menu,id})+'\n');
    });
    command(socket,'Runtime.addBinding',{name:'hlMenuRequest'});
    toggle(socket,ready);
  }
  return {connect,stop(){helper.stdin.end();helper.kill();}};
}
