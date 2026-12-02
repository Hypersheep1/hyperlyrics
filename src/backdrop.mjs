/**
 * [INPUT]: 播放布局提供原生封面、可见尺寸和歌曲页实际覆盖范围。apply-fonts.mjs 传入 beat-tap.mjs 的 createBeatTap。
 * [OUTPUT]: installBackdrop 用 WebGL 绘制封面网格渐变。鼓点驱动扭曲、流速、亮度与垂直回弹。拖窗时拉伸上一帧，停稳后重设分辨率并刷新封面。首帧覆盖后收起原生背景。
 * [POS]: apply-fonts.mjs 将此函数装入播放页。歌词与控件位于画布前方。画布隐藏或冻结时释放节拍订阅。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export function installBackdrop(createBeatTap) {
  if (location.protocol !== 'orpheus:' || document.getElementById('hl-backdrop-style')) return;
  if (!document.body) {
    document.addEventListener('DOMContentLoaded', () => installBackdrop(createBeatTap), {once:true});
    return;
  }
  // ============ 参数 ============
  const GRID = 4;            // 网格控制点 4×4，与 SwiftUI MeshGradient 的常用密度一致。
  const SCALE = .35;         // 画布分辨率相对 CSS 像素。色场平滑，低分辨率经 CSS 放大即可。
  const FADE = 650;          // 换歌交叉淡变，毫秒。
  const selector = '[data-hl-layout]';
  const coverSelector = '[data-testid="tid_vinylcover_cover"] img';
  const style = document.createElement('style');
  style.id = 'hl-backdrop-style';
  style.textContent = `
    .hl-backdrop { display:none; }
    [data-hl-layout] > .hl-backdrop { display:block;position:absolute;inset:0;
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
  // 两层值噪声做不规则域扭曲，再按平滑插值读取 4×4 色网格。鼓点加大扭曲并自封面向外推开一圈。
  const vertex = `attribute vec2 p;varying vec2 v;void main(){v=p*.5+.5;gl_Position=vec4(p,0.,1.);}`;
  const fragment = `precision mediump float;
    varying vec2 v;
    uniform sampler2D prev,next;
    uniform float mixing,time,pulse,energy,rebound,aspect;
    uniform vec2 focus;
    float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
    float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);
      return mix(mix(hash(i),hash(i+vec2(1.,0.)),f.x),mix(hash(i+vec2(0.,1.)),hash(i+vec2(1.,1.)),f.x),f.y)*2.-1.;}
    vec3 mesh(sampler2D t,vec2 uv){
      vec2 c=clamp(uv,0.,1.)*${GRID-1}.,i=min(floor(c),vec2(${GRID-2}.)),f=c-i;
      f=f*f*(3.-2.*f);
      return texture2D(t,(i+f+.5)/${GRID}.).rgb;}
    void main(){
      vec2 uv=vec2(v.x,1.-v.y),p=vec2(uv.x*aspect,uv.y);
      vec2 q=vec2(noise(p*1.25+vec2(time*.34,-time*.26)),noise(p*1.25+vec2(5.2-time*.29,1.3+time*.31)));
      vec2 r=vec2(noise(p*2.2+q*1.7+vec2(time*.17,1.7)),noise(p*2.2+q*1.7+vec2(8.3,-time*.19)));
      vec2 w=uv+(.2+.1*energy+.14*pulse)*r;
      vec2 d=(uv-focus)*vec2(aspect,1.);
      float nearCover=exp(-length(d)*2.2);
      w-=normalize(d+1e-4)/vec2(aspect,1.)*pulse*.06*nearCover;
      w.y-=rebound*.026*(.35+.65*nearCover);
      vec3 col=mix(mesh(prev,w),mesh(next,w),mixing);
      col=mix(vec3(dot(col,vec3(.299,.587,.114))),col,1.18)*(1.+.16*pulse+.06*energy);
      float y=uv.y;
      float shade=y<.3?mix(.62,.48,y/.3):y<.64?mix(.48,.57,(y-.3)/.34):mix(.57,.74,(y-.64)/.36);
      col=mix(col,vec3(.047,.031,.027)*smoothstep(.64,1.,y),shade*.86);
      col+=(hash(gl_FragCoord.xy+time)-.5)/255.;
      gl_FragColor=vec4(col,1.);}`;

  function surface(width, height) {
    const element = document.createElement('canvas');
    element.width = width;
    element.height = height;
    return element;
  }
  // 封面缩成 4×4 色网格。压缩明暗跨度时补回色度，保留弱光封面的色相。
  const sampler = surface(GRID,GRID).getContext('2d',{willReadFrequently:true});
  sampler.imageSmoothingQuality = 'high';
  sampler.filter = 'contrast(.8) saturate(1.25)';
  function sampleCover(image) {
    sampler.clearRect(0,0,GRID,GRID);
    sampler.drawImage(image,0,0,GRID,GRID);
    return sampler.getImageData(0,0,GRID,GRID);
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
    const uniform = Object.fromEntries(['prev','next','mixing','time','pulse','energy','rebound','aspect','focus']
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
      draw({mixing,time,pulse,energy,rebound,focus}) {
        gl.viewport(0,0,canvas.width,canvas.height);
        gl.uniform1f(uniform.mixing,mixing);
        gl.uniform1f(uniform.time,time);
        gl.uniform1f(uniform.pulse,pulse);
        gl.uniform1f(uniform.energy,energy);
        gl.uniform1f(uniform.rebound,rebound);
        gl.uniform1f(uniform.aspect,canvas.width/canvas.height);
        gl.uniform2f(uniform.focus,focus[0],focus[1]);
        gl.drawArrays(gl.TRIANGLES,0,3);
      },
    };
  }

  function mount(layout) {
    const canvas = surface(64,64);
    canvas.className = 'hl-backdrop';
    canvas.setAttribute('aria-hidden','true');
    const renderer = createRenderer(canvas);
    if (!renderer) return;
    layout.prepend(canvas);
    const page = layout.closest('[class^="VinylPageContainer_"]');
    let url, changedAt = -1e9, frame = 0, lastDraw, clock = 0, visible = false, painted = false, resizeTimer = 0, listening = false;
    function canDraw() {
      return visible && !document.hidden && page?.dataset.hlScene!=='comment';
    }
    // 背景实际绘制时才请求节拍。
    function listen(on) {
      if (listening === on) return;
      listening = on;
      if (on) { if (++listeners === 1) beats.start(); }
      else if (--listeners === 0) beats.stop();
    }
    function schedule() {
      const drawing = painted && !resizeTimer && canDraw();
      listen(drawing && !reduced.matches);
      if (!frame && drawing) frame = requestAnimationFrame(draw);
    }
    // 封面中心作为鼓点推开的圆心。宽窗在左栏，窄窗在顶部。
    function focus() {
      const art = layout.querySelector('.hl-artwork') || layout.querySelector(coverSelector);
      const r = art?.getBoundingClientRect(), box = layout.getBoundingClientRect();
      if (!r?.width || !box.width) return [.25,.45];
      return [(r.left+r.width/2-box.left)/box.width,(r.top+r.height/2-box.top)/box.height];
    }
    let center = [.25,.45], tick = 0;
    function draw(now) {
      frame = 0;
      if (!canDraw()) { listen(false); return; }
      const elapsed = lastDraw === undefined ? 0 : Math.min(100,now-lastDraw)/1000;
      lastDraw = now;
      // 隐藏歌词时封面平移到中央。圆心每半秒校准一次，避免逐帧强制排版。
      if (++tick % 30 === 0) center = focus();
      const {pulse,energy,rebound = 0} = reduced.matches ? {pulse:0,energy:0} : beats.read(now);
      // 流速随低频能量与鼓点非线性加快，鼓点过后回落到呼吸速度。
      if (!reduced.matches) clock += elapsed*(.5+.9*energy+3.2*pulse*pulse);
      const t = Math.min(1,(now-changedAt)/FADE);
      renderer.draw({mixing:t*t*(3-2*t),time:clock,pulse,energy,rebound,focus:center});
      if (page && !page.hasAttribute('data-hl-painted')) page.setAttribute('data-hl-painted','');
      if (!reduced.matches || t < 1) schedule();
    }
    function resizeCanvas() {
      const width = Math.max(64,Math.round(layout.clientWidth*SCALE)), height = Math.max(64,Math.round(layout.clientHeight*SCALE));
      if (canvas.width !== width) canvas.width = width;
      if (canvas.height !== height) canvas.height = height;
      center = focus();
    }
    function update() {
      if (!canDraw() || resizeTimer) { listen(false); return; }
      const image = layout.querySelector(coverSelector);
      const nextUrl = image?.complete && image.naturalWidth ? image.currentSrc || image.src : null;
      if (nextUrl && nextUrl !== url) {
        renderer.upload(sampleCover(image));
        // 首帧直接显示新封面，之后的换歌交叉淡变。
        changedAt = painted && !reduced.matches ? performance.now() : -1e9;
        url = nextUrl;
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
        if (!resizeTimer) { cancelAnimationFrame(frame); frame = 0; listen(false); }
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => { resizeTimer = 0; update(); },110);
        return;
      }
      visible = shown;
      if (shown) update();
      else {
        clearTimeout(resizeTimer); resizeTimer = 0;
        cancelAnimationFrame(frame); frame = 0;
        listen(false);
      }
    });
    resize.observe(layout);
    views.set(layout,{update,dispose() {
      cancelAnimationFrame(frame);
      clearTimeout(resizeTimer);
      resize.disconnect();
      listen(false);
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
    if (records.some(r => r.type==='attributes' || [...r.addedNodes,...r.removedNodes].some(n =>
      n.nodeType===1 && (n.matches(selector) || n.querySelector(selector))))) scan();
  });
  observer.observe(document.body,{childList:true,subtree:true,attributes:true,attributeFilter:['data-hl-layout','data-hl-scene']});
  document.addEventListener('load',event => {
    if (event.target.matches?.(coverSelector)) views.get(event.target.closest(selector))?.update();
  },true);
  function refresh() { for (const view of views.values()) view.update(); }
  document.addEventListener('visibilitychange',refresh);
  reduced.addEventListener('change',refresh);
  scan();
}
