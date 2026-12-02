/**
 * [INPUT]: lyric-motion.mjs 提供原文字形、毫秒时长和播放进度。
 * [OUTPUT]: createWordEmphasis 为长音唱词返回逐字光效更新函数。
 * [POS]: 词节点保持自然行宽。扫光经过字形中心时，该字形上浮、放大、发光。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export function createWordEmphasis(span, duration) {
  // ============ 长音参数 ============
  // 页面经 toString 注入此函数。参数必须留在函数体内。
  const MIN_SECONDS = .8;        // 唱词最短时长，单位秒
  const MIN_GLYPH_SECONDS = .2;  // 每个字形最短平均时长，单位秒
  const HOLD_SHARE = .5;         // 字形保持上浮的时长占唱词时长的比例
  const RATE = 6;                // 临界阻尼速率，约 0.65 秒到达九成
  const SCALE = .1;              // 西文字形的最大放大量
  const LIFT = .1;               // 最大上浮量，单位 em
  const GLOW_RADIUS = .2;        // 最大光晕半径，单位 em
  const GLOW_ALPHA = .7;         // 最大光晕不透明度

  const seconds = duration/1000;
  if (!Number.isFinite(duration) || seconds < MIN_SECONDS) return null;
  const raw = span.textContent;
  const text = raw.trim();
  if (!text || matchMedia('(prefers-reduced-motion:reduce)').matches) return null;

  const clusters = typeof Intl.Segmenter === 'function'
    ? Array.from(new Intl.Segmenter(undefined, {granularity:'grapheme'}).segment(text), item=>item.segment)
    : Array.from(text);

  // ============ 长音判定 ============
  // 唱词总长与每个字形分到的时长都要足够。短促的快词不发光。
  if (seconds/clusters.length < MIN_GLYPH_SECONDS) return null;
  const cjk = /[\u3400-\u4dbf\u4e00-\u9fff\u3040-\u30ff]/u.test(text);

  const run = document.createElement('span');
  run.className = 'hl-emphasis-run';
  // 中文沿用原句的换行机会。西文短词在空格处换行。
  if (!cjk && !/\s/u.test(text)) run.style.cssText = 'display:inline-block;white-space:nowrap;';
  const glyphs = clusters.map(cluster=>{
    const glyph = document.createElement('span');
    glyph.textContent = cluster;
    glyph.style.cssText = 'color:#ffffff59;-webkit-background-clip:text;background-clip:text;transform-origin:50% 80%;';
    if(cjk) glyph.style.position='relative';
    else glyph.style.display='inline-block';
    if (/\s/u.test(cluster)) glyph.style.whiteSpace='pre';
    run.append(glyph);
    return glyph;
  });
  const first = raw.indexOf(text);
  span.style.backgroundImage = 'none';
  span.replaceChildren(raw.slice(0,first),run,raw.slice(first+text.length));
  let advances;
  let width;
  const hold = HOLD_SHARE*seconds;
  const scaleAmount = cjk ? 0 : SCALE;

  // 单位质量、临界阻尼的阶跃响应。时间来自播放位置，回拖无需重启定时器。
  function response(elapsed) {
    const t = RATE*Math.max(0,elapsed);
    return 1-(1+t)*Math.exp(-t);
  }

  function render(progress) {
    // 用排版宽度计算扫光位置。i 和 W 得到不同的扫过时长。
    if (!width && progress>0 && progress<1 && run.isConnected) {
      advances = glyphs.map(glyph=>cjk?glyph.getBoundingClientRect().width:parseFloat(getComputedStyle(glyph).width)||0);
      width = advances.reduce((sum,advance)=>sum+advance,0);
    }
    let x = 0;
    glyphs.forEach((glyph,index)=>{
      const fraction = width ? advances[index]/width : 1/glyphs.length;
      const cursor = (progress-x)/Math.max(.001,fraction);
      const fill = Math.max(0,Math.min(1,cursor));
      // 扫光到达字形中心即触发。宽字形晚于窄字形起跳。
      const elapsed = (progress-x-fraction/2)*seconds;
      const amount = progress < 1 ? response(elapsed)*(1-response(elapsed-hold)) : 0;
      const edge = (fill*100).toFixed(1)+'%';
      glyph.style.color=fill>=1?'white':'#ffffff59';
      glyph.style.backgroundImage = fill<=0 || fill>=1 ? 'none' :
        'linear-gradient(90deg,white max(0%,calc('+edge+' - .09em)),transparent min(100%,calc('+edge+' + .09em)))';
      const rise=(-LIFT*amount).toFixed(3)+'em';
      if(cjk) glyph.style.top=rise;
      else glyph.style.transform = amount
        ? 'translateY('+rise+') scale('+(1+scaleAmount*amount).toFixed(3)+')' : 'none';
      glyph.style.textShadow = amount
        ? '0 0 '+(GLOW_RADIUS*amount).toFixed(3)+'em rgba(255,255,255,'+(GLOW_ALPHA*amount).toFixed(3)+')' : '';
      x += fraction;
    });
  }
  render(0);
  return render;
}
