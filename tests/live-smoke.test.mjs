/**
 * [INPUT]: live-smoke.mjs 的巡检入口和隔离的页面读数。
 * [OUTPUT]: 验证逐格状态汇总与失败优先级。
 * [POS]: 只运行 Node，不连接浏览器或网易云。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { inspect, smokeStatus } from './live-smoke.mjs';

test('后台页面的巡检全部跳过时，顶层也跳过', async () => {
  const state = { page: true, styles: {}, failures: [], clip: [], focus: false, documentHidden: true };
  const report = await inspect({
    command: async method => {
      if (method === 'Runtime.enable' || method === 'Log.enable') return;
      throw new Error('隔离会话不支持窗口或性能域');
    },
    page: async () => state,
    errors: [],
  });
  assert(report.cases.length > 0);
  assert(report.cases.every(result => result.status === 'skipped'));
  assert.equal(report.status, 'skipped');
});

test('按整格覆盖区分全部通过、部分覆盖和跳过', () => {
  const passed = { status: 'passed', checks: [{ status: 'skipped' }] };
  const skipped = { status: 'skipped', checks: [{ status: 'failed' }] };
  assert.equal(smokeStatus({ cases: [passed, passed] }), 'passed');
  assert.equal(smokeStatus({ cases: [passed, skipped] }), 'partial');
  assert.equal(smokeStatus({ cases: [skipped] }), 'skipped');
  assert.equal(smokeStatus({ cases: [] }), 'skipped');
});

test('格失败、页面错误、恢复失败和中断优先于覆盖状态', () => {
  const passed = { status: 'passed' };
  const skipped = { status: 'skipped' };
  assert.equal(smokeStatus({ cases: [passed, skipped, { status: 'failed' }] }), 'failed');
  assert.equal(smokeStatus({ cases: [skipped, { ...skipped, pageErrors: ['页面异常'] }] }), 'failed');
  assert.equal(smokeStatus({ cases: [passed], finalError: '无法读取恢复状态' }), 'failed');
  assert.equal(smokeStatus({ cases: [skipped], differences: ['window'] }), 'failed');
  assert.equal(smokeStatus({ cases: [skipped] }, true), 'failed');
});
