/**
 * [INPUT]: 注入模块的样式模板与浏览器夹具样式表。
 * [OUTPUT]: 提取样式模板，报告并移除 Chromium 116 不支持的已确认 CSS 写法。
 * [POS]: 静态回归与矩阵的 CSS 过滤共用规则。回环服务器只改写响应副本。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */

// Chrome 117：developer.chrome.com/blog/entry-exit-animations
// Chrome 118：developer.chrome.com/blog/new-in-chrome-118
// Chrome 119：developer.chrome.com/blog/css-relative-color-syntax
// Chrome 120：developer.chrome.com/blog/css-nesting-relaxed-syntax-update 与 crbug.com/40229927
// Chrome 123：developer.chrome.com/blog/new-in-chrome-123
export function css116(css) {
  const issues = [], removed = [];
  const root = { nested: false, declarations: [] };
  const blocks = [root], rules = [root];
  const clean = value => value.replace(/\/\*[\s\S]*?\*\//g, '').trim();
  const drop = (name, start, end, report = true) => {
    removed.push({ name, start, end });
    if (report) issues.push({ name, text: clean(css.slice(start, end)) });
  };
  let start = 0, depth = 0;
  const tokens = /\/\*[\s\S]*?\*\/|\\.|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|\$\{[^{}]*\}|[()[\]{};]/gs;
  for (const { 0: token, index } of css.matchAll(tokens)) {
    if (token === '(' || token === '[') depth++;
    if (token === ')' || token === ']') depth--;
    if (depth || !['{', '}', ';'].includes(token)) continue;
    const block = blocks.at(-1);
    const value = clean(css.slice(start, index));
    if (token === '{') {
      const atRule = value.startsWith('@');
      const unsupported = value.match(/^@(starting-style|scope)\b/i)?.[0]
        ?? (block.nested && !atRule && /^(?:[a-z_]|-[a-z_-])/i.test(value) ? '类型选择器开头的嵌套' : null);
      const rule = { start, unsupported, nested: !atRule || block.nested, declarations: [] };
      blocks.push(rule);
      rules.push(rule);
    } else {
      if (value) block.declarations.push({ value, start, end: index + Number(token === ';') });
      if (token === '}' && blocks.length > 1) {
        blocks.pop();
        if (block.unsupported) drop(block.unsupported, block.start, index + 1);
      }
    }
    start = index + 1;
  }

  // 截断规则时保留声明间的分号和源文件的换行。
  // 每个块的声明列表只含该块的直接子项。
  for (const { declarations } of rules) {
    const clip = declarations.filter(({ value }) => /^(?:-webkit-background-clip|background)\s*:/i.test(value));
    const fallback = clip.findLast(({ value }) => /!\s*important$/i.test(value)) ?? clip.at(-1);
    for (const { value, start, end } of declarations) {
      if (/^background-clip\s*:\s*text(?:\s*!\s*important)?$/i.test(value)) {
        const valid = /^-webkit-background-clip\s*:\s*text(?:\s*!\s*important)?$/i.test(fallback?.value);
        drop('background-clip:text', start, end, !valid);
      } else if (/^transition-behavior\s*:|^transition\s*:.*\ballow-discrete\b/is.test(value)) {
        drop('transition-behavior', start, end);
      } else if (/^[\w-]+\s*:/.test(value)) {
        const unquoted = value.replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '');
        if (/\blight-dark\(/i.test(unquoted)) drop('light-dark()', start, end);
        else if (/\b(?:rgba?|hsla?|hwb|lab|lch|oklab|oklch|color)\(\s*from\s/i.test(unquoted)) {
          drop('相对颜色', start, end);
        }
      }
    }
  }
  const ranges = removed.toSorted((a, b) => a.start - b.start || b.end - a.end);
  let filtered = '', end = 0;
  for (const range of ranges) {
    if (range.start < end) continue;
    filtered += css.slice(end, range.start) + css.slice(range.start, range.end).replace(/[^\r\n]/g, ' ');
    end = range.end;
  }
  return { issues, removed: ranges, filtered: filtered + css.slice(end) };
}

export function mapStyleTemplates(source, transform) {
  return source.replace(/(\b(?:textContent\s*=|return)\s*`)((?:\\.|[^\\`])*)`/gs, (match, prefix, body) => {
    if (!/\{\s*[-\w]+\s*:/.test(body)) return match;
    return prefix + transform(body) + '`';
  });
}
