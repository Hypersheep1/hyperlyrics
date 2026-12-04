/**
 * [INPUT]: apply-fonts.mjs 的 officialPaths 与 findOfficialPaths。临时目录模拟 App Store 新装的 NeteaseMusic.app。
 * [OUTPUT]: 验证官方目录与主程序路径还原成磁盘上的大小写。核对候选包标识。低层路径还原在目录缺失时保留原路径。验证枚举跳过空 URL。
 * [POS]: 回归 1.0.3 在 NeteaseMusic.app 上静默跳过接管的问题。只写临时目录。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { findOfficialPaths, officialPaths } from '../src/apply-fonts.mjs';

test('官方目录与主程序按磁盘上的大小写还原', t => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'hl-official-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  mkdirSync(join(root, 'NeteaseMusic.app/Contents/MacOS'), { recursive: true });
  writeFileSync(join(root, 'NeteaseMusic.app/Contents/MacOS/NeteaseMusic'), '');
  if (!existsSync(join(root, 'NetEaseMusic.app'))) return t.skip('临时目录所在宗卷区分大小写');
  assert.deepEqual(officialPaths(join(root, 'NetEaseMusic.app')), {
    app: join(root, 'NeteaseMusic.app'),
    executable: join(root, 'NeteaseMusic.app/Contents/MacOS/NeteaseMusic'),
  });
});

test('官方目录缺失时保留原路径', () => {
  assert.deepEqual(officialPaths('/nonexistent/NetEaseMusic.app'), {
    app: '/nonexistent/NetEaseMusic.app',
    executable: '/nonexistent/NetEaseMusic.app/Contents/MacOS/NeteaseMusic',
  });
});

test('独立启动只选标识匹配的官方候选', t => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'hl-selection-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const official = join(root, 'NeteaseMusic.app');
  const contents = join(official, 'Contents');
  mkdirSync(contents, { recursive: true });
  const info = join(contents, 'Info.plist');
  const writeID = id => writeFileSync(info,
    `<?xml version="1.0"?><plist version="1.0"><dict><key>CFBundleIdentifier</key><string>${id}</string></dict></plist>`);
  writeID('fixture.other');
  assert.equal(findOfficialPaths(root), undefined);
  writeID('com.netease.163music');
  assert.deepEqual(findOfficialPaths(root), officialPaths(official));
});

test('H8 安装和独立接管枚举越过空 bundleURL，只操作匹配路径', async () => {
  const install = readFileSync(new URL('../Install.command', import.meta.url), 'utf8');
  const script = install.split("<<'JXA'\n")[1].split('\nJXA')[0];
  const source = readFileSync(new URL('../src/apply-fonts.mjs', import.meta.url), 'utf8');
  const officialPID = source.slice(source.indexOf('async function officialPID'), source.indexOf('async function playerArguments'));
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
  const result = await runInNewContext(officialPID + ';officialPID(123)', {
    app: path, bundleId: 'com.netease.163music',
    run: async (executable, args) => ({ stdout: String(runInNewContext(args[3], context)) }),
  });
  assert.equal(result, 123);
  assert.deepEqual(terminated, [123, 123]);
});
