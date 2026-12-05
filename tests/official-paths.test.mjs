/**
 * [INPUT]: Install.command 中退出官方客户端的 JXA 片段。假 NSRunningApplication 记录模拟空 bundleURL 与其他路径。
 * [OUTPUT]: 验证枚举跳过空 URL，只结束路径匹配的官方进程。
 * [POS]: 安装脚本的进程枚举回归。官方目录的大小写还原由 attach-loop.test.swift 检查 OfficialPlayer。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

test('H8 安装枚举越过空 bundleURL，只操作匹配路径', () => {
  const install = readFileSync(new URL('../Install.command', import.meta.url), 'utf8');
  const script = install.split("<<'JXA'\n")[1].split('\nJXA')[0];
  const terminated = [];
  const path = '/fixture/NetEaseMusic.app';
  const records = [
    { bundleURL: null },
    { bundleURL: { isNil: () => true } },
    { bundleURL: { isNil: () => false, URLByResolvingSymlinksInPath: { path: '/fixture/foreign.app' } },
      get terminate() { throw new Error('误触其他路径'); } },
    { bundleURL: { isNil: () => false, URLByResolvingSymlinksInPath: { path } },
      processIdentifier: 123, isTerminated: true, get terminate() { terminated.push(123); return true; } },
  ];
  const running = { count: records.length, objectAtIndex: i => records[i] };
  const context = { ObjC: { import() {}, unwrap: value => value }, args: [path],
    $: { NSRunningApplication: { runningApplicationsWithBundleIdentifier: () => running } } };
  runInNewContext(script + ';run(args)', context);
  assert.deepEqual(terminated, [123]);
});
