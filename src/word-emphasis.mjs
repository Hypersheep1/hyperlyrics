/**
 * [INPUT]: lyric-motion.mjs 传入当前行的原文片段、逐词时间和播放位置。
 * [OUTPUT]: createWordEmphasis 返回该行的填色函数。休止隔开唱段。
 * [POS]: 慢唱段保留一个文本节点。单调三次曲线按真实字宽穿过每个词界。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export function createWordEmphasis(layer, parts) {
  const reduced = matchMedia('(prefers-reduced-motion:reduce)').matches;
  const painters = [];

  function makeRun(segments, slow) {
    const span = document.createElement('span');
    span.className = slow ? 'hl-phrase' : 'hl-word';
    span.textContent = segments.map(part => part.text).join('');
    layer.append(span);
    const last = segments[segments.length - 1];
    const times = [...segments.map(part => part.at), last.at + Math.max(1,last.duration)];
    let positions, speeds, measuredWidth, lastTime;

    function measure(width) {
      const node = span.firstChild, range = document.createRange();
      const edges = [0];
      let offset = 0;
      for (const part of segments) {
        range.setStart(node,offset);
        offset += part.text.length;
        range.setEnd(node,offset);
        let advance = 0;
        for (const rect of range.getClientRects()) advance += rect.width;
        edges.push(edges[edges.length - 1] + advance);
      }
      const total = edges[edges.length - 1];
      if (!total) return false;
      const half = Math.min(.48,1.35 * parseFloat(getComputedStyle(span).fontSize) / total);
      positions = edges.map(x => x / total);
      positions[0] = -half;
      positions[positions.length - 1] = 1 + half;
      // 相邻两段共用调和平均斜率。起唱和收音速度为零，词界保持连续速度。
      speeds = positions.map((x,i) => {
        if (!i || i === positions.length - 1) return 0;
        const before = times[i] - times[i-1], after = times[i+1] - times[i];
        const left = (x - positions[i-1]) / before, right = (positions[i+1] - x) / after;
        if (left <= 0 || right <= 0) return 0;
        return 3*(before+after) / ((before+2*after)/left + (2*before+after)/right);
      });
      span.style.setProperty('--hl-feather',(half*100).toFixed(3)+'%');
      measuredWidth = width;
      return true;
    }

    let interval = 0;
    function paint(time,width) {
      const fill = time <= times[0] ? 'dim' : time >= times[times.length - 1] ? 'lit' : 'partial';
      if (span.dataset.fill !== fill) span.dataset.fill = fill;
      if (fill !== 'partial') { lastTime = undefined; return; }
      if (slow && (!positions || measuredWidth !== width)) {
        if (!measure(width)) return;
        lastTime = undefined;
      }
      if (time === lastTime) return;
      lastTime = time;
      while (interval > 0 && time < times[interval]) interval--;
      while (interval < segments.length - 1 && time >= times[interval+1]) interval++;
      const duration = times[interval+1] - times[interval];
      const t = (time - times[interval]) / duration;
      if (!slow) { span.style.setProperty('--lit',(t*100).toFixed(2)+'%'); return; }
      const u = 1-t, travel = t*t*(3-2*t);
      const x = positions[interval] + (positions[interval+1]-positions[interval])*travel
        + duration*t*u*(u*speeds[interval] - t*speeds[interval+1]);
      span.style.setProperty('--hl-front',(x*100).toFixed(3)+'%');
    }
    painters.push(paint);
  }

  // 慢速咬字的短空隙和轻微重叠沿用同一波前。休止和同时开唱的声部各自起步。
  for (let start=0; start<parts.length;) {
    let end=start+1;
    while (end<parts.length) {
      const prev=parts[end-1], next=parts[end], gap=next.at-prev.at-prev.duration;
      const articulation = Math.max(80,Math.min(240,.35*Math.min(prev.duration,next.duration)));
      if (Math.abs(gap)>articulation || next.at<=prev.at) break;
      end++;
    }
    const phrase=parts.slice(start,end);
    const slow=!reduced && phrase.some((part,i) => part.duration>=650 ||
      (i>0 && Math.min(part.duration,phrase[i-1].duration)>=300 && part.at+part.duration-phrase[i-1].at>=800));
    if (slow) makeRun(phrase,true);
    else for (const part of phrase) makeRun([part],false);
    start=end;
  }
  return (time,width) => { for (const paint of painters) paint(time,width); };
}
