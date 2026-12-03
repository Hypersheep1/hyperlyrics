/**
 * [INPUT]: update-bridge.mjs、仓库的 Info.plist 和临时状态文件。假连接记录发往页面的 CDP 指令。
 * [OUTPUT]: 验证版本读取、旧副本状态的处理、连接与问候时推送、文件替换后推送给所有页面，以及检查请求的转交。
 * [POS]: 单元测试，不启动浏览器，不联网。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtempSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { bundleVersion, startUpdateBridge } from '../src/update-bridge.mjs';

class FakeSocket extends EventTarget {
  readyState = WebSocket.OPEN;
  sent = [];
  send(text) { this.sent.push(JSON.parse(text)); }
}
const pushed = socket => socket.sent.filter(m => m.method === 'Runtime.evaluate')
  .map(m => JSON.parse(/^window\.__hlUpdate\?\.\((.*)\)$/s.exec(m.params.expression)[1]));
const request = (socket, payload) => socket.dispatchEvent(Object.assign(new Event('message'),
  { data: JSON.stringify({ method: 'Runtime.bindingCalled', params: { name: 'hlUpdateRequest', payload } }) }));
function replace(file, status) {
  writeFileSync(file + '.tmp', JSON.stringify(status));
  renameSync(file + '.tmp', file);
}

test('从 Info.plist 读取版本', () => {
  assert.match(bundleVersion(new URL('../src/Info.plist', import.meta.url)), /^\d+\.\d+\.\d+$/);
});

test('连接与问候时推送状态，文件替换后推送给所有页面，检查请求转交监听器', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'hl-update-')), file = join(dir, 'status.json');
  replace(file, { version: '1.0.3', state: 'current', latest: '1.0.3' });
  let checks = 0;
  const bridge = startUpdateBridge({ file, version: '1.0.3', requestCheck: () => checks++, interval: 40 });
  const first = new FakeSocket(), second = new FakeSocket();
  try {
    bridge.connect(first);
    bridge.connect(second);
    assert.deepEqual(first.sent[0].params, { name: 'hlUpdateRequest' });
    assert.deepEqual(pushed(first).at(-1), { version: '1.0.3', state: 'current', latest: '1.0.3', canCheck: true });
    request(first, 'hello');
    assert.equal(pushed(first).length, 2);
    request(first, 'check');
    assert.equal(checks, 1);
    first.dispatchEvent(new Event('close'));
    replace(file, { version: '1.0.3', state: 'ready', latest: '1.0.4' });
    for (let i = 0; i < 50 && pushed(second).at(-1).state !== 'ready'; i++) await delay(20);
    assert.equal(pushed(second).at(-1).latest, '1.0.4');
    assert.equal(pushed(first).length, 2, '关闭的页面仍收到推送');
  } finally {
    bridge.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});

test('另一份副本写的状态按未检查处理。没有检查去向时页面只显示版本', () => {
  const dir = mkdtempSync(join(tmpdir(), 'hl-update-')), file = join(dir, 'status.json');
  replace(file, { version: '1.0.2', state: 'ready', latest: '1.0.4' });
  const bridge = startUpdateBridge({ file, version: '1.0.3' }), socket = new FakeSocket();
  try {
    bridge.connect(socket);
    assert.deepEqual(pushed(socket).at(-1), { version: '1.0.3', state: 'idle', canCheck: false });
    request(socket, 'check');
  } finally {
    bridge.stop();
    rmSync(dir, { recursive: true, force: true });
  }
});
