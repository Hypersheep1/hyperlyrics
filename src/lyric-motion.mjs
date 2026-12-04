/**
 * [INPUT]: host.mjs 提供宿主适配表。网易云提供歌词、播放时钟、载入状态和 YRC 字词时间戳。word-emphasis.mjs 提供整行填色。
 * [OUTPUT]: installLyricMotion 挂载逐词填色与错峰抬升的歌词。前奏保留键盘入口。点击即定位，停滚 1.5 秒后自动跟随当前行。 向背景提供逐曲节拍所用的播放时钟。恢复播放时重设外推起点。暂停时容许滑块量化误差，主动拖动直接读取滑块。
 * [POS]: 播放页按帧绘制，歌词淡出后在暂停时跳过逐词绘制，离开后每半秒探测一次。逐词记录按原文与最近的原生行配对。希腊语两种小写 sigma 使用同一匹配键。播放时钟决定选中行。后备填色继承 dir，保留 Chromium 116 的裁剪前缀。仅排版时读取舞台高度。点击与双向回位共用弹簧曲线。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { createHostAdapter } from './host.mjs';

export function installLyricMotion(createWordEmphasis, host = createHostAdapter()) {
  if (location.protocol !== 'orpheus:' || document.getElementById('hl-motion-style')) return;
  if (!document.body) {
    document.addEventListener('DOMContentLoaded', ()=>installLyricMotion(createWordEmphasis, host), {once:true});
    return;
  }
  const sheet = document.createElement('style');
  sheet.id = 'hl-motion-style';
  sheet.textContent = `
    [data-hl-layout] {--hl-size:clamp(18px,min(5.12vh,9.2vw),72px);}
    [data-hl-layout] [class^="TrackDisplayContainer_"] {
      position:relative;display:grid;min-height:0;--hl-tab-gap:clamp(4px,1.2vh,12px);grid-template-columns:minmax(0,1fr) auto;
      grid-template-rows:auto minmax(0,1fr);align-items:center;row-gap:var(--hl-tab-gap);}
    [data-hl-layout] [class^="TrackDisplayContainer_"] > .area {
      grid-column:1/-1;grid-row:2;width:100%;height:100%;min-height:0;box-sizing:border-box;}
    [data-hl-layout] .hl-layout-select {grid-column:2;grid-row:1;justify-self:end;max-width:100%;}
    [data-hl-layout="portrait"] [class^="TrackDisplayContainer_"] {row-gap:2px;}
    [dir="rtl"] {--hl-fallback-angle:270deg;}
    [dir="ltr"] {--hl-fallback-angle:90deg;}
    [data-hl-layout] .hl-words {position:relative;display:block;pointer-events:none;color:#ffffff59;}
    [data-hl-layout] .hl-words > [data-fill="lit"] {color:white;}
    [data-hl-layout] .hl-phrase[data-fill="partial"]:not([data-drawn]) {
      color:transparent;background-image:linear-gradient(var(--hl-fallback-angle,90deg),white var(--hl-front),#ffffff59 var(--hl-front));-webkit-background-clip:text;background-clip:text;}
    [data-hl-layout] .hl-word[data-fill="partial"]:not([data-drawn]) {background:linear-gradient(var(--hl-fallback-angle,90deg),white var(--lit),transparent var(--lit));-webkit-background-clip:text;background-clip:text;}
    [data-hl-layout] .hl-words > [data-drawn] {color:transparent;}
    .hl-ink {position:absolute;display:block;white-space:pre;pointer-events:none;}
    :not([data-drawn]) > .hl-ink {display:none;}
    .hl-ink::before {content:attr(data-ink);display:block;color:#ffffff59;
      text-shadow:0 0 var(--hl-halo,0em) rgb(255 255 255 / var(--hl-glow,0));}
    [data-fill="lit"] > .hl-ink::before {color:white;}
    [data-fill="partial"] > .hl-ink::before {color:transparent;background-image:linear-gradient(90deg,white calc(var(--hl-front) - var(--hl-feather)),
      #ffffffe6 calc(var(--hl-front) - var(--hl-feather)/2),#ffffff73 calc(var(--hl-front) + var(--hl-feather)/2),
      #ffffff59 calc(var(--hl-front) + var(--hl-feather)));background-size:var(--hl-run-width) 100%;
      background-position:var(--hl-ink-offset) 0;background-repeat:no-repeat;-webkit-background-clip:text;background-clip:text;}
    [data-hl-layout] > .display:has(.hl-stage) {overflow:visible;}
    @property --hl-line-end {syntax:'<length>';inherits:true;initial-value:0px;}
    .hl-stage {--hl-line-end:clamp(14px,2.8vh,24px);--hl-bleed:calc(var(--hl-size)*.5);position:absolute;inset:0;inset-inline:calc(0px - var(--hl-bleed));overflow:hidden;color:white;font-size:var(--hl-size);
      --hl-fade-top:clamp(12px,calc(28vh - 108px),150px);
      -webkit-mask-image:linear-gradient(to bottom,transparent,rgba(0,0,0,.03) calc(var(--hl-fade-top)*.15),
        rgba(0,0,0,.16) calc(var(--hl-fade-top)*.32),rgba(0,0,0,.54) calc(var(--hl-fade-top)*.55),
        rgba(0,0,0,.9) calc(var(--hl-fade-top)*.8),black var(--hl-fade-top) 68%,rgba(0,0,0,.9) 74%,
        rgba(0,0,0,.54) 82%,rgba(0,0,0,.16) 90%,rgba(0,0,0,.03) 95%,transparent 98% 100%);}
    [data-hl-layout="wide"] .hl-stage {top:calc(-104px - var(--hl-tab-gap));bottom:-2vh;}
    [data-hl-layout="portrait"] .hl-stage {top:calc(-28px - 3vh);bottom:-2vh;--hl-fade-top:clamp(24px,7vh,60px);}
    [data-hl-layout] .area.lyric-mode:has(.hl-stage) {position:relative;}
    .area.lyric-mode:has(> .hl-stage > .hl-lines > .hl-line) > :is([class^="LyricDisplayInnerContainer_"],[class^="ScrollableLyricDisplayContainer_"]) {
      content-visibility:hidden;visibility:hidden;}
    .area.lyric-mode:has(> .hl-stage > .hl-lines > .hl-line) ul.lyric {visibility:hidden;}
    .hl-stage:has(> .hl-lines:empty) {display:none;}
    .hl-lines {position:relative;display:flow-root;}
    .hl-stage .hl-line {display:block;position:relative;width:100%;margin:0 0 .62em;padding:4px calc(8px + var(--hl-bleed));border:0;border-radius:10px;background:transparent;
      text-align:start;font:700 var(--hl-size)/1.21 system-ui,"PingFang SC",sans-serif!important;letter-spacing:normal;
      white-space:normal;color:white;cursor:pointer;transition:background-color .18s,transform var(--hl-follow,.52s cubic-bezier(.22,.76,.24,1)),opacity .4s;}
    @supports (transition-timing-function:linear(0,1)) {.hl-stage[data-advance] {--hl-follow:.8s linear(0,.048 4.17%,.157 8.33%,.293 12.5%,.422 16.67%,.605 20.83%,.708 25%,.789 29.17%,.857 33.33%,.925 41.67%,.98 50%,1 58.33%,1.007 64% 82%,1 100%);}}
    .hl-stage .hl-line.hl-offscreen {visibility:hidden;}
    /* 缩放期间冻结舞台向下继承的尺寸。行内不再引用视口单位，Blink 跳过整组歌词的样式重算。 */
    .hl-stage[data-live-resize] {--hl-size:var(--hl-wrap-font);--hl-line-end:var(--hl-wrap-end);}
    .hl-stage[data-live-resize] .hl-line {
      width:var(--hl-wrap-width);font-size:var(--hl-wrap-font)!important;--hl-bleed:calc(var(--hl-wrap-font)*.5);}
    .hl-stage[data-live-resize] .hl-line.hl-offscreen {content-visibility:hidden;contain-intrinsic-block-size:1.21em;}
    .hl-stage .hl-line::before {content:"";position:absolute;inset:-5px var(--hl-hover-right,var(--hl-bleed)) -5px var(--hl-hover-left,var(--hl-bleed));background:rgba(255,255,255,.12);
      border-radius:14px;opacity:0;pointer-events:none;transition:opacity .18s ease-out;}
    .hl-stage .hl-line:is(:hover,:focus-visible) {opacity:1!important;}
    .hl-stage .hl-line:is(:hover,:focus-visible)::before {opacity:1;}
    .hl-stage .hl-line p {transition:filter .28s ease,opacity .18s ease;}
    .hl-stage .hl-line[aria-current="false"] p {opacity:.58;filter:blur(var(--hl-defocus,0px));}
    .hl-stage[data-browsing] .hl-line[aria-current="false"] p {filter:none;opacity:1;}
    @media(hover:hover){.hl-stage:hover .hl-line[aria-current="false"] p {filter:none;opacity:1;}}
    .hl-stage .hl-line[aria-current="false"]:is(:hover,:focus-visible) p {filter:none;opacity:.5;}
    .hl-stage[data-browsing] .hl-line,.hl-stage[data-snap] .hl-line {
      transition-property:background-color,filter,opacity;transition-delay:0s!important;
    }
    .hl-stage[data-seek-motion] .hl-line {transition-property:opacity;transition-delay:0s!important;}
    .hl-stage[data-snap] .hl-line:not(:hover) p {transition:none;}
    .hl-line[aria-current="true"] > p:first-child:not(.hl-singing) {color:rgb(255 255 255 / calc(.35 + .65*var(--hl-entry,1)));transform:translateY(calc(-.063em*var(--hl-entry,0)));}
    [data-hl-layout="wide"] .hl-stage .hl-line {padding-right:calc(var(--hl-line-end) + var(--hl-bleed));}
    [data-hl-layout="portrait"] .hl-stage .hl-line {padding-inline-start:var(--hl-bleed);}
    .hl-line p {position:relative;margin:0;font:inherit;overflow-wrap:break-word;}
    .hl-line p+p {font-size:.62em;margin-top:.25em;opacity:.7;}
    @media(prefers-reduced-motion:reduce){.hl-stage .hl-line,.hl-stage .hl-line p{transition:none!important;}}
    @media(prefers-reduced-motion:reduce){[data-hl-layout]::before{animation:none;}[data-hl-layout] .lyric li.line{transition:none;}}
  `;
  document.head.append(sheet);
  const normalize = s => s.toLowerCase().replaceAll('ς','σ').replace(/[^\p{L}\p{N}\p{M}]/gu,'');
  const creditLabel=/^\s*(?:作[词詞曲]|[词詞]曲|[编編][曲词詞]|制作人?|制作团队|制作统筹|混音(?:工程师)?|母带(?:工程师)?|录音(?:工程师)?|监制|出品人|演唱|人声|vocal(?:s)?|lyrics(?:\s+by)?|written\s+by|compos(?:er|ed\s+by)|produc(?:er|ed\s+by)|arrang(?:er|ed\s+by)|mixed\s+by|mastered\s+by)\s*[:：]/i;
  let creditText=new Set(), timedLines=new Map();
  let track = '', controller, subscription, clockNode, store, clock = NaN, sample = 0, resumedAt = 0, running = false;
  let row, overlay, paintWords, lastCheck = -Infinity, pendingSeek;
  const isPlaying=state=>state?.playingState===2 && !state.isLoadingFirst && !state.restoreResource;
  function clearWords() {
    const paragraph=overlay?.parentElement;
    if(paragraph) {
      paragraph.classList.remove('hl-singing');
      paragraph.replaceChildren(overlay.textContent);
      geometryDirty=true;
    }
    overlay = null;
    paintWords = null;
  }
  async function changeTrack(id) {
    track = id;
    cancelReturn();
    manualUntil=0;
    clock = NaN;
    seekingRange = null;
    releaseSeek();
    controller?.abort();
    setActiveRow();
    timedLines.clear();
    creditText.clear();
    dirty=true;
    if (!/^\d+$/.test(id)) return;
    const request = controller = new AbortController();
    try {
      const response = await fetch('https://music.163.com/api/song/lyric/v1?id='+id+'&yv=-1&lv=-1',
        {credentials:'omit',signal:request.signal});
      const data = await response.json();
      if (controller !== request || request.signal.aborted) return;
      ({lines:timedLines,credits:creditText}=host.lyricTimings(data,normalize));
      dirty=true;
    } catch { /* 无逐词数据时沿用行级高亮。 */ }
  }
  function connect(node,footer) {
    subscription?.unsubscribe();
    subscription = store = null;
    clockNode = node;
    // 重建面板后保留同曲读数，等待新订阅推送。
    if (!node) return;
    for(let f=host.fiber(node);f;f=f.return) {
      const p=f.memoizedProps;
      const candidate=p?.store || p?.value?.store;
      if(candidate?.getState) store ||= candidate;
      for(let h=f.memoizedState;h;h=h.next) {
        for(const dep of h.memoizedState?.deps || []) {
          if(dep?.getState) store ||= dep;
          if (!subscription && dep?.source && typeof dep.subscribe==='function' && p?.lyricLines) {
            subscription=dep.subscribe(value=>{
              const seconds = Number(value?.current);
              if (value?.current == null || !Number.isFinite(seconds)) return;
              clock=seconds*1000;
              sample=performance.now();
              seekingRange=null;
              running=isPlaying(store?.getState().playing);
            });
          }
        }
      }
    }
    if(!store?.dispatch) store=host.storeOf(footer) || store;
  }
  function attachWords(paragraph,line) {
    const text=paragraph.textContent;
    let pos=0;
    const layer=document.createElement('span');
    layer.className='hl-words';
    const entries=[];
    const parts=line.parts.filter(part=>normalize(part.text));
    // 原文决定字形和断行。时间戳以外的标点、空格随前一个词一起着色。
    const chars=Array.from(text);
    const tail=line.parts[line.parts.length-1];
    for(const [i,part] of parts.entries()) {
      const target=normalize(part.text);
      const start=pos;
      let consumed='';
      while(pos<chars.length && consumed.length<target.length) consumed+=normalize(chars[pos++]);
      if(consumed!==target) return;
      if(i===parts.length-1) pos=chars.length;
      else while(pos<chars.length && !normalize(chars[pos]) && !/[（(“‘「『【]/u.test(chars[pos])) pos++;
      const next=parts[i+1]?.at ?? tail.at+tail.duration;
      entries.push({...part,restAfter:Math.max(0,next-part.at-part.duration),text:chars.slice(start,pos).join('')});
    }
    if(!entries.length) return;
    const paint=createWordEmphasis(layer,entries);
    paragraph.classList.add('hl-singing');
    paragraph.replaceChildren(layer);
    overlay=layer;
    geometryDirty=true;
    return paint;
  }
  function setActiveRow(active) {
    if(active===row && (!overlay || overlay.isConnected)) return;
    clearWords();
    row=active;
    const paragraph=active?.button.firstElementChild;
    if(paragraph && createWordEmphasis)
      paintWords=(active.match && attachWords(paragraph,active.match)) || createWordEmphasis(paragraph,[],active.time);
  }
  let stage, strip, returning, sourceList, entries=[], timeline=[], index=-2, width=0, height=0, dirty=true, observer, manualUntil=0, offset=0, anchor=0;
  let visible=new Set(), geometryDirty=false, resizeObserver, resizeTimer, pendingSize, wrapWidth=0,wrapHeight=0,wrapMode;
  const reducedMotion=matchMedia('(prefers-reduced-motion:reduce)');
  const seekMotions=new Map();
  const seekDuration=720;
  const browseIdleMs=1500;
  // 点击和浏览回位共用临界阻尼曲线。
  const springRate=.0115;
  const spring=Array.from({length:37},(_,i)=>{
    const t=springRate*seekDuration*i/36;
    return i===36 ? 1 : Number((1-(1+t)*Math.exp(-t)).toFixed(5));
  });
  const seekEasing='linear('+spring.join(',')+')';
  function stopSeekMotion() {
    for(const animation of seekMotions.values()) animation.cancel();
    seekMotions.clear();
    stage?.removeAttribute('data-seek-motion');
  }
  reducedMotion.addEventListener('change',event=>{
    clearWords();row=null;
    if(!event.matches) return;
    stopSeekMotion();
    if(returning) {cancelReturn();show(index,{snap:true});}
  });
  function animateSeek(button,from,to,delay,startTime) {
    if(Math.abs(from-to)<.5) return;
    const move=y=>'translateY('+y+'px)';
    const animation=button.animate([{transform:move(from)},{transform:move(to)}],
      {id:'hl-lyric-seek',duration:seekDuration,easing:seekEasing,delay,fill:'backwards'});
    if(startTime!=null) animation.startTime=startTime;
    seekMotions.set(button,animation);
    animation.onfinish=()=>{
      if(seekMotions.get(button)!==animation) return;
      seekMotions.delete(button);
      if(!seekMotions.size) stage?.removeAttribute('data-seek-motion');
    };
  }
  const center=entry=>entry.button.offsetTop+entry.button.offsetHeight/2;
  // ============ 滚轮回位 ============
  function cancelReturn(reveal=false) {
    if(!returning) return;
    const opacity=Number(stage.style.opacity || 1);
    returning=null;
    strip.style.removeProperty('transform');
    stage.style.removeProperty('opacity');
    if(reveal && opacity<1 && !reducedMotion.matches) {
      stage.animate([{opacity},{opacity:1}],{duration:140,easing:'ease-out'});
    }
  }
  function followCurrent(next,now) {
    manualUntil=0;
    const target=entries[Math.max(0,next)];
    if(target && !reducedMotion.matches && Math.abs(center(target)-offset)>.5)
      returning={mode:'slide',velocity:0,lastFrame:now};
    show(next,{snap:!returning});
  }
  function advanceReturn(now) {
    const motion=returning;
    if(!motion) return;
    if(motion.mode==='fade-out') {
      const opacity=motion.fromOpacity*Math.max(0,1-(now-motion.fadeStart)/150);
      stage.style.opacity=String(opacity);
      if(opacity===0) {
        // 整列完全透明的这一帧才换可见行。中间段落不经过视口。
        const remaining=motion.targetOffset-offset;
        offset=motion.targetOffset-Math.sign(remaining)*Math.min(height*.32,Math.abs(remaining)/2);
        motion.mode='fade-in';motion.lastFrame=motion.fadeStart=now;motion.velocity=0;
        show(index);return;
      }
    } else if(motion.mode==='fade-in') {
      const opacity=Math.min(1,(now-motion.fadeStart)/180);
      stage.style.opacity=String(opacity);
      if(opacity===1) motion.mode='slide';
    }
    // 临界阻尼弹簧保留速度。播放跨行时只更新目标，每帧只移动歌词列。
    const target=motion.mode==='fade-out'?motion.edgeOffset:motion.targetOffset;
    const dt=Math.max(0,Math.min(now-motion.lastFrame,48)),distance=offset-target;
    const rate=motion.velocity+springRate*distance,decay=Math.exp(-springRate*dt);
    offset=target+(distance+rate*dt)*decay;
    motion.velocity=(motion.velocity-springRate*rate*dt)*decay;
    motion.lastFrame=now;
    if(motion.mode==='slide' && Math.abs(offset-motion.targetOffset)<.4 && Math.abs(motion.velocity)<.01) {
      cancelReturn();show(index,{snap:true});return;
    }
    strip.style.transform='translateY('+(motion.baseOffset-offset)+'px)';
  }
  const metrics=document.createElement('canvas').getContext('2d');
  function fitHighlight(button) {
    if(!button || !metrics || !button.firstElementChild || stage?.hasAttribute('data-live-resize')) return;
    const bounds=button.getBoundingClientRect(),range=document.createRange();
    let left=Infinity,right=-Infinity,top=Infinity;
    function measure(node,start,text) {
      range.setStart(node,start);range.setEnd(node,start+text.length);
      const rects=range.getClientRects();
      // 一个词跨行时，逐字读取排版位置。保留连续西文字形的字距。
      if(rects.length>1 && Array.from(text).length>1) {
        for(const char of text) {measure(node,start,char);start+=char.length;}
        return;
      }
      const ink=metrics.measureText(text);
      for(const rect of rects) {
        if(!rect.width) continue;
        left=Math.min(left,rect.left-ink.actualBoundingBoxLeft);
        right=Math.max(right,rect.left+ink.actualBoundingBoxRight);
        top=Math.min(top,rect.top+ink.fontBoundingBoxAscent-ink.actualBoundingBoxAscent);
      }
    }
    for(const paragraph of button.children) {
      const font=getComputedStyle(paragraph);
      metrics.font=font.fontWeight+' '+font.fontSize+' '+font.fontFamily;
      const walker=document.createTreeWalker(paragraph,NodeFilter.SHOW_TEXT);
      for(let node=walker.nextNode();node;node=walker.nextNode()) {
        for(const match of node.data.matchAll(/\S+/gu)) measure(node,match.index,match[0]);
      }
    }
    if(!Number.isFinite(left)) return;
    const inset=Number.parseFloat(getComputedStyle(button,'::before').top);
    const gap=Math.max(0,top-bounds.top-inset);
    button.style.setProperty('--hl-hover-left',(left-bounds.left-gap)+'px');
    button.style.setProperty('--hl-hover-right',(bounds.right-right-gap)+'px');
  }
  function fitVisibleHighlight() {
    stage?.querySelectorAll('.hl-line:is(:hover,:focus-visible)').forEach(fitHighlight);
  }
  let inkRevision=0;
  document.fonts?.addEventListener('loadingdone',()=>{inkRevision++;geometryDirty=true;fitVisibleHighlight();});
  function resetStage() {
    observer?.disconnect();
    resizeObserver?.disconnect();
    clearTimeout(resizeTimer);
    pendingSize=null;
    stopSeekMotion();
    cancelReturn();
    stage?.remove();
    stage=strip=sourceList=null;
    entries=[];timeline=[];visible.clear();
    index=-2;
    releaseSeek();
    manualUntil=0;offset=0;
  }
  function releaseSeek() {
    const rail=pendingSeek?.rail;
    rail?.style.removeProperty('--hl-seek-progress');
    rail?.removeEventListener('pointerdown',releaseSeek,true);
    rail?.removeEventListener('input',releaseSeek,true);
    pendingSeek=null;
  }
  function seekLine(button) {
    const next=entries.findIndex(item=>item.button===button);
    const entry=entries[next];
    if(!entry) return;
    store=host.storeOf(button.closest('[data-hl-player]')?.querySelector('.page-footer .middle')) || store;
    if(!store?.dispatch) return;
    const state=store.getState().playing;
    const seconds=entry.time/1000;
    const start=Number(state.freeTrialInfo?.start)||0;
    const end=Number(state.freeTrialInfo?.end);
    if(!Number.isFinite(seconds) || seconds<start || (end>start && seconds>end)) return;
    const startTime=document.timeline.currentTime;
    const browsing=Boolean(manualUntil || returning);
    manualUntil=0;
    releaseSeek();
    const rail=range?.closest('.slider-vinyl');
    pendingSeek={time:entry.time,issued:performance.now(),rail,trackId:state.resourceTrackId,
      loading:Boolean(state.restoreResource || state.isLoadingFirst)};
    rail?.addEventListener('pointerdown',releaseSeek,true);
    rail?.addEventListener('input',releaseSeek,true);
    store.dispatch({type:host.seek,payload:{duration:seconds-start}});
    if(state.playingState!==2) store.dispatch({type:host.resume,payload:{triggerScene:'unknown'}});
    const duration=Number(range?.max)||Number(state.resourceDuration);
    if(rail && duration>0) rail.style.setProperty('--hl-seek-progress',Math.min(100,100*seconds/duration)+'%');
    updateTimes(seconds,duration);
    let seekFrom;
    if((next!==index || browsing) && !reducedMotion.matches && !stage.hasAttribute('data-live-resize')) {
      // 连点时读取当前屏上位置。新进入缓冲区的行沿用触点所在行的位移。
      const top=stage.getBoundingClientRect().top;
      seekFrom=new Map(Array.from(visible,entry=>[entry,entry.button.getBoundingClientRect().top-top]));
    }
    cancelReturn(true);
    setActiveRow(entry);
    show(next,{seekFrom,startTime});
    lastCheck=-Infinity;
  }
  function boundary(count,before) {
    let lo=0,hi=count;
    while(lo<hi) {
      const mid=(lo+hi)>>>1;
      if(before(mid)) lo=mid+1; else hi=mid;
    }
    return lo;
  }
  function stageRow(layout,time,now) {
    const list=layout?.querySelector(host.list);
    if(list!==sourceList || (list && !stage?.isConnected)) {
      resetStage();
      if(!list) return;
      sourceList=list;
      stage=document.createElement('div');
      stage.className='hl-stage';
      strip=document.createElement('div');
      strip.className='hl-lines';
      stage.append(strip);
      list.closest('.area').append(stage);
      let hidden=true;
      resizeObserver=new ResizeObserver(([size])=>{
        const w=Math.round(size.contentRect.width),h=Math.round(size.contentRect.height);
        // 播放页收起后舞台为 0×0。跳过这次排版，展开时尺寸未变，歌词原位出现。
        if(!w || !h) {hidden=true;pendingSize=null;return;}
        if(hidden) {inkRevision++;hidden=false;}
        if(stage && index!==-2 && (pendingSize || width!==w || height!==h)) {
          pendingSize={currentWidth:w,currentHeight:h,observed:true};
          settleSize();
        }
      });
      resizeObserver.observe(stage);
      let pressedButton;
      stage.onclick=event=>{
        const button=event.target.closest('.hl-line');
        const sentOnPress=event.detail>0 && button===pressedButton;
        pressedButton=null;
        if(!sentOnPress && event.detail<=1) seekLine(button);
      };
      stage.onpointerdown=event=>{
        const button=event.target.closest('.hl-line');
        pressedButton=null;
        if(!button || event.button!==0 || event.pointerType!=='mouse') return;
        // 鼠标按下即定位；触屏滚动和键盘保留按钮的点击语义。
        event.preventDefault();
        button.setPointerCapture(event.pointerId);
        pressedButton=button;
        seekLine(button);
        button.focus({preventScroll:true});
      };
      stage.onpointercancel=()=>{pressedButton=null;};
      observer=new MutationObserver(records=>{
        if(records.some(r=>r.type!=='attributes' || r.attributeName==='data-time')) dirty=true;
      });
      observer.observe(list,{childList:true,characterData:true,subtree:true,attributes:true,attributeFilter:['data-time']});
      stage.onwheel=e=>{
        if(!entries.length || !e.deltaY || e.ctrlKey) return;
        e.preventDefault();
        e.stopPropagation();
        const delta=e.deltaY*(e.deltaMode===1?18:e.deltaMode===2?stage.clientHeight:1);
        if(!manualUntil && !returning) {
          const touched=e.target.closest('.hl-line') || entries[Math.max(0,index)].button;
          offset=anchor+touched.offsetTop-(touched.getBoundingClientRect().top-stage.getBoundingClientRect().top);
        }
        cancelReturn(true);
        manualUntil=performance.now()+browseIdleMs;
        offset=Math.min(center(entries[entries.length-1]),Math.max(center(entries[0]),offset+delta));
        show(index);
      };
      stage.onkeydown=e=>{
        const at=entries.findIndex(entry=>entry.button===e.target);
        if(at<0) return;
        if(e.key==='Escape') {
          cancelReturn(true);
          manualUntil=0;
          show(index,{snap:true});
          entries[Math.max(index,0)]?.button.focus({preventScroll:true});
          return;
        }
        if(e.key!=='ArrowDown' && e.key!=='ArrowUp') return;
        e.preventDefault();
        const next=Math.min(entries.length-1,Math.max(0,at+(e.key==='ArrowDown'?1:-1)));
        cancelReturn(true);
        manualUntil=Infinity;
        offset=center(entries[next]);
        show(index);
        entries[next].button.focus({preventScroll:true});
      };
      stage.onfocusout=e=>{
        if(manualUntil===Infinity && !stage.contains(e.relatedTarget)) manualUntil=performance.now();
      };
      dirty=true;
    }
    if(!stage) return;
    if(dirty) {
      const rows=Array.from(list.querySelectorAll('li.line[data-time]'));
      function isCredit(native) {
        const text=native.querySelector('p')?.textContent||'';
        const key=normalize(text);
        return (creditLabel.test(text)||creditText.has(key)) && !timedLines.has(key);
      }
      let first=0,end=rows.length;
      while(first<end && isCredit(rows[first])) first++;
      while(end>first && isCredit(rows[end-1])) end--;
      const previous=entries;
      const byText=new Map(), matches=new Map();
      entries=rows.slice(first,end).map((native,i)=>{
        const text=Array.from(native.querySelectorAll('p'),para=>para.textContent);
        const stamp=native.dataset.time;
        let entry=previous[i];
        if(!entry || entry.button.dataset.time!==stamp ||
          entry.text.length!==text.length || text.some((line,j)=>line!==entry.text[j])) {
          const button=document.createElement('button');
          button.type='button';
          button.className='hl-line';
          button.dataset.time=stamp;
          button.onpointerenter=()=>fitHighlight(button);
          button.onfocus=()=>{if(!button.matches(':hover')) fitHighlight(button);};
          button.classList.add('hl-offscreen');
          button.tabIndex=-1;
          for(const line of text) {
            const p=document.createElement('p');p.textContent=line;button.append(p);
          }
          entry={button,text};
        }
        const key=normalize(text[0]||'');
        entry.nativeTime=Number(stamp)*1000;
        entry.native=native;
        if(timedLines.has(key) && Number.isFinite(entry.nativeTime)) {
          if(!byText.has(key)) byText.set(key,[]);
          byText.get(key).push(entry);
        }
        return entry;
      });
      // 每条逐词记录只归属同文最近的一行。缺失的副歌保留原生时标。
      for(const [key, candidates] of byText) for(const line of timedLines.get(key)) {
        const distance=entry=>Math.abs(entry.nativeTime-line.start);
        const nearest=candidates.reduce((a,b)=>distance(b)<distance(a)?b:a);
        if(distance(nearest)<=2000 && distance(nearest)<Math.abs(nearest.nativeTime-(matches.get(nearest)?.start??Infinity)))
          matches.set(nearest,line);
      }
      timeline=[];
      entries.forEach((entry,i)=>{
        const match=matches.get(entry);
        if(entry===row && entry.match!==match) row=null;
        entry.match=match;
        entry.time=match?.start??entry.nativeTime;
        if(Number.isFinite(entry.time)) timeline.push(i);
      });
      timeline.sort((a,b)=>entries[a].time-entries[b].time);
      if(previous.length!==entries.length || entries.some((entry,i)=>entry!==previous[i])) {
        for(let i=0;i<entries.length;i++) {
          const button=entries[i].button;
          const old=strip.children[i];
          if(!old) strip.append(button);
          else if(old!==button) old.replaceWith(button);
        }
        while(strip.children.length>entries.length) strip.lastElementChild.remove();
        index=-2;width=0;
      }
      dirty=false;
    }
    let next=Number.isFinite(time) ? timeline[boundary(timeline.length,i=>entries[timeline[i]].time<=time)-1]??-1
      : entries.findIndex(e=>e.native.classList.contains('current'));
    // 时钟与原生选中行都缺席时保持当前行，不回到首行。
    if(next<0 && index>=0 && !Number.isFinite(time)) next=index;
    // 收起时舞台无尺寸，等展开后按实际尺寸排版。
    const resume=manualUntil && now>=manualUntil;
    if((resume || geometryDirty || next!==index) && stage.clientHeight) {
      if(resume) followCurrent(next,now); else show(next);
    }
    return entries[next];
  }
  function settleSize() {
    clearTimeout(resizeTimer);
    resizeTimer=setTimeout(()=>{pendingSize=null;if(stage) show(index,{settled:true});},host.resizeDelay);
  }
  function show(next,{settled=false,snap=false,observed=false,currentWidth=stage.clientWidth,currentHeight=stage.clientHeight,seekFrom,startTime}={}) {
    const old=index;
    index=next;
    const resizing=width!==currentWidth || height!==currentHeight;
    width=currentWidth;
    height=currentHeight;
    if(returning && (resizing || settled || !entries.length)) cancelReturn();
    const layout=stage.closest('[data-hl-layout]');
    const wasResizing=stage.hasAttribute('data-live-resize');
    const interrupted=seekMotions.size>0;
    if(interrupted && (seekFrom || resizing || settled || manualUntil || old!==next)) stopSeekMotion();
    if(resizing && old!==-2 && !settled) {
      if(!observed) settleSize();
      // 拖动期间复用最近一次文字换行。跨布局或列宽发生可见变化时重新断行。
      const mode=layout?.dataset.hlLayout;
      if(wasResizing && !geometryDirty && !manualUntil && old===next && mode===wrapMode &&
        Math.abs(width-wrapWidth)<Math.min(48,wrapWidth*.08) &&
        Math.abs(height-wrapHeight)<Math.min(32,wrapHeight*.06)) return;
      wrapWidth=width;wrapHeight=height;wrapMode=mode;
      stage.style.setProperty('--hl-wrap-width',width+'px');
      // 冻结期间读到的是旧尺寸。重新断行时先解冻，读取当前视口下的字号与行尾留白。
      stage.removeAttribute('data-live-resize');
      const computed=getComputedStyle(stage);
      stage.style.setProperty('--hl-wrap-font',computed.fontSize);
      stage.style.setProperty('--hl-wrap-end',computed.getPropertyValue('--hl-line-end'));
      stage.setAttribute('data-live-resize','');
    } else if(settled) stage.removeAttribute('data-live-resize');
    const art=layout?.matches('[data-hl-layout="wide"]') && layout.querySelector(':scope > .hl-artwork');
    const stageTop=stage.getBoundingClientRect().top;
    anchor=layout?.matches('[data-hl-layout="portrait"]')
      ? layout.getBoundingClientRect().top+window.innerHeight*.328-stageTop : height*.337;
    if(art) {
      const rect=art.getBoundingClientRect();
      if(rect.height) anchor=rect.top+rect.height/2-stageTop;
    }
    // 浏览器负责整首歌词换行。只为视区和前后缓冲区设置动画与模糊。
    const lowerBound=top=>boundary(entries.length,i=>entries[i].button.offsetTop<top);
    // 拖动窗口期间，远处歌词仅保留一行高度。用浏览位置所在行维持滚轮锚点。
    const browsing=Boolean(manualUntil || returning);
    if(old!==next || browsing || seekFrom || snap || resizing || settled)
      stage.toggleAttribute('data-advance',old>=0 && next===old+1 && !browsing && !seekFrom && !pendingSeek && !resizing && !snap && !settled && store?.getState().playing?.playingState===2);
    const pivot=browsing ? entries[Math.max(0,lowerBound(offset)-1)] : null;
    const rowOffset=pivot ? offset-pivot.button.offsetTop : 0;
    const placeholderHeight=pivot && wasResizing && !visible.has(pivot) ? pivot.button.offsetHeight : 0;
    function align() {
      if(pivot) offset=pivot.button.offsetTop+(placeholderHeight?rowOffset*pivot.button.offsetHeight/placeholderHeight:rowOffset);
      else offset=entries.length ? center(entries[Math.max(0,next)]) : 0;
      return Math.round((anchor-offset)*devicePixelRatio)/devicePixelRatio;
    }
    const liveResize=stage.hasAttribute('data-live-resize');
    let y=align();
    let travel=0;
    if(returning) {
      returning.baseOffset=offset;
      returning.targetOffset=center(entries[Math.max(0,next)]);
      if(returning.mode!=='fade-out' && Math.abs(returning.targetOffset-offset)>height) {
        returning.mode='fade-out';returning.fadeStart=performance.now();
        returning.edgeOffset=offset+Math.sign(returning.targetOffset-offset)*height*.32;
        returning.fromOpacity=Number(stage.style.opacity || 1);
      }
      travel=(returning.mode==='fade-out'?returning.edgeOffset:returning.targetOffset)-offset;
      strip.style.removeProperty('transform');
    }
    // 近处回位同时保留起点和终点的可见行。
    const start=Math.max(0,lowerBound(-y+Math.min(0,travel)-height*.65)-1);
    const end=Math.min(entries.length,lowerBound(height*1.65-y+Math.max(0,travel))+1);
    const visibleNow=new Set(entries.slice(start,end));
    let rangeChanged=false;
    for(const entry of visible) if(!visibleNow.has(entry)) {
      entry.button.classList.add('hl-offscreen');
      rangeChanged=true;
    }
    for(const entry of visibleNow) if(!visible.has(entry)) {
      entry.button.classList.remove('hl-offscreen');
      rangeChanged=true;
    }
    if(liveResize && rangeChanged) y=align();
    const tops=Array.from(visibleNow,entry=>entry.button.offsetTop);
    const centers=Array.from(visibleNow,(entry,i)=>tops[i]+entry.button.offsetHeight/2+y);
    geometryDirty=false;
    stage.toggleAttribute('data-browsing',browsing);
    const animate=seekFrom && !liveResize && !resizing && old!==-2;
    stage.toggleAttribute('data-snap',snap || settled || liveResize || resizing || old===-2 || (!animate && !browsing && Math.abs(old-next)>2));
    let origin,lead,direction;
    if(animate) {
      stage.setAttribute('data-seek-motion','');
      const target=entries[next];
      direction=Math.sign(next-old);
      origin=seekFrom.has(target)?seekFrom.get(target)-tops[next-start]:y+direction*height*.65;
      direction=Math.sign(origin-y) || direction;
      lead=next-direction*Math.min(interrupted?1:3,Math.abs(next-old));
    }
    for(const entry of visible) if(!visibleNow.has(entry) && entry.button.tabIndex===0) {
      entry.button.tabIndex=-1;
      entry.button.setAttribute('aria-current','false');
    }
    for(let i=start;i<end;i++){
      const entry=entries[i],button=entry.button;
      const distance=Math.abs(i-next);
      button.style.transitionProperty=visible.has(entry)?'':'none';
      button.style.transitionDelay=Math.min(distance*26,104)+'ms';
      button.style.transform='translateY('+y+'px)';
      if(animate) {
        const from=seekFrom.has(entry)?seekFrom.get(entry)-tops[i-start]:origin;
        const delta=Math.max(-height,Math.min(height,from-y));
        const delay=Math.max(0,Math.min(4,(i-lead)*direction-1))*50;
        animateSeek(button,y+delta,y,delay,startTime);
      }
      const active=i===next;
      if(button.getAttribute('aria-current')!==String(active)) button.setAttribute('aria-current',String(active));
      const tabIndex=i===(next<0?start:next)?0:-1;
      if(button.tabIndex!==tabIndex) button.tabIndex=tabIndex;
      button.style.opacity=distance?'0.44':'1';
      const rowY=centers[i-start];
      const edgeDistance=Math.min(rowY,height-rowY)/Math.max(1,height*.25);
      const edge=Math.max(0,Math.min(1,1-edgeDistance));
      const blur=Math.min(.15,.04+.022*distance+(i<next?.015:0))+.17*edge*edge*(3-2*edge);
      button.style.setProperty('--hl-defocus',distance?blur.toFixed(3)+'em':'0px');
    }
    visible=visibleNow;
    if(animate && !seekMotions.size) stage.removeAttribute('data-seek-motion');
    if(settled) fitVisibleHighlight();
  }
  function updateTimes(seconds,duration) {
    const slider=range?.closest('.slider-vinyl');
    if(!slider) return;
    const elapsed=Math.floor(Number.isFinite(seconds)?seconds:Number(range?.value));
    const total=Math.floor(Number(duration)||Number(range?.max));
    if(!Number.isFinite(elapsed)||!Number.isFinite(total)) return;
    const format=n=>Math.floor(n/60)+':'+String(n%60).padStart(2,'0');
    const a=format(Math.max(0,elapsed)),b='−'+format(Math.max(0,total-elapsed));
    if(slider.dataset.hlElapsed!==a) slider.dataset.hlElapsed=a;
    if(slider.dataset.hlRemaining!==b) slider.dataset.hlRemaining=b;
  }
  let range, seekingRange, lastConnect=-Infinity;
  document.addEventListener('input',event=>{if(event.target===range) seekingRange=range;},true);
  function waitForAudio(request,state,now) {
    if(!request.loading) return false;
    if(now-request.issued>10000) {request.loading=false;return false;}
    if(state.restoreResource || state.isLoadingFirst) return true;
    const queued=Number(state.loadingSeekDuration);
    const actual=queued>0 ? queued*1000 : sample>=request.issued ? clock : NaN;
    if(!Number.isFinite(actual)) return true;
    // 新会话先恢复旧定位。只在引擎取得的时间与最后一次点击不符时补交。
    const start=Number(state.freeTrialInfo?.start)||0,end=Number(state.freeTrialInfo?.end);
    const target=request.time-start*1000;
    if(target<0 || (end>start && request.time>end*1000)) {releaseSeek();return false;}
    const advance=queued>0 ? 0 : (now-request.issued)*(state.playingSpeed||1);
    request.loading=false;
    request.issued=now;
    if(actual<target-80 || actual>target+advance+150) {
      store.dispatch({type:host.seek,payload:{duration:target/1000}});
    }
    return true;
  }
  function mediaPosition(now,state) {
    const playing=isPlaying(state);
    if(playing && !running) resumedAt=performance.now();
    running=playing;
    const advance=running?Math.max(0,Math.min(now-Math.max(sample,resumedAt),1000))*(state.playingSpeed||1):0;
    const position=clock+advance+(state?.freeTrialInfo?.start||0)*1000, slider=range?.valueAsNumber*1000;
    if(!Number.isFinite(slider)) return position;
    if(range===seekingRange || range.closest(host.rail)?.classList.contains('dragging')) return slider;
    const tolerance=running?1250:Math.max(180,(Number(range.step||1)||0)*1000);
    if(Math.abs(position-slider)<=tolerance) return position;
    return running && range.__hlPlayhead ? range.__hlPlayhead(state.resourceTrackId)*1000 : slider;
  }
  function positionAt(now,state) {
    return pendingSeek && state && pendingSeek.trackId===state.resourceTrackId ? pendingSeek.time : mediaPosition(now,state);
  }
  function settleSeek(now,state) {
    const request=pendingSeek;
    if(!request) return;
    if(!state || request.trackId!==state.resourceTrackId) {releaseSeek();return;}
    if(waitForAudio(request,state,now) || !pendingSeek) return;
    const elapsed=now-request.issued, position=mediaPosition(now,state);
    const max=request.time+Math.max(0,elapsed)*(state.playingSpeed||1)+200;
    if(elapsed>=2000 || (position>=request.time && position<=max)) releaseSeek();
  }
  // 背景复用同一份播放时钟。逐行歌词及播放列表也可从页脚取得 store 与 range。
  window.__hlBeatClock = now => {
    const snapshot = store?.getState(), playing = snapshot?.playing;
    if (!playing) return;
    const id = String(playing.resourceTrackId || '');
    const fromRange = !Number.isFinite(clock);
    const step = Number(range?.step) || Number(range?.max) / 1000;
    return { track:id, position:fromRange ? range?.valueAsNumber * 1000 : positionAt(now,playing),
      rangeStep:fromRange && step > 0 ? step * 1000 : 0, speed:playing.playingSpeed || 1,
      playing:isPlaying(playing),
      feature:snapshot.playingList?.resourcedownBeat?.[id] };
  };
  let layout, idleTimer, hiddenStage, shown=true;
  const viewport=new ResizeObserver(([entry])=>{
    if(entry.target!==layout) return;
    shown=entry.contentRect.width>0 && entry.contentRect.height>0;
    if(shown && idleTimer) wake();
  });
  function wake() {
    clearTimeout(idleTimer);idleTimer=0;
    requestAnimationFrame(frame);
  }
  new MutationObserver(()=>{hiddenStage=null;if(idleTimer) wake();})
    .observe(document.body,{subtree:true,attributes:true,attributeFilter:['data-hl-layout','data-hl-view']});
  function frame(now) {
    if(pendingSize && stage) {const size=pendingSize;pendingSize=null;show(index,size);}
    const inspect=now-lastCheck>=32 || (lastCheck<manualUntil && now>=manualUntil);
    if(inspect) {
      lastCheck=now;
      const layouts=document.querySelectorAll('[data-hl-layout]');
      const next=layouts.length<2?layouts[0]:Array.from(layouts).reverse().find(el=>el.clientWidth && el.clientHeight);
      if(next!==layout) {
        viewport.disconnect();
        layout=next;shown=true;
        if(layout) viewport.observe(layout);
      }
      if(layout && !shown) {idleTimer=setTimeout(wake,500);return;}
      const panel=layout?.querySelector(host.panel) || layout?.querySelector(host.list);
      const footer=layout?.closest(host.page)?.querySelector('.page-footer');
      const source=panel || footer?.querySelector('.middle');
      if(source!==clockNode || (source && (!store || (panel && !subscription)) && now-lastConnect>=1000)) {
        lastConnect=now;
        connect(source,footer?.querySelector('.middle'));
      }
      range=footer?.querySelector(host.rail+' input[type="range"]');
    }
    const playing=store?.getState?.().playing;
    if(inspect && String(playing?.resourceTrackId||'')!==track) changeTrack(String(playing?.resourceTrackId||''));
    settleSeek(now,playing);
    const time=positionAt(now,playing);
    if(inspect) {
      updateTimes(time/1000,playing?.resourceDuration);
      setActiveRow(stageRow(layout,time,now));
      layout?.toggleAttribute('data-hl-playing',playing?.playingState===2);
    }
    if(!layout) {idleTimer=setTimeout(wake,500);return;}
    advanceReturn(now);
    if(inspect && hiddenStage!==stage && stage?.closest('[data-hl-view]:not([data-hl-view="lyrics"])') && getComputedStyle(stage).visibility==='hidden') hiddenStage=stage;
    if(Number.isFinite(time) && paintWords && (stage!==hiddenStage || playing?.playingState===2)) {
      const frozen=stage?.hasAttribute('data-live-resize');
      paintWords(time,frozen?wrapWidth:width,frozen?wrapHeight:height,inkRevision);
    }
    requestAnimationFrame(frame);
  }
  requestAnimationFrame(frame);
}
