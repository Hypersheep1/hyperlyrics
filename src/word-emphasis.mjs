/**
 * [INPUT]: lyric-motion.mjs 传入原文片段、逐词时标和播放位置。仅有行时标时传入行起点。
 * [OUTPUT]: createWordEmphasis 返回当前行的填色与字形绘制函数。
 * [POS]: 原文决定换行和字距。连续波前决定颜色，独立的起落曲线决定字形姿态。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export function createWordEmphasis(layer, parts, lineStart) {
  const reduced=matchMedia('(prefers-reduced-motion:reduce)').matches;
  const clamp=x=>Math.max(0,Math.min(1,x));
  function ease(x) { const t=clamp(x); return t*t*(3-2*t); }
  if(!parts.length) {
    // 只有行时标时，整行按真实起点渐亮。暂停、恢复和回拖使用同一个时间。
    let previous;
    return time=>{
      const entry=reduced ? 1 : ease((time-lineStart)/180);
      if(previous===entry) return;
      previous=entry;
      layer.style.setProperty('--hl-entry',entry.toFixed(3));
    };
  }
  const segmenter=!reduced && typeof Intl.Segmenter==='function' && new Intl.Segmenter();
  const runs=[];

  // 录屏长音在前段展开，最后的元音或尾字留出收音时间。
  function colorPhase(i,n,stretch) {
    const reference=[.035,.145,.266,.370,.645];
    const u=i/(n-1)*4,k=Math.min(3,Math.floor(u));
    const held=reference[k]+(reference[k+1]-reference[k])*(u-k);
    const regular=(i+.4)/n+Math.min(.07,.39/n)*(.42+.58*i/(n-1));
    return regular+(held-regular)*stretch;
  }
  function makeRun(segments,slow) {
    const span=document.createElement('span');
    span.className=slow?'hl-phrase':'hl-word';
    span.textContent=segments.map(p=>p.text).join('');
    layer.append(span);
    const start=segments[0].at,last=segments[segments.length-1],end=last.at+Math.max(1,last.duration);
    if(reduced) return {paint(time){
      const fill=time<=start?'dim':time>=end?'lit':'partial';
      if(span.dataset.fill!==fill) span.dataset.fill=fill;
      if(fill==='partial') span.style.setProperty('--lit',((time-start)/(end-start)*100).toFixed(2)+'%');
    }};
    let offset=0;
    const words=segments.map((part,index)=>{
      // 连写文字保留整词塑形。其余文字按字素切分，组合符和表情始终一起移动。
      const joined=/[^\p{Script=Latin}\p{Script=Cyrillic}\p{Script=Greek}\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{N}\p{M}\p{P}\p{Z}\p{S}]/u.test(part.text);
      const pieces=joined ? part.text.match(/\s+|\S+/gu) : segmenter ?
        Array.from(segmenter.segment(part.text),v=>v.segment) : Array.from(part.text);
      const glyphs=pieces.map(text=>{
        const begin=offset;
        offset+=text.length;
        return {text,begin,end:offset};
      });
      const duration=(segments[index+1]?.at ?? end)-part.at;
      const letters=glyphs.filter(g=>g.text.trim());
      const sustained=duration>=650 && letters.length>1 && duration/letters.length>=125;
      const stretch=ease((duration-1050)/2300);
      letters.forEach((g,i)=>{
        const s=letters.length>1?i/(letters.length-1):0;
        const phase=sustained ? colorPhase(i,letters.length,stretch) : .78*(i+.3)/letters.length;
        g.litAt=part.at+duration*phase;
        const delay=.86*s+(s*(.42+.16*s)-.86*s)*stretch;
        g.liftAt=part.at+(sustained?duration*delay:0);
      });
      const rest=part.restAfter ?? Math.max(0,(segments[index+1]?.at ?? end)-part.at-part.duration);
      const accent=duration>=2350 || (duration>=800 && rest>=450);
      const growth=accent ? .10+.065*ease((duration/Math.max(1,letters.length)-180)/470) : 0;
      return {at:part.at,duration,glyphs,letters,sustained,growth};
    });
    const finish=Math.max(end,...words.flatMap(w=>w.letters.map(g=>g.liftAt+w.duration*.82)));
    let times=[],positions=[],speeds=[],interval=0,previous;

    function measure(box,font,leading) {
      const range=document.createRange(),node=span.firstChild,placements=[];
      let total=0,complete=true;
      for(const word of words) {
        word.left=total;
        for(const g of word.glyphs) {
          range.setStart(node,g.begin);range.setEnd(node,g.end);
          const rects=[...range.getClientRects()];
          g.left=total;
          for(const r of rects) total+=r.width;
          g.width=total-g.left;
          if(!g.text.trim()) continue;
          const r=rects[0];
          if(!r || rects.length!==1 || !r.width) {complete=false;continue;}
          g.x=r.left-box.left;g.y=r.top-box.top+(r.height-leading)/2;
          placements.push(g);
        }
        word.right=total;
      }
      if(!total || !complete) return ()=>{
        speeds=[];previous=undefined;
        delete span.dataset.drawn;
      };
      const cjk=/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u.test(node.data);
      const feather=Math.min(total*.48,font*(cjk ? .9 : .24));
      times=[];positions=[];interval=0;previous=undefined;
      function knot(t,x) {
        if(times.length && t<=times[times.length-1]) return;
        times.push(t);positions.push(x/total);
      }
      for(const w of words) {
        knot(w.at,w===words[0]?-feather:w.left);
        if(!w.sustained) continue;
        const half=Math.min(48,.25*w.duration/w.letters.length);
        for(const g of w.letters) {
          knot(g.litAt-half,g.left+.12*g.width);
          knot(g.litAt+half,g.left+.88*g.width);
        }
        if(w===words[words.length-1]) knot(Math.min(end,w.letters.at(-1).litAt+half+115),total+feather);
      }
      knot(end,total+feather);
      // 单调三次插值在相邻时标共用切线。换词和跨字时保持连续速度。
      speeds=positions.map((x,i)=>{
        if(!i || i===positions.length-1) return 0;
        const a=times[i]-times[i-1],b=times[i+1]-times[i];
        const left=(x-positions[i-1])/a,right=(positions[i+1]-x)/b;
        return left>0 && right>0 ? 3*(a+b)/((a+2*b)/left+(2*a+b)/right) : 0;
      });
      return ()=>{
        span.style.setProperty('--hl-run-width',total+'px');
        span.style.setProperty('--hl-feather',(feather/total*100)+'%');
        for(const g of placements) {
          if(!g.ink) {
            g.ink=document.createElement('span');g.ink.className='hl-ink';
            g.ink.setAttribute('aria-hidden','true');g.ink.dataset.ink=g.text;
            span.append(g.ink);
          }
          g.ink.style.left=g.x+'px';g.ink.style.top=g.y+'px';
          g.ink.style.setProperty('--hl-ink-offset',-g.left+'px');
        }
        for(const w of words) {
          const lines=new Map();
          for(const g of w.letters) {
            g.line=Math.round(g.y/leading);
            const run=lines.get(g.line);
            if(run) {run.left=Math.min(run.left,g.x);run.right=Math.max(run.right,g.x+g.width);}
            else lines.set(g.line,{left:g.x,right:g.x+g.width});
          }
          for(const g of w.letters) {
            // 词首和词尾轻轻向外展开。实际换行后的两个片段各自保留中心。
            const line=lines.get(g.line),center=(line.left+line.right)/2;
            const pivot=g.width/2+.45*(center-g.x-g.width/2);
            g.ink.style.transformOrigin=pivot+'px 50%';
          }
        }
        span.dataset.drawn='';
      };
    }

    function paint(time) {
      const fill=time<=start?'dim':time>=end?'lit':'partial';
      if(span.dataset.fill!==fill) span.dataset.fill=fill;
      time=Math.max(start,Math.min(time,finish));
      if(previous===time) return;
      previous=time;
      if(!speeds.length) {
        if(fill==='partial') {
          const value=((time-start)/(end-start)*100)+'%';
          span.style.setProperty('--hl-front',value);span.style.setProperty('--lit',value);
        }
        return;
      }
      if(fill==='partial') {
        while(interval>0 && time<times[interval]) interval--;
        while(interval<times.length-2 && time>=times[interval+1]) interval++;
        const dt=times[interval+1]-times[interval],t=clamp((time-times[interval])/dt),u=1-t;
        const x=positions[interval]+(positions[interval+1]-positions[interval])*ease(t)
          +dt*t*u*(u*speeds[interval]-t*speeds[interval+1]);
        span.style.setProperty('--hl-front',(x*100).toFixed(3)+'%');
      }
      for(const w of words) for(const g of w.letters) {
        const age=(time-g.liftAt)/w.duration;
        const swell=w.growth ? ease(age/.40)*(1-ease((age-.43)/.39)) : 0;
        const lifted=ease((time-g.litAt)/Math.min(165,w.duration*.45));
        if(g.lift===lifted && g.swell===swell) continue;
        g.lift=lifted;g.swell=swell;
        const y=-(.063*lifted+.016*swell),scale=1+w.growth*swell;
        const transform='translateY('+y.toFixed(4)+'em) scale('+scale.toFixed(4)+')';
        if(g.pose===transform) continue;
        g.pose=transform;
        g.ink.style.transform=transform;
        g.ink.style.setProperty('--hl-halo',(swell*.19).toFixed(3)+'em');
        g.ink.style.setProperty('--hl-glow',(swell*lifted*.205).toFixed(3));
      }
    }
    return {measure,paint};
  }

  for(let start=0;start<parts.length;) {
    let end=start+1;
    while(end<parts.length) {
      const prev=parts[end-1],next=parts[end],gap=next.at-prev.at-prev.duration;
      const articulation=Math.max(80,Math.min(240,.35*Math.min(prev.duration,next.duration)));
      if(Math.abs(gap)>articulation || next.at<=prev.at) break;
      end++;
    }
    const phrase=parts.slice(start,end);
    const slow=!reduced && phrase.some((p,i)=>p.duration>=650 ||
      (i>0 && Math.min(p.duration,phrase[i-1].duration)>=300 && p.at+p.duration-phrase[i-1].at>=800));
    if(slow) runs.push(makeRun(phrase,true));
    else for(const part of phrase) runs.push(makeRun([part],false));
    start=end;
  }
  let measuredWidth,measuredHeight,measuredFonts;
  return (time,width,height,fonts)=>{
    if(!reduced && (width!==measuredWidth || height!==measuredHeight || fonts!==measuredFonts)) {
      const box=layer.getBoundingClientRect();
      measuredWidth=width;measuredHeight=height;measuredFonts=fonts;
      if(box.width && box.height) {
        const style=getComputedStyle(layer),font=parseFloat(style.fontSize),leading=parseFloat(style.lineHeight)||font*1.2;
        const placements=runs.map(run=>run.measure(box,font,leading));
        for(const place of placements) place();
      }
    }
    for(const run of runs) run.paint(time);
  };
}
