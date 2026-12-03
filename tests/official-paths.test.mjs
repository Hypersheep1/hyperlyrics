/**
 * [INPUT]: apply-fonts.mjs 的 officialPaths。临时目录模拟 App Store 新装的 NeteaseMusic.app。
 * [OUTPUT]: 验证官方目录与主程序路径还原成磁盘上的大小写。目录缺失时保留原路径，载入脚本不抛错。
 * [POS]: 回归 1.0.3 在 NeteaseMusic.app 上静默跳过接管的问题。只写临时目录。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { officialPaths } from '../src/apply-fonts.mjs';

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
