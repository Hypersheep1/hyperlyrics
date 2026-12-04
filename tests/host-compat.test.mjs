/**
 * [INPUT]: apply-fonts.mjs 的 documentSource 与 playback-style.mjs 的 playbackStyle 生成正式注入源码。
 * [OUTPUT]: 检查每条 background-clip:text 都在同一条规则里带 -webkit- 前缀。
 * [POS]: 网易云 3.1.12 的网页内核是 Chromium 116，测试用的系统 Chrome 认得未加前缀的写法，浏览器测试发现不了这类问题。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { documentSource } from '../src/apply-fonts.mjs';
import { playbackStyle } from '../src/playback-style.mjs';

test('background-clip:text 带 -webkit- 前缀，网易云的 Chromium 116 才会按字形裁剪', () => {
  const source = documentSource(playbackStyle({ miniIcon: '', transport: '', speakers: '' }));
  const rules = source.match(/\{[^{}]*(?<!-webkit-)background-clip:\s*text[^{}]*\}/g) ?? [];
  assert.ok(rules.length >= 3, '没有找到逐词填色的裁剪规则');
  const bare = rules.filter(rule => !/-webkit-background-clip:\s*text/.test(rule));
  assert.deepEqual(bare, [], '这些规则缺少 -webkit-background-clip:text，在网易云中会显示成方块');
});
