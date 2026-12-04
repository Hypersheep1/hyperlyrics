/**
 * [INPUT]: apply-fonts.mjs 生成的正式注入源码和可延迟挂载的页面。
 * [OUTPUT]: 验证模块启动失败后其余模块照常加载，同一错误只报告一次。验证等长替换与嵌套字体更新。
 * [POS]: 覆盖已打开的页面和新文档的两条启动路径。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { documentSource } from '../src/apply-fonts.mjs';

const source = documentSource('');
for (const delayed of [false,true]) {
  test((delayed ? '新文档' : '已打开的页面')+'按模块隔离错误，重入只报告一次', () => {
    const messages = [], visited = [], mounted = [];
    const window = {__neteaseTypography:true,__hlResizeGuard:true,hlModuleFailed:m=>messages.push(m)};
    const document = {
      head:{},body:delayed ? null : {},
      // 版本行模块在文档上监听点击。这里只记录延迟挂载的回调。
      addEventListener(type,cb) { if (type === 'DOMContentLoaded') mounted.push(cb); },
      getElementById(id) {
        visited.push(id);
        if (id === 'hl-playback-style') throw Error('test');
        return {};
      },
    };
    const context = {location:{protocol:'orpheus:'},window,document};
    runInNewContext(source,context);
    if (delayed) {
      assert.equal(visited.length,0);
      document.body = {};
      for (const start of mounted) start();
    }
    runInNewContext(source,context);
    assert.deepEqual(messages,['playback: Error: test']);
    assert.deepEqual([...window.__hlFailures],messages);
    assert.deepEqual(visited,['hl-playback-style','hl-motion-style','hl-backdrop-style',
      'hl-playback-style','hl-motion-style','hl-backdrop-style']);
  });
}

test('样式表等长替换后重新应用字体', () => {
  let scan;
  function rule(fontFamily) {
    const style={fontFamily,getPropertyPriority:()=>'',setProperty(_,value){this.fontFamily=value;}};
    return {type:1,selectorText:'.title',style,get cssText(){return '.title{font-family:'+style.fontFamily+'}';}};
  }
  const sheet={cssRules:[rule('Arial')]};
  const window={__hlResizeGuard:true};
  const context={window,location:{protocol:'orpheus:'},CSSRule:{STYLE_RULE:1},Element:class {},
    document:{body:{style:{}},head:{},styleSheets:[sheet],getElementById:()=>({})},
    MutationObserver:class {observe(){}},setInterval(fn){scan=fn;}};
  runInNewContext(source,context);
  assert.match(sheet.cssRules[0].style.fontFamily,/system-ui/);
  sheet.cssRules[0]=rule('Helvetica');
  scan();
  assert.match(sheet.cssRules[0].style.fontFamily,/system-ui/);
  sheet.cssRules[0].style.fontFamily='Arial';
  scan();
  assert.match(sheet.cssRules[0].style.fontFamily,/system-ui/);
});

test('等长替换中间规则并修改嵌套声明时，定时扫描重新应用字体', () => {
  let scan;
  const style=fontFamily=>({fontFamily,getPropertyPriority:()=>'',setProperty(_,value){this.fontFamily=value;}});
  const rule=font=>({type:1,selectorText:'.title',style:style(font)});
  const nested=rule('monospace');
  const first={cssRules:[nested]}, last=rule('dolphin');
  const sheet={cssRules:[first,rule('Arial'),last]};
  const window={__hlResizeGuard:true};
  runInNewContext(source,{window,location:{protocol:'orpheus:'},CSSRule:{STYLE_RULE:1},Element:class {},
    document:{body:{style:{}},head:{},styleSheets:[sheet],getElementById:()=>({})},
    MutationObserver:class {observe(){}},setInterval(fn,ms){assert.equal(ms,1000);scan=fn;}});
  assert.match(sheet.cssRules[1].style.fontFamily,/system-ui/);
  sheet.cssRules.splice(1,1,rule('Helvetica'));
  nested.style.fontFamily='MiSans';
  scan();
  assert.deepEqual(sheet.cssRules.map(entry=>entry.style?.fontFamily ?? nested.style.fontFamily),
    ['system-ui, "PingFang SC", sans-serif','system-ui, "PingFang SC", sans-serif','dolphin']);
  assert.equal(sheet.cssRules[0],first);
  assert.equal(sheet.cssRules.at(-1),last);
});
