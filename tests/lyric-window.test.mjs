/**
 * [INPUT]: 使用正式 installLyricWindow 和模拟的网易云主窗、Mac 消息通道。
 * [OUTPUT]: node --test 检查详情切换、窗口恢复与页面延迟就绪。
 * [POS]: 运行启动器实际注入的函数。模拟异步原生命令，仅记录请求。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { installLyricWindow } from '../src/lyric-window.mjs';

const limit = (x, y) => ['winhelper.setWindowSizeLimit', { x, y }, { x: 0, y: 0 }];
const position = (x, y, width, height) => ['winhelper.setWindowPosition', { x, y, width, height, topmost: false }];

function player({ bridge = true, bodyReady = true, barReady = true, availHeight = 1044 } = {}) {
  const window = new EventTarget();
  const document = new EventTarget();
  const observers = new Map();
  const calls = [];
  const ids = new Set();
  let detail = false;
  window.top = window;
  const body = { classList: { contains: name => name === 'vinyl-mode' && detail } };
  document.body = bodyReady ? body : null;
  document.querySelector = selector => barReady && selector === '#page_pc_mini_bar' ? {} : null;
  const page = {
    window, document, location: { protocol: 'orpheus:' }, screen: { width: 2048, height: 1152, availHeight },
    screenX: 80, screenY: 40, outerWidth: 1250, outerHeight: 820,
    performance: { now: () => 100 },
    MutationObserver: class {
      constructor(callback) { this.callback = callback; }
      observe(target, options) { assert.equal(target, body); observers.set(this, options); }
      disconnect() { observers.delete(this); }
    }
  };
  function mutate(type) {
    for (const [observer, options] of [...observers]) if (options[type]) observer.callback();
  }
  function attachBridge() {
    window.ncmChannelOSX = {
      postMessage({ method, command, params, seq }) {
        assert.equal(method, 'call');
        assert.ok(seq && !ids.has(seq));
        ids.add(seq);
        calls.push(structuredClone([command, ...params]));
      }
    };
  }
  if (bridge) attachBridge();
  runInNewContext('(' + installLyricWindow.toString() + ')()', page);
  return {
    page, calls, attachBridge,
    view(...states) {
      // 同一任务内只派发一次 class 变更通知。
      for (const next of states) detail = next;
      mutate('attributes');
    },
    mountBody() { document.body = body; document.dispatchEvent(new Event('DOMContentLoaded')); },
    mountBar() { barReady = true; mutate('childList'); },
    event: name => window.dispatchEvent(new Event(name))
  };
}

test('大窗退出时按主屏坐标恢复尺寸，再还原网易云常规下限', () => {
  const p = player();
  p.page.window.__hlPrimaryScreenTop = 1440;
  p.page.screenY = -100;
  assert.deepEqual(p.calls, []);
  p.view(true);
  p.view(true);
  assert.deepEqual(p.calls, [limit(1, 1)]);
  Object.assign(p.page, { screenX: 106, screenY: 72, outerWidth: 430, outerHeight: 650 });
  p.view(false);
  p.event('pagehide');
  assert.deepEqual(p.calls.slice(1), [position(80, 720, 1250, 820), limit(1056, 752)]);
});

test('原窗恰为常规下限时，定位命令同时恢复尺寸和下限', () => {
  const p = player();
  Object.assign(p.page, { outerWidth: 1056, outerHeight: 752 });
  p.view(true);
  p.page.outerWidth = 390;
  p.view(false);
  assert.deepEqual(p.calls, [limit(1, 1), position(80, 360, 1056, 752)]);
});

test('快速反向点击复用原窗，页面隐藏和恢复各只处理一次', () => {
  const p = player({ availHeight: 800 });
  const restore = [position(80, 292, 1250, 820), limit(1056, 720)];
  p.view(true, false);
  assert.deepEqual(p.calls, []);
  p.view(true, false, true);
  p.page.outerWidth = 390;
  p.view(false);
  // 原生还原尚未完成。下一次进入仍应保留 1250 点的原窗。
  p.view(true);
  p.event('pagehide');
  p.event('pagehide');
  assert.deepEqual(p.calls, [limit(1, 1), ...restore, limit(1, 1), ...restore]);
  p.page.outerWidth = 1250;
  p.event('pageshow');
  p.event('pageshow');
  p.view(false);
  assert.deepEqual(p.calls.slice(6), [limit(1, 1), limit(1056, 720)]);
});

test('缺少桥接时照常进出，主文档与播放栏稍后就绪也能接管', () => {
  const p = player({ bridge: false, bodyReady: false, barReady: false });
  p.view(true);
  p.mountBody();
  p.event('pagehide');
  p.event('pageshow');
  p.view(false);
  p.view(true);
  assert.deepEqual(p.calls, []);
  p.attachBridge();
  p.mountBar();
  p.event('load');
  assert.deepEqual(p.calls, [limit(1, 1)]);
});

test('系统全屏时推迟进入和还原，普通拖窗期间不查询窗口几何', () => {
  const p = player();
  let reads = 0;
  for (const key of ['screenX', 'screenY', 'outerWidth', 'outerHeight']) {
    let value = p.page[key];
    Object.defineProperty(p.page, key, {
      get() { reads++; return value; },
      set(next) { value = next; }
    });
  }
  Object.assign(p.page, { outerWidth: 2048, outerHeight: 1152 });
  p.view(true);
  assert.deepEqual(p.calls, []);
  Object.assign(p.page, { outerWidth: 1250, outerHeight: 820 });
  p.event('resize');
  assert.deepEqual(p.calls, [limit(1, 1)]);
  assert.ok(reads > 0);
  reads = 0;
  for (let width = 1200; width >= 400; width -= 10) {
    p.page.outerWidth = width;
    p.event('resize');
  }
  assert.equal(reads, 0);

  Object.assign(p.page, { outerWidth: 2048, outerHeight: 1152 });
  p.event('resize');
  p.view(false);
  p.event('resize');
  assert.deepEqual(p.calls, [limit(1, 1)]);
  Object.assign(p.page, { outerWidth: 400, outerHeight: 650 });
  p.event('resize');
  assert.deepEqual(p.calls, [limit(1, 1), position(80, 292, 1250, 820), limit(1056, 752)]);
});
