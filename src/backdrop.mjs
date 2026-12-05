/**
 * [INPUT]: host.mjs 提供封面选择器及缩放停稳时长。播放布局提供原生封面、可见尺寸和歌曲页实际覆盖范围。page-modules.mjs 传入 beat-tap.mjs 的 createBeatTap。
 * [OUTPUT]: installBackdrop 用 WebGL 绘制封面网格渐变。每拍全屏同相轻微起伏，只移动色网格的采样坐标。拖窗时拉伸上一帧，停稳后重设分辨率并刷新封面。封面缺失、解码或取色失败、GPU 失效时显示原生背景，恢复后重绘。
 * [POS]: page-modules.mjs 生成此函数的注入调用。歌词与控件位于画布前方。画布隐藏、冻结或等待重试时释放节拍订阅。帧异常经注入的 report 上报后间隔半秒重试。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import { createHostAdapter } from './host.mjs';

export function installBackdrop(createBeatTap, host = createHostAdapter(), report = console.error) {
  if (location.protocol !== 'orpheus:' || document.getElementById('hl-backdrop-style')) return;
  if (!document.body) {
    document.addEventListener('DOMContentLoaded', () => installBackdrop(createBeatTap, host, report), {once:true});
    return;
  }
  // ============ 参数 ============
  const GRID = 4;            // 网格控制点 4×4，与 SwiftUI MeshGradient 的常用密度一致。
  const SCALE = .35;         // 画布分辨率相对 CSS 像素。色场平滑，低分辨率经 CSS 放大即可。
  const FADE = 650;          // 换歌交叉淡变，毫秒。
  const FRAME_MS = 1000 / 30;
  const RETRY_MS = 500;
  const SHAKE = .010;        // 每拍起伏的幅度，相对画面短边。约等于乒乓球落在膜上，几乎察觉不到；调大则起伏更明显。
  const selector = '[data-hl-layout]';
  const coverSelector = host.cover;
  const style = document.createElement('style');
  style.id = 'hl-backdrop-style';
  style.textContent = `
    .hl-backdrop { display:none; }
    [data-hl-layout] > .hl-backdrop:not([hidden]) { display:block;position:absolute;inset:0;
      width:100%;height:100%;z-index:-1;pointer-events:none; }
    [data-hl-player][data-hl-painted][data-hl-covered][data-hl-scene="song"] {will-change:auto;}
    [data-hl-player][data-hl-painted][data-hl-covered][data-hl-scene="song"] [class^="CoverBackgroundContainer_"] {background:none!important;}
    [data-hl-player][data-hl-painted][data-hl-covered][data-hl-scene="song"] [class^="CoverBackgroundContainer_"] > .mask {display:none;}
  `;
  document.head.append(style);
  const reduced = matchMedia('(prefers-reduced-motion:reduce)');
  const beats = createBeatTap();
  const views = new Map();
  let listeners = 0;

  // ============ 着色器 ============
  // 两层值噪声做不规则域扭曲，再按平滑插值读取 4×4 色网格。每一拍背景像落上一颗乒乓球的膜：约 42 毫秒沉到最低，回弹后 0.62 秒内停稳。
  // 全屏同相起伏，不按半径延迟：延迟会让动作晚于鼓点，并向外扩散成水波。
  const vertex = `attribute vec2 p;varying vec2 v;void main(){v=p*.5+.5;gl_Position=vec4(p,0.,1.);}`;
  const fragment = `precision mediump float;
    varying vec2 v;
    uniform sampler2D prev,next;
    uniform float mixing,time,aspect;
    uniform vec2 waves[4];
    float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
    float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
      return mix(mix(hash(i),hash(i+vec2(1.,0.)),f.x),mix(hash(i+vec2(0.,1.)),hash(i+vec2(1.,1.)),f.x),f.y)*2.-1.;}
    vec3 mesh(sampler2D t,vec2 uv){
      vec2 c=clamp(uv,0.,1.)*${GRID-1}.,i=min(floor(c),vec2(${GRID-2}.)),f=c-i;
      f=f*f*(3.-2.*f);
      return texture2D(t,(i+f+.5)/${GRID}.).rgb;}
    float shake(){
      float value=0.;
      for(int i=0;i<4;i++){
        float age=waves[i].x;
        if(waves[i].y>0. && age>0. && age<.62)
          value+=waves[i].y*sin(31.*age)*exp(-8.*age);
      }
      return value;
    }
    void main(){
      vec2 uv=vec2(v.x,1.-v.y),sampleUV=uv;
      if(waves[0].y>0.){
        // 膜面形状取 (sin πx·sin πy)²：中心最深，四边坡度为零，边缘色块不进出画面，全屏明度保持稳定。
        // 采样点沿膜面坡度径向移动，没有旋转分量：下沉时色块向中心收拢，回弹时向外舒展。
        const float pi=3.14159265;
        float s=sin(pi*uv.x)*sin(pi*uv.y);
        vec2 slope=2.*pi*s*vec2(cos(pi*uv.x)*sin(pi*uv.y),sin(pi*uv.x)*cos(pi*uv.y));
        sampleUV-=${SHAKE.toFixed(3)}*min(aspect,1./aspect)*shake()*slope;
      }
      vec2 p=sampleUV*vec2(aspect,1.);
      vec2 q=vec2(noise(p*1.25+vec2(time*.34,-time*.26)),noise(p*1.25+vec2(5.2-time*.29,1.3+time*.31)));
      vec2 r=vec2(noise(p*2.2+q*1.7+vec2(time*.17,1.7)),noise(p*2.2+q*1.7+vec2(8.3,-time*.19)));
      vec2 w=sampleUV+.2*r;
      vec3 col=mix(mesh(prev,w),mesh(next,w),mixing);
      col=mix(vec3(dot(col,vec3(.299,.587,.114))),col,1.18);
      float y=uv.y;
      float shade=y<.3?mix(.62,.48,y/.3):y<.64?mix(.48,.57,(y-.3)/.34):mix(.57,.74,(y-.64)/.36);
      col=mix(col,vec3(.047,.031,.027)*smoothstep(.64,1.,y),shade*.86);
      col+=(hash(gl_FragCoord.xy)-.5)/255.;
      gl_FragColor=vec4(col,1.);}`;

  function surface(width, height) {
    const element = document.createElement('canvas');
    element.width = width;
    element.height = height;
    return element;
  }
  // 封面缩成 4×4 色网格。压缩明暗跨度时补回色度，保留弱光封面的色相。
  const sampler = surface(GRID,GRID).getContext('2d',{willReadFrequently:true});
  if (!sampler) return;
  function sampleCover(image) {
    try {
      sampler.imageSmoothingQuality = 'high';
      sampler.filter = 'contrast(.8) saturate(1.25)';
      sampler.clearRect(0,0,GRID,GRID);
      sampler.drawImage(image,0,0,GRID,GRID);
      return sampler.getImageData(0,0,GRID,GRID);
    } catch {
      // 跨域封面会污染整个采样画布。重置后下一张同源封面仍能取色。
      sampler.canvas.width = GRID;
      return null;
    }
  }

  function createRenderer(canvas) {
    const gl = canvas.getContext('webgl',{alpha:false,antialias:false,depth:false,premultipliedAlpha:false,powerPreference:'low-power'});
    if (!gl) return null;
    function shader(type, text) {
      const s = gl.createShader(type);
      gl.shaderSource(s,text);
      gl.compileShader(s);
      return s;
    }
    const program = gl.createProgram();
    gl.attachShader(program,shader(gl.VERTEX_SHADER,vertex));
    gl.attachShader(program,shader(gl.FRAGMENT_SHADER,fragment));
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program,gl.LINK_STATUS)) return null;
    gl.useProgram(program);
    gl.bindBuffer(gl.ARRAY_BUFFER,gl.createBuffer());
    gl.bufferData(gl.ARRAY_BUFFER,new Float32Array([-1,-1,3,-1,-1,3]),gl.STATIC_DRAW);
    const position = gl.getAttribLocation(program,'p');
    gl.enableVertexAttribArray(position);
    gl.vertexAttribPointer(position,2,gl.FLOAT,false,0,0);
    const uniform = Object.fromEntries(['prev','next','mixing','time','aspect','waves[0]']
      .map(name => [name,gl.getUniformLocation(program,name)]));
    for (let unit = 0; unit < 2; unit++) {
      const texture = gl.createTexture();
      gl.activeTexture(gl.TEXTURE0+unit);
      gl.bindTexture(gl.TEXTURE_2D,texture);
      for (const [key,value] of [[gl.TEXTURE_MIN_FILTER,gl.LINEAR],[gl.TEXTURE_MAG_FILTER,gl.LINEAR],
        [gl.TEXTURE_WRAP_S,gl.CLAMP_TO_EDGE],[gl.TEXTURE_WRAP_T,gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D,key,value);
      gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,1,1,0,gl.RGBA,gl.UNSIGNED_BYTE,new Uint8Array([29,29,31,255]));
    }
    gl.uniform1i(uniform.prev,0);
    gl.uniform1i(uniform.next,1);
    let front = 1;
    return {
      // 新封面写入后台纹理并交换前后台。上一首成为淡出端。
      upload(pixels) {
        const back = 1-front;
        gl.activeTexture(gl.TEXTURE0+back);
        gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
        front = back;
        gl.uniform1i(uniform.prev,1-front);
        gl.uniform1i(uniform.next,front);
      },
      draw({mixing,time,waves}) {
        gl.viewport(0,0,canvas.width,canvas.height);
        gl.uniform1f(uniform.mixing,mixing);
        gl.uniform1f(uniform.time,time);
        gl.uniform2fv(uniform['waves[0]'],waves);
        gl.uniform1f(uniform.aspect,canvas.width/canvas.height);
        gl.drawArrays(gl.TRIANGLES,0,3);
      },
    };
  }

  function mount(layout) {
    const canvas = surface(64,64);
    canvas.className = 'hl-backdrop';
    canvas.setAttribute('aria-hidden','true');
    let renderer = createRenderer(canvas);
    if (!renderer) return;
    canvas.hidden = true;
    layout.prepend(canvas);
    const page = layout.closest(host.page);
    let url, changedAt = -1e9, frame = 0, lastDraw, clock = 0, visible = false, painted = false, resizeTimer = 0, listening = false;
    let retryTimer = 0, reportedFailure = false;
    function canDraw() {
      return renderer && visible && !document.hidden && page?.dataset.hlScene!=='comment';
    }
    // 背景实际绘制时才请求节拍。
    function listen(on) {
      if (listening === on) return;
      listening = on;
      if (on) { if (++listeners === 1) beats.start(); }
      else if (--listeners === 0) beats.stop();
    }
    function pause() {
      cancelAnimationFrame(frame); frame = 0;
      clearTimeout(retryTimer); retryTimer = 0;
      listen(false);
    }
    function schedule() {
      const drawing = painted && !resizeTimer && !retryTimer && canDraw();
      listen(drawing && !reduced.matches);
      if (!frame && drawing) frame = requestAnimationFrame(draw);
    }
    const still=new Float32Array(8);
    function draw(now) {
      frame = 0;
      if (!canDraw()) { listen(false); return; }
      const t = Math.min(1,(now-changedAt)/FADE);
      if (!reduced.matches && t === 1 && Math.floor(now/FRAME_MS) === Math.floor(lastDraw/FRAME_MS)) {
        schedule(); return;
      }
      const elapsed = lastDraw === undefined ? 0 : Math.min(100,now-lastDraw)/1000;
      lastDraw = now;
      try {
        const waves=reduced.matches ? still : beats.read(now).waves;
        if (!reduced.matches) clock += elapsed*.5;
        renderer.draw({mixing:t*t*(3-2*t),time:clock,waves});
      } catch(error) {
        retryTimer = setTimeout(() => {retryTimer = 0; schedule();},RETRY_MS);
        listen(false);
        if (!reportedFailure) {
          reportedFailure = true;
          report('backdrop',error);
        }
        return;
      }
      reportedFailure = false;
      if (canvas.hidden) { canvas.hidden = false; window.dispatchEvent(new Event('hl-corner-colors-dirty')); }
      if (page && !page.hasAttribute('data-hl-painted')) page.setAttribute('data-hl-painted','');
      if (!reduced.matches || t < 1) schedule();
    }
    function nativeBackground() {
      pause();
      lastDraw = undefined; painted = false; canvas.hidden = true;
      page?.removeAttribute('data-hl-painted');
      window.__hlBackdropCorners = null;
      window.dispatchEvent(new Event('hl-corner-colors-dirty'));
    }
    function lost(event) {
      event.preventDefault();
      renderer = null;
      url = undefined;
      nativeBackground();
    }
    function restored() {
      renderer = createRenderer(canvas);
      update();
    }
    canvas.addEventListener('webglcontextlost',lost);
    canvas.addEventListener('webglcontextrestored',restored);
    function resizeCanvas() {
      const cw = Math.max(1, layout.clientWidth), ch = Math.max(1, layout.clientHeight);
      const scale = Math.min(SCALE, 384 / Math.max(cw, ch));
      const width = Math.max(64, Math.round(cw * scale)), height = Math.max(64, Math.round(ch * scale));
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
    }
    function update() {
      const image = layout.querySelector(coverSelector);
      if (!image || (!image.getAttribute('src')?.trim() && !image.srcset.trim()) ||
          (image.complete && !image.naturalWidth)) {
        url = undefined;
        if (painted) nativeBackground();
        return;
      }
      if (!canDraw() || resizeTimer) { pause(); return; }
      const nextUrl = image.complete ? image.currentSrc || image.src : null;
      if (nextUrl && nextUrl !== url) {
        url = nextUrl;
        const pixels = sampleCover(image);
        if (!pixels) { nativeBackground(); return; }
        renderer.upload(pixels);
        const shadeCorner = (idx, isBottom) => {
          let r = pixels.data[idx * 4] / 255, g = pixels.data[idx * 4 + 1] / 255, b = pixels.data[idx * 4 + 2] / 255;
          const lum = r * 0.299 + g * 0.587 + b * 0.114;
          r = lum + (r - lum) * 1.18; g = lum + (g - lum) * 1.18; b = lum + (b - lum) * 1.18;
          const sh = (isBottom ? 0.74 : 0.62) * 0.86;
          const tR = isBottom ? 0.047 : 0, tG = isBottom ? 0.031 : 0, tB = isBottom ? 0.027 : 0;
          return [
            Math.round(Math.max(0, Math.min(1, r * (1 - sh) + tR * sh)) * 255),
            Math.round(Math.max(0, Math.min(1, g * (1 - sh) + tG * sh)) * 255),
            Math.round(Math.max(0, Math.min(1, b * (1 - sh) + tB * sh)) * 255)
          ];
        };
        window.__hlBackdropCorners = [shadeCorner(0, false), shadeCorner(3, false), shadeCorner(12, true), shadeCorner(15, true)];
        window.dispatchEvent(new Event('hl-corner-colors-dirty'));
        // 首帧直接显示新封面，之后的换歌交叉淡变。
        changedAt = painted && !reduced.matches ? performance.now() : -1e9;
        painted = true;
      }
      if (!painted) return;
      resizeCanvas();
      schedule();
    }
    const resize = new ResizeObserver(([entry]) => {
      const shown = entry.contentRect.width > 0 && entry.contentRect.height > 0;
      if (visible && shown && lastDraw!==undefined) {
        // 拖动期间复用上一帧。封面载入与节拍订阅一起等到尺寸稳定。
        if (!resizeTimer) pause();
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => { resizeTimer = 0; update(); },host.resizeDelay);
        return;
      }
      visible = shown;
      if (shown) update();
      else {
        clearTimeout(resizeTimer); resizeTimer = 0;
        pause();
      }
    });
    resize.observe(layout);
    views.set(layout,{update,dispose() {
      pause();
      clearTimeout(resizeTimer);
      resize.disconnect();
      canvas.removeEventListener('webglcontextlost',lost);
      canvas.removeEventListener('webglcontextrestored',restored);
      page?.removeAttribute('data-hl-painted');
      canvas.remove();
    }});
    update();
  }
  function scan() {
    for (const [layout,view] of views) {
      if (layout.isConnected && layout.matches(selector)) continue;
      view.dispose();
      views.delete(layout);
    }
    for (const layout of document.querySelectorAll(selector)) {
      if (!views.has(layout)) mount(layout);
    }
  }
  const observer = new MutationObserver(records => {
    if (records.some(r=>r.attributeName==='data-hl-scene')) refresh();
    const changedCovers = new Set();
    let layoutChanged = false;
    for (const record of records) {
      if (record.type==='attributes') {
        if (record.attributeName==='data-hl-layout') layoutChanged = true;
        else if (record.target.matches(coverSelector)) changedCovers.add(record.target.closest(selector));
        continue;
      }
      for (const node of [...record.addedNodes,...record.removedNodes]) {
        if (node.nodeType!==1) continue;
        if (node.matches(selector) || node.querySelector(selector)) layoutChanged = true;
        if (node.matches('img') || node.querySelector('img')) changedCovers.add(record.target.closest(selector));
      }
    }
    if (layoutChanged) scan();
    for (const layout of changedCovers) views.get(layout)?.update();
  });
  observer.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['data-hl-layout','data-hl-scene','src','srcset']});
  function coverChanged(event) {
    if (event.target.matches?.(coverSelector)) views.get(event.target.closest(selector))?.update();
  }
  document.addEventListener('load',coverChanged,true);
  document.addEventListener('error',coverChanged,true);
  function refresh() { for (const view of views.values()) view.update(); }
  document.addEventListener('visibilitychange',refresh);
  reduced.addEventListener('change',refresh);
  scan();
}
