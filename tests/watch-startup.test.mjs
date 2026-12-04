/**
 * [INPUT]: 读取 apply-fonts 的主函数。用虚拟时钟及假进程、端口和页面替换系统调用。
 * [OUTPUT]: 验证监听模式的首次接管、退避和退出。验证后续目标的错误隔离与限频日志。保留独立启动的时限和已有会话保护。
 * [POS]: 监听器启动协议的 Node 回归入口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';

const source = readFileSync(new URL('../src/apply-fonts.mjs', import.meta.url), 'utf8');
const main = source.slice(source.indexOf('async function main()'), source.indexOf('if (process.argv[1]'));
const attachCode = source.slice(source.indexOf('async function attach('), source.indexOf('async function main()'));
const retryableStart = source.indexOf('class RetryableAttachError');
const retryableCode = retryableStart < 0 ? '' : source.slice(retryableStart, source.indexOf('async function attach('));

async function startup({ ready = Infinity, close = Infinity, parentGone = Infinity,
  owns = true, standalone = false, existing = false, wrongPort = false, attachError = false, reopened = false, allowCheck = false, firstConnectionFailsUntil = 0, evaluationFails = false, listing, failedPath, transientPath } = {}) {
  let time = 0;
  const attempts = [], output = [], selected = [], cleanup = [], waits = [], signals = [], logs = [], targetPaths = [];
  let requestCheck, registrations = 0;
  const pid = 123, port = 3456;
  const target = { type: 'page', id: 'one', url: 'orpheus:fixture',
    webSocketDebuggerUrl: 'ws://127.0.0.1:3456/devtools/page/one' };
  const process = {
    argv: ['node', 'file', ...standalone ? [] : ['--watch-pid', String(pid), ...existing ? ['--existing'] : [], ...allowCheck ? ['--update-check'] : []]],
    get ppid() { return time >= parentGone ? 1 : 77; },
    kill: (...args) => signals.push(args),
    stdout: { write: line => output.push(line.trim()) },
  };
  const bridge = name => ({ connect() {}, stop: () => cleanup.push(name) });
  const timers = new Set();
  class Socket extends EventTarget {
    static OPEN = 1;
    readyState = 0;
    constructor(url) {
      super();
      attempts.push(time);
      targetPaths.push(url.pathname);
      queueMicrotask(() => {
        if (time < firstConnectionFailsUntil || (url.pathname === transientPath && time < 3000)) this.dispatchEvent(new Event('error'));
        else { this.readyState = Socket.OPEN; this.dispatchEvent(new Event('open')); }
      });
    }
    send(message) {
      const { id, method } = JSON.parse(message);
      if (method === 'Page.addScriptToEvaluateOnNewDocument') registrations++;
      if (method === 'Runtime.evaluate') requestCheck?.();
      const result = evaluationFails && method === 'Runtime.evaluate' ? { exceptionDetails: { text: '语法错误' } } : {};
      const event = Object.assign(new Event('message'), { data: JSON.stringify({ id, result }) });
      queueMicrotask(() => this.dispatchEvent(event));
    }
    close() { this.readyState = 3; cleanup.push('socket'); }
  }
  const context = {
    WebSocket: class { static OPEN = 1; }, URL, AbortSignal, Date: { now: () => time },
    setTimeout: (callback, ms) => {
      const token = setTimeout(callback, ms);
      timers.add(token);
      return token;
    },
    clearTimeout, delay: async wait => { waits.push(wait); time += wait; },
    process, address: '127.0.0.1', app: '/fixture', testedHosts: new Set(['3.1.12']), report: message => logs.push(message),
    selectPlayer: async (pid, preserve) => {
      selected.push([pid, preserve]);
      return existing ? null : reopened ? { pid: 456, port, launched: 3.125 } : { pid: 123, port };
    },
    run: async () => ({ stdout: '3.1.12' }), playerArguments: async () => '',
    localPort: () => wrongPort ? port + 1 : port, pageSource: async () => '',
    startGlass: () => bridge('glass'), startUpdateBridge: options => { requestCheck = options.requestCheck; return bridge('updates'); },
    alive: () => time < close && time < 90000, ownsListener: async () => owns,
    fetch: async () => ({ ok: true, json: async () => time >= ready ? (listing?.(target) ?? [target]) : [] }),
    attach: async url => {
      attempts.push(time);
      targetPaths.push(url.pathname);
      if (url.pathname === failedPath) throw new Error('后续脚本失败\n细节');
      requestCheck?.();
      if (attachError) throw new Error('脚本失败');
      return { readyState: 1, close: () => cleanup.push('socket') };
    },
  };
  let error;
  if (firstConnectionFailsUntil || evaluationFails || transientPath) {
    delete context.attach;
    context.WebSocket = Socket;
  }
  try {
    const attachSource = firstConnectionFailsUntil || evaluationFails || transientPath ? retryableCode + attachCode : retryableCode;
    await runInNewContext(attachSource + main + ';main()', context);
  } catch (failure) { error = failure.message; }
  finally { for (const timer of timers) clearTimeout(timer); }
  return { output, attempts, targetPaths, logs, cleanup, waits, error, selected, signals, registrations, canCheck: Boolean(requestCheck) };
}

for (const ready of [0, 20000, 22000]) {
  test(`N01–N03 第 ${ready / 1000} 秒就绪，只成功接管一次`, async () => {
    const result = await startup({ ready, close: 30000 });
    assert.equal(result.error, undefined);
    assert.equal(result.attempts.length, 1);
    assert.ok(result.attempts[0] >= ready);
    assert.deepEqual(result.output, ['WATCHED_PID 123', 'ATTACHED_PID 123']);
    assert.deepEqual(result.cleanup, ['socket', 'glass', 'updates']);
  });
}

test('W10 未就绪时退避，宿主关闭或父进程退出后释放资源', async () => {
  for (const end of [{ close: 45000 }, { parentGone: 45000 }]) {
    const result = await startup(end);
    assert.equal(result.error, undefined);
    assert.deepEqual(result.selected, [[123, false]]);
    assert.deepEqual(result.output, ['WATCHED_PID 123']);
    assert.deepEqual(result.cleanup, ['glass', 'updates']);
    assert.ok(result.waits.includes(8000));
    assert.ok(result.waits.every(wait => wait >= 1000 && wait <= 8000));
  }
});

test('独立启动与无法确认端口或注入失败仍按原期限报错', async () => {
  for (const options of [{ standalone: true }, { owns: false }, { ready: 0, attachError: true }]) {
    const result = await startup(options);
    assert.match(result.error, /未能连接/);
    assert.ok(result.waits.every(wait => wait === 1000));
    if (options.attachError) assert.deepEqual(result.attempts, [0]);
    assert.ok(!result.output.some(line => line.startsWith('ATTACHED_PID')));
  }
  assert.match((await startup({ wrongPort: true })).error, /未接收本机端口/);
});

test('已有无端口会话不进入接管循环', async () => {
  const result = await startup({ existing: true });
  assert.deepEqual(result.selected, [[123, true]]);
  assert.deepEqual(result.output, []);
  assert.deepEqual(result.waits, []);
});

test('接管重开的进程时随成功消息附带启动时间', async () => {
  const result = await startup({ ready: 0, close: 1000, reopened: true });
  assert.deepEqual(result.output, ['WATCHED_PID 456', 'ATTACHED_PID 456 3.125']);
});

test('H2 仅在监听器明确提供更新能力时将请求交给父进程', async () => {
  for (const options of [{}, { standalone: true }]) {
    const result = await startup({ ready: 0, close: 1000, ...options });
    assert.equal(result.canCheck, false);
    assert.deepEqual(result.signals, []);
  }
  const enabled = await startup({ ready: 0, close: 1000, allowCheck: true });
  assert.equal(enabled.error, undefined);
  assert.equal(enabled.canCheck, true);
  assert.deepEqual(enabled.signals, [[77, 'SIGUSR1']]);
});

test('首个连接跨过原时限后恢复，同一页面只注入一次', async () => {
  const result = await startup({ ready: 21000, firstConnectionFailsUntil: 23000, close: 45000, allowCheck: true });
  assert.equal(result.error, undefined);
  assert.deepEqual(result.output, ['WATCHED_PID 123', 'ATTACHED_PID 123']);
  assert.deepEqual(result.signals, [[77, 'SIGUSR1']]);
  assert.equal(result.registrations, 1);
  assert.ok(result.attempts.length > 1);
  assert.ok(result.waits.includes(2000));
});

test('连接故障持续时限时退出，期间继续退避', async () => {
  const result = await startup({ ready: 21000, firstConnectionFailsUntil: Infinity });
  assert.match(result.error, /无法连接 DevTools/);
  assert.deepEqual(result.output, ['WATCHED_PID 123']);
  assert.ok(result.waits.includes(8000));
  assert.ok(result.waits.reduce((total, wait) => total + wait, 0) <= 68000);
});

test('登记脚本后的永久错误不向同一页面重复登记', async () => {
  const result = await startup({ ready: 0, evaluationFails: true });
  assert.match(result.error, /页面脚本无法解析/);
  assert.equal(result.registrations, 1);
  assert.deepEqual(result.attempts, [0]);
  assert.deepEqual(result.output, ['WATCHED_PID 123']);
});

test('O-03 首个页面接管成功后，后续页面失败仅报告一次', async () => {
  const result = await startup({ ready: 0, close: 30000, failedPath: '/devtools/page/two',
    listing: one => [one, { ...one, id: 'two', webSocketDebuggerUrl: one.webSocketDebuggerUrl.replace(/one$/, 'two') }],
  });
  assert.deepEqual(result.output, ['WATCHED_PID 123', 'ATTACHED_PID 123']);
  assert.deepEqual(result.targetPaths, ['/devtools/page/one', '/devtools/page/two']);
  assert.equal(result.error, undefined);
  assert.equal(result.logs.length, 1);
  assert.match(result.logs[0], /two.*后续脚本失败/);
  assert.doesNotMatch(result.logs[0], /\n/);
});

test('M6 不完整记录与错误地址后仍接管合法页面', async () => {
  const result = await startup({ ready: 0, close: 1000, listing: one => [
    null, { ...one, id: 'no-url', url: undefined },
    { ...one, id: 'broken-ws', webSocketDebuggerUrl: 'bad address' },
    { ...one, id: 'elsewhere', webSocketDebuggerUrl: one.webSocketDebuggerUrl.replace('127.0.0.1', 'localhost') },
    { ...one, id: 'web', url: 'https://example.invalid/' },
    { ...one, id: 'invalid-path', webSocketDebuggerUrl: one.webSocketDebuggerUrl.replace('/page/', '/browser/') },
    one,
  ] });
  assert.deepEqual(result.targetPaths, ['/devtools/page/one']);
  assert.deepEqual(result.output, ['WATCHED_PID 123', 'ATTACHED_PID 123']);
  assert.deepEqual(result.cleanup, ['socket', 'glass', 'updates']);
});

test('O-03 后续页面在登记前的暂错仍可重试，日志只记录一次', async () => {
  const result = await startup({ ready: 0, close: 5000, transientPath: '/devtools/page/two',
    listing: one => [one, { ...one, id: 'two', webSocketDebuggerUrl: one.webSocketDebuggerUrl.replace(/one$/, 'two') }],
  });
  assert.equal(result.registrations, 2);
  assert.equal(result.targetPaths.filter(path => path.endsWith('/two')).length, 4);
  assert.deepEqual(result.output, ['WATCHED_PID 123', 'ATTACHED_PID 123']);
  assert.equal(result.logs.length, 1);
  assert.match(result.logs[0], /two.*无法连接 DevTools/);
});
