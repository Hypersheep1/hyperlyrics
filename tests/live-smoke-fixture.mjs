/**
 * [INPUT]: 本机已有的 Chrome、窗口模式、隔离输出目录。
 * [OUTPUT]: 正常、缺陷、恢复与生产进度样式的自动断言和 JSON 证据。
 * [POS]: 串行启动独立 Chrome 和回环页面。通过 CDP 实测窗口和视口。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, readFile, rm, mkdtemp, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { inspect, openPage } from './live-smoke.mjs';
import { playbackStyle } from '../src/playback-style.mjs';

function host(variant) {
  const main = document.querySelector('main');
  const footer = document.querySelector('footer');
  const header = document.querySelector('header');
  const controls = [...footer.childNodes];
  const scene = { pageFreeze: false, externalBarHidden: false };
  const effects = { displayMode: 'classic', currentResourceId: 'default' };
  const menu = document.querySelector('#mode-menu');
  const menuButton = header.querySelector('button');
  const collapse = document.querySelector('#toggle');
  const lyrics = document.querySelector('.hl-view-lyrics');
  const queue = document.querySelector('.hl-view-queue');
  const panel = document.querySelector('#page_pc_playlist');
  const stage = document.querySelector('.hl-stage');
  let timer;
  function wake() {
    clearTimeout(timer);
    scene.externalBarHidden = false;
    if (!header.isConnected) main.prepend(header);
    if (!footer.contains(controls[0])) footer.replaceChildren(...controls);
    if (variant === 'baseline' && effects.displayMode !== 'classic') {
      timer = setTimeout(() => {
        scene.externalBarHidden = true;
        header.remove();
        footer.replaceChildren();
      }, 5000);
    }
  }
  main.__reactFiberFixture = {
    memoizedProps: { store: { dispatch() {}, getState: () => ({ 'page:vinylPage': scene, 'page:vinylEffect': effects }) } },
  };
  window.__hlFailures = [];
  document.addEventListener('mousemove', wake);
  menuButton.onclick = () => {
    menu.hidden = !menu.hidden;
    menuButton.setAttribute('aria-expanded', String(!menu.hidden));
  };
  for (const item of menu.querySelectorAll('button')) item.onclick = () => {
    effects.displayMode = item.dataset.mode;
    for (const button of menu.querySelectorAll('button')) button.setAttribute('aria-checked', String(button === item));
    menuButton.click();
    wake();
  };
  collapse.onclick = () => {
    const expanded = collapse.getAttribute('aria-expanded') === 'false';
    collapse.setAttribute('aria-expanded', String(expanded));
    collapse.setAttribute('aria-label', expanded ? '收起播放页' : '展开播放页');
    main.hidden = !expanded;
  };
  let showLyrics = true;
  function paint(showQueue) {
    panel.hidden = !showQueue;
    stage.hidden = showQueue || !showLyrics;
    main.dataset.hlView = showQueue ? 'queue' : showLyrics ? 'lyrics' : 'none';
  }
  lyrics.onclick = () => {
    showLyrics = !showLyrics;
    localStorage.setItem('hl-lyrics', showLyrics ? 'on' : 'off');
    paint(false);
  };
  queue.onclick = () => paint(panel.hidden);
  if (variant === 'baseline') {
    document.head.insertAdjacentHTML('beforeend',
      '<style>@media (prefers-reduced-motion:reduce){.hl-word{-webkit-background-clip:border-box!important}}</style>');
    matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', event => {
      if (event.matches) setTimeout(() => { throw new Error('夹具页面异常'); }, 0);
    });
  }
}
const fixture = variant => `<!doctype html><meta charset="utf-8">
<style id="hl-playback-style" data-controls-version="5">
  body{margin:16px;font:18px system-ui;background:#333;color:white}
  footer, header {padding:8px}
  .tab-group{opacity:0}
  .hl-artwork{width:30px;height:30px;background:red}
  .slider-vinyl .track{width:110px;height:4px;background:white;}
  .hl-word{background:linear-gradient(90deg,white 50%,transparent 50%);-webkit-background-clip:text;color:transparent}
</style>
<style id="hl-motion-style">.hl-stage{padding:8px}</style>
<style id="hl-backdrop-style">body{min-height:90vh}</style>
<button id="toggle" aria-label="收起播放页" aria-controls="vinyl" aria-expanded="true">收起或展开</button>
<main id="vinyl" class="VinylPageContainer_Fixture" data-hl-player="wide" data-hl-view="lyrics" data-hl-scene="song" data-hl-covered>
  <header class="page-header"><div class="right draggable">
    <button aria-haspopup="menu" aria-controls="mode-menu" aria-expanded="false">播放器模式</button>
    <div id="mode-menu" role="menu" hidden>
      <button role="menuitemradio" aria-checked="true" data-mode="classic">经典模式</button>
      <button role="menuitemradio" aria-checked="false" data-mode="lyric">歌词模式</button>
      <button role="menuitemradio" aria-checked="false" data-mode="cover">封面模式</button>
    </div>
  </div></header>
  <div class="VinylPageLayoutContainer_Fixture">
    <div class="TrackDisplayContainer_Fixture"><div class="tab-group">歌词</div></div>
    <div class="area lyric-mode"><ul class="lyric" hidden><li class="line">示例歌词</li></ul>
      <div class="hl-stage"><div class="hl-line" aria-current="true">
        <span class="hl-words"><span class="hl-word" data-fill="partial">示例歌词</span></span>
      </div></div>
    </div>
    <div class="hl-artwork"></div>
    <button class="hl-view-lyrics">歌词</button><button class="hl-view-queue">队列</button>
    <aside id="page_pc_playlist" hidden>模拟队列</aside>
  </div>
  <footer class="page-footer">
    <div class="middle"><button class="play-btn">播放</button></div>
    <div class="slider-vinyl"><div class="track"></div><input type="range" aria-label="进度"></div>
    <div class="hl-volume"><input type="range" aria-label="音量"></div>
    <button data-testid="tid_playbar_playlist_btn">原生队列</button>
  </footer>
</main>
<script>(${host})(${JSON.stringify(variant)})</script>`;

const progressFixture = `<!doctype html><meta charset="utf-8">
<style>${playbackStyle({ miniIcon: '', transport: '', speakers: '' })}
  .VinylPageContainer_Progress[data-hl-player] .page-footer {
    position: relative; inset: auto; width: 320px; margin: 90px;
  }
  .slider-vinyl { position: relative; width: 320px; }
  .slider-vinyl input { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; z-index: 1; }
  .unpainted .track::before { background: none !important; }
  .overlay { position: absolute; inset: -8px; z-index: 2; pointer-events: auto; }
</style>
<main class="VinylPageContainer_Progress" data-hl-player="wide">
  <footer class="page-footer">
    <div class="slider-vinyl" style="--track-precent:50%">
      <div class="track"></div><input type="range" value="50">
      <div class="overlay" hidden>不得出现在巡检输出中的文本</div>
    </div>
  </footer>
</main>`;

async function exerciseProgress(session) {
  const variants = {
    healthy: '',
    missingTrack: "track.remove()",
    hiddenRail: "rail.style.display='none'",
    transparentRail: "rail.style.opacity='0'",
    hiddenTrack: "track.style.visibility='hidden'",
    unpaintedTrack: "rail.classList.add('unpainted'); track.style.setProperty('background','transparent','important')",
    missingInput: "input.remove()",
    hiddenInput: "input.style.display='none'",
    disabledInput: "input.disabled=true",
    passiveInput: "input.style.pointerEvents='none'",
    blockedInput: "overlay.hidden=false",
  };
  const result = {};
  for (const [name, change] of Object.entries(variants)) {
    if (change) {
      const prepare = `(() => {
        const rail = document.querySelector('.slider-vinyl'), track = rail.querySelector('.track');
        const input = rail.querySelector('input'), overlay = rail.querySelector('.overlay');
        ${change};
      })()`;
      const reply = await session.command('Runtime.evaluate', { expression: prepare });
      assert(!reply.exceptionDetails, name);
    }
    result[name] = (await session.page()).progress;
    // 仅恢复离线夹具的 DOM。每个反例都从同一组生产样式开始。
    if (change) {
      const reset = `(() => {
        const rail = document.querySelector('.slider-vinyl');
        rail.classList.remove('unpainted'); rail.removeAttribute('style'); rail.style.setProperty('--track-precent','50%');
        rail.innerHTML = '<div class="track"></div><input type="range" value="50"><div class="overlay" hidden>不得出现在巡检输出中的文本</div>';
      })()`;
      await session.command('Runtime.evaluate', { expression: reset });
    }
  }
  await writeFile(join(evidence, 'progress.json'), JSON.stringify(result, null, 2) + '\n');
  assert.equal(result.healthy.track.visible, true, '透明输入不能使绘制轨道失败');
  assert.equal(result.healthy.input.opacity, '0');
  assert.equal(result.healthy.input.hit, true);
  for (const name of ['missingTrack', 'hiddenRail', 'transparentRail', 'hiddenTrack', 'unpaintedTrack']) {
    assert.equal(result[name].track.visible, false, name);
  }
  for (const name of ['missingInput', 'hiddenInput', 'transparentRail', 'passiveInput', 'blockedInput']) {
    assert.equal(result[name].input.hit ?? false, false, name);
  }
  assert.equal(result.disabledInput.input.enabled, false);
  assert(result.blockedInput.input.blockers.some(item => item.tag === 'div' && item.classes.includes('overlay') &&
    item.pointerEvents === 'auto'));
  assert(!JSON.stringify(result).includes('不得出现在巡检输出中的文本'));
}

const [chrome, evidence, mode, ...extra] = process.argv.slice(2);
assert(chrome && evidence && (!mode || ['--headful', '--progress-only'].includes(mode)) && !extra.length,
  '用法: node tests/live-smoke-fixture.mjs <Chrome 可执行文件> <隔离输出目录> [--headful|--progress-only]');
await mkdir(evidence, { recursive: true });
const server = createServer((req, res) => {
  const variant = req.url.slice(1);
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(variant === 'progress' ? progressFixture : fixture(variant));
});
server.listen(0, '127.0.0.1');
await once(server, 'listening');

async function exercise(variant) {
  const profile = await mkdtemp(join(evidence, variant + '-'));
  let session;
  const fixtureUrl = 'http://127.0.0.1:' + server.address().port + '/' + variant;
  const browser = spawn(chrome, [...(mode === '--headful' ? [] : ['--headless=new']), '--remote-debugging-port=0', '--user-data-dir=' + profile,
    '--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-first-run', '--window-size=1120,800',
    fixtureUrl], { stdio: 'ignore' });
  const exited = once(browser, 'exit').catch(() => {});
  try {
    let port;
    for (let i = 0; i < 60 && !port; i++) {
      await delay(100);
      port = await readFile(join(profile, 'DevToolsActivePort'), 'utf8').then(text => Number(text.split('\n')[0]), () => null);
    }
    assert(port, '隔离 Chrome 未提供调试端口');
    for (let i = 0; i < 30; i++) {
      session = await openPage(port, fixtureUrl);
      if (!session.skip) {
        const ready = await session.page().then(state => state.page, () => false);
        if (ready) break;
        session.close();
        session = { skip: '隔离页面未完成加载' };
      }
      await delay(100);
    }
    assert(!session.skip, session.skip);
    if (variant === 'progress') return await exerciseProgress(session);
    const originalPage = session.page;
    let mediaError = false;
    let windowError = false;
    if (variant === 'baseline') {
      let inputInjected = false;
      session.page = async (...args) => {
        if (args[0] !== 'idle' || inputInjected) return originalPage(...args);
        const before = await originalPage();
        if (before.documentHidden || !before.focus) return originalPage(...args);
        inputInjected = true;
        const sample = originalPage(...args);
        await delay(200);
        await session.command('Input.dispatchMouseEvent', { type: 'mouseMoved', x: 8, y: 8 });
        return sample;
      };
    }
    if (variant === 'exception') {
      session.page = async (...args) => {
        const result = await originalPage(...args);
        if (!mediaError && result?.reducedMotion) {
          mediaError = true;
          throw new Error('夹具在减少动态效果启用后抛出异常');
        }
        return result;
      };
      const originalCommand = session.command;
      session.command = async (method, params) => {
        const result = await originalCommand(method, params);
        if (!windowError && method === 'Browser.setWindowBounds' && params.bounds.windowState === 'fullscreen') {
          windowError = true;
          throw new Error('夹具在窗口进入全屏后抛出异常');
        }
        return result;
      };
    }
    await session.command('Page.bringToFront');
    for (let attempt = 0; attempt < 15; attempt++) {
      const state = await originalPage();
      if (state.focus && !state.documentHidden) break;
      await delay(150);
    }
    const result = await inspect(session, { fixture: variant, browserMode: mode ? 'headful' : 'headless' }, () => windowError);
    await writeFile(join(evidence, variant + '.json'), JSON.stringify(result, null, 2) + '\n');
    const cases = Object.fromEntries(result.cases.map(cell => [cell.name, cell]));
    assert.deepEqual(result.differences, [], variant + ' 恢复差异');
    assert.equal(result.final.page.lyricsKey, null);
    assert.equal(result.final.page.hostMode, 'classic');
    assert.equal(result.final.page.view, 'lyrics');
    assert.equal(result.final.page.reducedMotion, false);
    assert.deepEqual(result.final.window, result.initial.window);
    assert(result.cases.every(cell => !cell.recoveryErrors), variant + ' 恢复报错');
    const reduced = cases['减少动态效果'];
    if (variant === 'healthy') {
      assert.equal(result.status, 'passed');
      assert(result.cases.every(cell => cell.status === 'passed'));
      const resize = cases['窗口缩放'];
      assert.equal(resize.window.width, resize.requestedWindow.width);
      assert.notDeepEqual(resize.observed.viewport, resize.before.page.viewport);
      if (mode) assert.notDeepEqual(cases['窗口全屏'].observed.viewport, result.initial.page.viewport);
      assert(reduced.wordPngBase64);
      assert.deepEqual(reduced.observed.clip, ['text']);
      assert.equal(cases['宿主模式 lyric × 闲置 7 秒'].observed.externalBarHidden, false);
    } else if (variant === 'baseline') {
      assert.equal(result.status, 'failed');
      assert(reduced.checks.some(check => check.name === '当前行填色' && check.status === 'failed'));
      assert.equal(reduced.observed.clip[0], 'border-box');
      assert(reduced.pageErrors.length, '巡检未收集 Runtime.exceptionThrown');
      assert(reduced.wordPngBase64);
      const interruptedIdle = cases['窗口全屏 × 闲置 7 秒'];
      assert.equal(interruptedIdle.status, 'skipped');
      assert.match(interruptedIdle.reason, /鼠标或键盘输入/);
      assert(interruptedIdle.observed.play && interruptedIdle.checks.length);
      assert.equal(cases['闲置 7 秒'].status, 'passed');
      for (const mode of ['lyric', 'cover']) {
        const cell = cases['宿主模式 ' + mode + ' × 闲置 7 秒'];
        assert.equal(cell.status, 'failed');
        assert.equal(cell.observed.externalBarHidden, true);
        assert.equal(cell.restored.page.externalBarHidden, false);
        for (const name of ['play', 'progress-track', 'progress-input', 'volume']) {
          assert(cell.checks.some(check => check.name === name && check.status === 'failed'));
        }
      }
    } else {
      assert.equal(result.status, 'failed');
      assert.match(reduced.reason, /启用后抛出异常/);
      assert.equal(reduced.restored.page.reducedMotion, false);
      assert.match(cases['窗口全屏'].reason, /全屏后抛出异常/);
      assert.deepEqual(cases['窗口全屏'].restored.window, result.initial.window);
      assert.equal(cases['窗口缩放'].status, 'skipped');
    }
    if (reduced.wordPngBase64) await writeFile(join(evidence, variant + '-word.png'), Buffer.from(reduced.wordPngBase64, 'base64'));
    console.log(variant, result.status, result.cases.map(cell => cell.status).join(' '));
  } finally {
    session?.close?.();
    browser.kill();
    await exited;
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

try {
  if (mode === '--progress-only') await exercise('progress');
  else {
    const failures = [];
    for (const variant of ['healthy', 'baseline', 'exception']) {
      try { await exercise(variant); }
      catch (error) { failures.push(error); }
    }
    if (failures.length) throw new AggregateError(failures, '巡检夹具断言失败');
    const [normal, whiteBlock] = await Promise.all(['healthy', 'baseline'].map(name => readFile(join(evidence, name + '-word.png'))));
    assert(!normal.equals(whiteBlock), '正常与白块的像素证据相同');
  }
} finally { server.close(); }
