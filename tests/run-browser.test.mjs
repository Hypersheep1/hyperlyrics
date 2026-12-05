/**
 * [INPUT]: run-browser 命令、合成浏览器与持有标准错误的子进程。WebSocket 桩提供 CDP 结果。
 * [OUTPUT]: 分别验证完整 JSON、退出码、子进程仍持管道时的退出，以及临时配置清理。
 * [POS]: 浏览器矩阵入口的进程生命周期回归。只启动本测试的夹具。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const runner = fileURLToPath(new URL('./run-browser.mjs', import.meta.url));
const socket = `
globalThis.WebSocket = class extends EventTarget {
  static OPEN = 1;
  readyState = 1;
  constructor() {
    super();
    queueMicrotask(() => this.dispatchEvent(new Event('open')));
  }
  send(data) {
    const { id, method } = JSON.parse(data);
    const results = {
      'Browser.getVersion': { product: 'Chrome/158' },
      'Target.createBrowserContext': { browserContextId: 'context' },
      'Target.createTarget': { targetId: 'target' },
      'Target.attachToTarget': { sessionId: 'session' },
      'Runtime.evaluate': { result: { value: {
        status: process.env.FIXTURE_RESULT, loaded: true, width: 360, height: 760,
        reduced: false, failures: [],
      } } },
    };
    const event = Object.assign(new Event('message'), {
      data: JSON.stringify({ id, result: results[method] ?? {} }),
    });
    queueMicrotask(() => this.dispatchEvent(event));
  }
  close() { this.dispatchEvent(new Event('close')); }
};
`;
const browser = `
import { spawn } from 'node:child_process';
const holder = spawn(process.execPath, ['--input-type=module', '-e', ${JSON.stringify(`
  import { existsSync, writeFileSync } from 'node:fs';
  const { FIXTURE_RELEASE, FIXTURE_RELEASED } = process.env;
  const check = setInterval(() => {
    if (!existsSync(FIXTURE_RELEASE)) return;
    writeFileSync(FIXTURE_RELEASED, '');
    clearInterval(check);
  }, 25);
  setTimeout(() => clearInterval(check), 20000).unref();
`)}], { stdio: ['ignore', 'ignore', 'inherit'] });
holder.unref();
if (process.env.FIXTURE_RESULT === 'engine-error') {
  console.error('合成浏览器未启动 DevTools');
} else {
  console.error('DevTools listening on ws://127.0.0.1:1/devtools/browser/fixture');
  setInterval(() => {}, 1000);
}
`;

function within(promise, milliseconds, message) {
  return Promise.race([
    promise,
    sleep(milliseconds, undefined, { ref: false }).then(() => { throw Error(message); }),
  ]);
}

for (const status of ['passed', 'failed', 'engine-error']) {
  test(`矩阵状态 ${status} 输出之后不等待子孙关闭标准错误`, async () => {
    const dir = await mkdtemp(join(tmpdir(), 'melo-runner-exit-'));
    const release = join(dir, 'release');
    const released = join(dir, 'released');
    const binary = join(dir, 'browser');
    const browserModule = join(dir, 'browser.mjs');
    const socketModule = join(dir, 'socket.mjs');
    const artifacts = join(dir, 'artifacts');
    let closed;
    try {
      await writeFile(binary, '#!/bin/sh\nexec "$FIXTURE_NODE" "$FIXTURE_BROWSER" "$@"\n', { mode: 0o700 });
      await writeFile(browserModule, browser);
      await writeFile(socketModule, socket);
      const run = spawn(process.execPath, [
        '--import', socketModule, runner, 'fallback-clip', '--motion', 'default',
        '--viewport', '360x760', '--artifacts', artifacts, '--browser', binary,
      ], {
        env: { ...process.env, FIXTURE_NODE: process.execPath, FIXTURE_BROWSER: browserModule,
          FIXTURE_RELEASE: release, FIXTURE_RELEASED: released, FIXTURE_RESULT: status },
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      closed = once(run, 'close');
      run.stderr.resume();
      let stdout = '';
      const completed = new Promise(resolve => {
        run.stdout.setEncoding('utf8').on('data', chunk => {
          stdout += chunk;
          try { resolve(JSON.parse(stdout)); } catch { /* 等待 JSON 的剩余内容。 */ }
        });
      });
      const report = await within(Promise.race([completed, closed.then(() => JSON.parse(stdout))]), 5000, '未输出完整矩阵 JSON');
      assert.deepEqual(report.totals, { [status]: 1 });
      assert.equal(report.rows[0].status, status);
      if (status === 'engine-error') assert.match(report.rows[0].error, /合成浏览器未启动 DevTools/);
      assert.deepEqual(await readdir(artifacts), []);
      assert.deepEqual(await within(closed, 1000, '已输出完整矩阵 JSON，运行器仍未退出'),
        [status === 'passed' ? 0 : 1, null]);
    } finally {
      await writeFile(release, '');
      if (closed) {
        await within(closed, 3000, '释放夹具标准错误后运行器仍未退出');
        // 独立的持有进程读取本测试的文件，随后自行退出。
        for (let attempt = 0; attempt < 100 && !(await readdir(dir)).includes('released'); attempt++) await sleep(20);
        assert.ok((await readdir(dir)).includes('released'), '持有进程未确认夹具释放');
      }
      await rm(dir, { recursive: true, force: true });
    }
  });
}
