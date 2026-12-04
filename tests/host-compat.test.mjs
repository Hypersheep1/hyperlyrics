/**
 * [INPUT]: documentSource 与 playbackStyle 生成正式注入源码。compat-css.mjs 提供 Chromium 116 的 CSS 规则。
 * [OUTPUT]: 检查已确认的 CSS 和 JavaScript 版本门槛，并验证过滤前后及有效后备。
 * [POS]: 在构建入口捕获新版 Chrome 会掩盖的已知兼容问题。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { documentSource } from '../src/apply-fonts.mjs';
import { playbackStyle } from '../src/playback-style.mjs';
import { css116, mapStyleTemplates } from './compat-css.mjs';

// Chrome 117：developer.chrome.com/blog/chrome-117-beta
// Chrome 119：github.com/mdn/browser-compat-data/blob/main/javascript/builtins/Promise.json
// Change Array by Copy 已在 Chrome 110 支持，包含 toSorted、toReversed、toSpliced、with。
function jsIssues(source) {
  const tokens = /\/\/[^\r\n]*|\/\*[\s\S]*?\*\/|(["'`])(?:\\.|(?!\1)[\s\S])*?\1|\b(?:(?:Object|Map)\s*\??\.\s*groupBy|Promise\s*\??\.\s*withResolvers)\b/g;
  return [...source.matchAll(tokens)].map(([token]) => token).filter(token => /^[OMP]/.test(token));
}

test('正式注入源码符合 Chromium 116 已确认的 CSS 和 JavaScript 规则', () => {
  const playback = playbackStyle({ miniIcon: '', transport: '', speakers: '' });
  const source = documentSource(playback);
  const styles = [css116(playback)];
  mapStyleTemplates(source, css => { styles.push(css116(css)); return css; });
  assert.ok(styles.flatMap(style => style.removed).filter(rule => rule.name === 'background-clip:text').length >= 3,
    '没有找到逐词填色的三条裁剪规则');
  assert.deepEqual(styles.flatMap(style => style.issues), []);
  assert.deepEqual(jsIssues(source), []);
});

test('CSS 过滤保留带前缀的裁剪、后备声明与旧版嵌套', () => {
  const supported = '.a { background:red; -webkit-background-clip:text; .b { color:red } & p { color:red } }';
  const unsupported = `.a { background-clip:text; transition-behavior:allow-discrete;
    transition:display 1s allow-discrete; color: light-dark(black, white);
    color: rgb(from black r g b / 50%); p { color:red } }
    @scope (.a) { .b { color:red } }
    @starting-style { .a { opacity:0 } }`;
  const combined = css116(supported.replace('text;', 'text; background-clip: text;'));
  assert.deepEqual(combined.issues, []);
  assert.equal(combined.filtered.replace(/ +/g, ' '), supported);
  assert.deepEqual(css116(unsupported).issues.map(issue => issue.name).sort(), [
    '@scope', '@starting-style', 'background-clip:text', 'light-dark()', 'transition-behavior',
    'transition-behavior', '相对颜色', '类型选择器开头的嵌套',
  ].sort());
  assert.deepEqual(css116(css116(unsupported).filtered).removed, []);
  assert.equal(css116('.a { background-clip:text; -webkit-background-clip:border-box; }').issues.length, 1);
  assert.equal(css116('.a { -webkit-background-clip:text; background:red; background-clip:text }').issues.length, 1);
  const quoted = '.a { content:"light-dark(); { p }"; background:url("https://a.invalid/b;c") }';
  assert.equal(css116(quoted).filtered, quoted);
});

test('只报告已确认的新 JavaScript API，保留 Chromium 116 支持的 toSorted', () => {
  assert.deepEqual(jsIssues('Object.groupBy(xs, f); Map . groupBy(xs, f); Promise.withResolvers(); xs.toSorted(f);'),
    ['Object.groupBy', 'Map . groupBy', 'Promise.withResolvers']);
  assert.deepEqual(jsIssues('/* Object.groupBy */ const msg="Map.groupBy"; xs.toSorted(f);'), []);
});
