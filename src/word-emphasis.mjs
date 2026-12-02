/**
 * [INPUT]: lyric-motion.mjs 提供原文字形、相邻时间片、填色进度和收尾进度。
 * [OUTPUT]: createWordEmphasis 为长音唱词返回逐字光效更新函数。
 * [POS]: 各字形按实际宽度取样同一条渐变。换行后仍按演唱顺序上浮和退光。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export function createWordEmphasis(span, duration, parts, index) {
  // ============ 长音参数 ============
  // 页面经 toString 注入此函数。参数必须留在函数体内。
  const MIN_SECONDS = .8;        // 独立长音的最短时长，单位秒
  const MIN_GLYPH_SECONDS = .2;  // 每个字形最短平均时长，单位秒
  const HOLD_SHARE = .5;         // 字形保持上浮的时长占唱词时长的比例
  const RATE = 6;                // 临界阻尼速率，约 0.65 秒到达九成
  const SCALE = .1;              // 西文字形的最大放大量
  const LIFT = .1;               // 最大上浮量，单位 em
  const GLOW_RADIUS = .2;        // 最大光晕半径，单位 em
  const GLOW_ALPHA = .7;         // 最大光晕不透明度

  const seconds = duration/1000;
  if (!Number.isFinite(duration) || duration<300) return null;
  const raw = span.textContent;
  if(seconds<MIN_SECONDS) {
    const part=parts?.[index];
    if(!part) return null;
    const singleCjk=/^\s*[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]\s*$/u;
    // 单字慢唱和同一英文词的音节可以接力。空格、短促音节或休止隔开普通唱词。
    function slowPair(left,right,before,after) {
      if(!left || !right || Math.min(left.duration,right.duration)<300 || left.duration+right.duration<800) return false;
      const gap=right.at-left.at-left.duration;
      return gap>=0 && gap<=60 && (singleCjk.test(left.text) && singleCjk.test(right.text) ||
        /\p{Script=Latin}$/u.test(before) && /^\p{Script=Latin}/u.test(after));
    }
    if(!slowPair(parts[index-1],part,span.previousElementSibling?.textContent||'',raw) &&
       !slowPair(part,parts[index+1],raw,parts[index+1]?.text||'')) return null;
  }
  const text = raw.trim();
  if (!text || matchMedia('(prefers-reduced-motion:reduce)').matches) return null;

  const clusters = typeof Intl.Segmenter === 'function'
    ? Array.from(new Intl.Segmenter(undefined, {granularity:'grapheme'}).segment(text), item=>item.segment)
    : Array.from(text);

  // ============ 长音判定 ============
  // 英文按词计时，字母数量不代表演唱速度。其余唱词沿用每字时长。
  const latinWord = /^\p{Script=Latin}[\p{Script=Latin}\p{M}'’-]*[\p{P}]*$/u.test(text);
  if (seconds>=MIN_SECONDS && !latinWord && seconds/clusters.length < MIN_GLYPH_SECONDS) return null;
  const cjk = /[\u3400-\u4dbf\u4e00-\u9fff\u3040-\u30ff]/u.test(text);

  const run = document.createElement('span');
  run.className = 'hl-emphasis-run';
  // 中文沿用原句的换行机会。西文短词在空格处换行。
  if (!cjk && !/\s/u.test(text)) run.style.cssText = 'display:inline-block;max-width:100%;';
  const glyphs = clusters.map(cluster=>{
    const glyph = document.createElement('span');
    glyph.textContent = cluster;
    glyph.style.cssText = 'color:#ffffff59;-webkit-background-clip:text;background-clip:text;transform-origin:50% 80%;background-repeat:no-repeat;';
    glyph.style.backgroundImage = 'linear-gradient(90deg,white calc(var(--hl-front) - var(--hl-band)),transparent var(--hl-front))';
    if(cjk) glyph.style.position='relative';
    else glyph.style.display='inline-block';
    if (/\s/u.test(cluster)) glyph.style.whiteSpace='pre';
    run.append(glyph);
    return glyph;
  });
  const first = raw.indexOf(text);
  span.style.backgroundImage = 'none';
  span.replaceChildren(raw.slice(0,first),run,raw.slice(first+text.length));
  let fractions, lastProgress;
  const strength = [];
  const band = Math.min(1,3/glyphs.length);
  run.style.setProperty('--hl-band',(100*band)+'%');
  const hold = HOLD_SHARE*seconds;
  const scaleAmount = cjk ? 0 : SCALE;

  // 单位质量、临界阻尼的阶跃响应。时间来自播放位置，回拖无需重启定时器。
  function response(elapsed) {
    const t = RATE*Math.max(0,elapsed);
    return 1-(1+t)*Math.exp(-t);
  }

  function render(progress, release = 0) {
    // 每个字形显示整词渐变的一段。百分比取样可随字号和换行保留。
    if (!fractions && progress>0 && progress<1 && run.isConnected) {
      const widths = glyphs.map(glyph=>cjk ? glyph.getBoundingClientRect().width : parseFloat(getComputedStyle(glyph).width)||0);
      const total = widths.reduce((sum,w)=>sum+w,0);
      if (total>0) {
        fractions=widths.map(w=>w/total);
        let start=0;
        glyphs.forEach((glyph,i)=>{
          const fraction=fractions[i];
          if(fraction>0) {
            glyph.style.backgroundSize=(100/fraction)+'% 100%';
            glyph.style.backgroundPosition=(fraction<1?100*start/(1-fraction):0)+'% 0%';
          }
          start+=fraction;
        });
      }
    }
    if(lastProgress!==progress) {
      run.style.setProperty('--hl-front',(100*progress*(1+band)).toFixed(3)+'%');
      lastProgress=progress;
    }
    const fade=1-release*release*(3-2*release);
    let x=0;
    glyphs.forEach((glyph,index)=>{
      const fraction=fractions?.[index] ?? 1/glyphs.length;
      const elapsed=(progress-x)*seconds;
      x+=fraction;
      const amount=Math.round(1000*fade*response(elapsed)*(1-response(elapsed-hold-seconds*fraction/2)))/1000;
      if(strength[index]===amount) return;
      strength[index]=amount;
      const rise=(-LIFT*amount).toFixed(3)+'em';
      if(cjk) glyph.style.top=rise;
      else glyph.style.transform=amount
        ? 'translateY('+rise+') scale('+(1+scaleAmount*amount).toFixed(3)+')' : 'none';
      glyph.style.textShadow=amount
        ? '0 0 '+(GLOW_RADIUS*amount).toFixed(3)+'em rgba(255,255,255,'+(GLOW_ALPHA*amount).toFixed(3)+')' : '';
    });
  }
  render(0);
  return render;
}
