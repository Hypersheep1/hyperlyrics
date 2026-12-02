/**
 * [INPUT]: Mac CEF 使用网易云逐曲节拍与歌词播放时钟。旧网页桥提供 AudioData。
 * [OUTPUT]: 导出 createBeatTap()，返回 { start(), stop(), read(now) }。read 给出鼓点脉冲、低频能量、回弹及最近四拍的拍龄与力度。
 * [POS]: backdrop.mjs 的音频输入。经 toString 注入页面，常量写在函数体内。Mac CEF 按官方节拍触发。有打击乐区间时限制范围。旧网页与歌词特效共用 PCM。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export function createBeatTap() {
  // ============ 分析参数 ============
  const RATE = 44100;          // 网易云 PCM 采样率。立体声交错。
  const STRIDE = 4;            // 每 4 帧取 1 帧，低频分析足够。
  const BLOCK = 256;           // 抽样后每块约 23 毫秒。
  const BASS_HZ = 150;         // 一阶低通截止频率，保留底鼓与贝斯。
  const STATS_SECONDS = 1.6;   // 能量均值与方差的时间窗。
  const THRESHOLD = 1.35;      // 超过均值的标准差倍数才算鼓点。
  const REFRACTORY = 220;      // 两次鼓点的最短间隔，毫秒。
  const ATTACK = 24, DECAY = 340; // 脉冲的起势与衰减时间常数，毫秒。
  const WATCHDOG = 2000;       // 播放中多久收不到数据就重新开启 PCM。

  // 170 毫秒时穿过原位。之后反向回弹，600 毫秒时余量小于 0.4%。
  const HALF_WAVE = 170, DAMPING = 105, TAIL = 600;
  const scoreMode = !!(window.ncmChannelOSX && !window.webkit && !window.channel);
  const native = window.legacyNativeCmder, adapter = native?._envAdapter;
  const EVENT = 'audioplayer.onAudioData';
  const waves = new Float32Array(8);
  const empty = { pulse: 0, energy: 0, rebound: 0, waves:new Float32Array(8) };

  let active = false, format = '', low = 0, mean = 0, variance = 0, level = 0;
  let lastData = 0, lastEnable = 0, lastBeat = -1e9, beatAt = -1e9, strength = 0;
  let blockSum = 0, blockCount = 0, strideOffset = 0;
  const pending = [], impacts = [];
  const alpha = 1 - Math.exp(-2 * Math.PI * BASS_HZ * STRIDE / RATE);
  const blockMs = BLOCK * STRIDE / RATE * 1000;
  const statsKeep = Math.exp(-blockMs / 1000 / STATS_SECONDS);

  // ============ 官方节拍时间表 ============
  let track, marks = [], firstMark = 0, lastMark = Infinity, markStrength = 0, request;
  let beatsPerBar = 0, firstBeat = 1, cachedScore, retryOnStart = false;
  let lastRange = NaN, rangeAnchor = 0, rangeAt = 0, rangeSpeed = 1;
  let nextMark = 0, previousPosition = NaN, previousRead = 0;
  function clearMotion() {
    pending.length = impacts.length = 0;
    low = mean = variance = level = strength = 0;
    lastBeat = beatAt = -1e9;
    previousPosition = NaN;
  }
  function setScore(feature) {
    const text = feature?.beat?.downbeatCompressed;
    if (typeof text !== 'string' || !text) return;
    const drum = feature.drumTime, sound = feature.silenceTime;
    const hasDrums = Number.isFinite(drum?.s) && Number.isFinite(drum.e) && drum.e > drum.s;
    const hasSound = Number.isFinite(sound?.s) && Number.isFinite(sound.e) && sound.e > sound.s;
    firstMark = Math.max(hasDrums ? drum.s : 0, hasSound ? sound.s : 0);
    lastMark = Math.min(hasDrums ? drum.e : Infinity, hasSound ? sound.e : Infinity);
    markStrength = hasDrums ? .72 : .36;
    const bar = feature.beat.beatsPerBar, first = feature.beat.beatFirst;
    beatsPerBar = Number.isInteger(bar) && bar > 1 ? bar : 0;
    firstBeat = Number.isInteger(first) && first >= 1 && first <= bar ? first : 1;
    const times = text.split(',').map(Number);
    if (times.some((t,i) => !Number.isFinite(t) || t < 0 || (i && t <= times[i-1]))) return;
    marks = times;
    previousPosition = NaN;
  }
  function loadScore(id, cached) {
    request?.abort();
    request = null;
    track = id;
    cachedScore = cached;
    retryOnStart = false;
    lastRange = NaN;
    marks = [];
    clearMotion();
    if (cached) { setScore(cached); return; }
    if (!/^\d+$/.test(id)) return;
    const task = request = new AbortController();
    const query = new URLSearchParams({c: JSON.stringify([{id:Number(id),v:0}])});
    fetch('https://music.163.com/api/song/feature/detail?' + query, {credentials:'omit', signal:task.signal})
      .then(r => { if (!r.ok) throw Error(); return r.json(); })
      .then(body => { if (request === task && !marks.length) setScore(body?.data?.[0]); })
      .catch(() => { if (request === task) retryOnStart = true; })
      .finally(() => { if (request === task) request = null; });
  }
  function scorePosition(clock, now) {
    const raw = clock.position, step = clock.rangeStep, speed = clock.speed;
    if (!step) { lastRange = NaN; return raw; }
    // 没有歌词时，页脚 range 是量化采样。两次采样之间按真实倍速前进。
    const projected = rangeAnchor + Math.min(step * 2, (now - rangeAt) * rangeSpeed);
    if (raw !== lastRange || speed !== rangeSpeed) {
      const delta = raw - lastRange;
      const normal = delta >= 0 && delta <= step * 2 && Math.abs(raw - projected) <= step;
      rangeAnchor = normal ? Math.max(raw - step / 2, Math.min(raw + step / 2, projected)) : raw;
      lastRange = raw;
      rangeSpeed = speed;
      rangeAt = now;
      return rangeAnchor;
    }
    return projected;
  }
  function followScore(now) {
    const clock = window.__hlBeatClock?.(now);
    if (!clock?.playing || !Number.isFinite(clock.position)) { lastRange = NaN; clearMotion(); return false; }
    if (clock.track !== track) loadScore(clock.track,clock.feature);
    else if (!marks.length && clock.feature && clock.feature !== cachedScore) {
      cachedScore = clock.feature;
      setScore(cachedScore);
    }
    const pos = scorePosition(clock,now);
    if (!marks.length || pos < firstMark || pos > lastMark) { clearMotion(); return false; }
    const delta = pos - previousPosition;
    const speed = clock.speed;
    // 暂停、定位、切歌或长时间未绘制后，从当前位置之后第一拍接续。
    if (!Number.isFinite(delta) || delta < 0 || now - previousRead > 250 ||
        Math.abs(delta - (now - previousRead) * speed) > 200) {
      clearMotion();
      let lo = 0, hi = marks.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (marks[mid] <= pos) lo = mid + 1; else hi = mid;
      }
      nextMark = lo;
    } else {
      while (nextMark < marks.length && marks[nextMark] <= pos) {
        const i = nextMark++;
        const accent = beatsPerBar && (firstBeat - 1 + i) % beatsPerBar === 0;
        pending.push({ at: now - (pos - marks[i]) / speed, strength: markStrength * (accent ? 1.14 : 1) });
      }
    }
    previousPosition = pos;
    previousRead = now;
    return true;
  }

  // ============ 与网易云共用登记表 ============
  let restoreRegistration;
  function shareSlot() {
    const register = adapter.registerCall, remove = adapter.removeRegisterCall;
    const patchedRegister = adapter.registerCall = function (cmd, ns, callback, mode) {
      if (ns + '.on' + cmd === EVENT && mode === 0 && attached()) mode = 2;
      return register.call(this, cmd, ns, callback, mode);
    };
    const patchedRemove = adapter.removeRegisterCall = function (cmd, ns, callback) {
      const result = remove.call(this, cmd, ns, callback);
      if (active && ns + '.on' + cmd === EVENT && (!callback || callback === receive)) {
        queueMicrotask(() => { if (active) attach(); });
      }
      return result;
    };
    restoreRegistration = () => {
      if (adapter.registerCall === patchedRegister) adapter.registerCall = register;
      if (adapter.removeRegisterCall === patchedRemove) adapter.removeRegisterCall = remove;
    };
  }
  function attached() {
    const slot = adapter.registerCallMap[EVENT];
    return Array.isArray(slot) && slot.includes(receive);
  }
  function attach() {
    if (!attached()) native.appendRegisterCall('AudioData', 'audioplayer', receive);
  }
  function enable(on) {
    lastEnable = performance.now();
    // 原生命令的 Promise 可能不返回，不等待结果。
    native.call('audioplayer.enableAudioData', on ? 1 : 0)?.catch?.(() => {});
  }

  // ============ PCM 解码 ============
  // 数据为十六进制字符串。首个非静音片段按数值范围判断 float32 或 int16。
  function byteAt(hex, i) {
    const a = hex.charCodeAt(i * 2), b = hex.charCodeAt(i * 2 + 1);
    return ((a > 57 ? (a | 32) - 87 : a - 48) << 4) | (b > 57 ? (b | 32) - 87 : b - 48);
  }
  const view = new DataView(new ArrayBuffer(4));
  function float32At(hex, byte) {
    for (let k = 0; k < 4; k++) view.setUint8(k, byteAt(hex, byte + k));
    return view.getFloat32(0, true);
  }
  function int16At(hex, byte) {
    const v = byteAt(hex, byte) | (byteAt(hex, byte + 1) << 8);
    return (v > 32767 ? v - 65536 : v) / 32768;
  }
  function detect(hex) {
    const first = Math.floor(hex.search(/[1-9a-f]/i) / 8);
    if (first < 0) return '';
    const end = Math.min(first + 256, hex.length >> 3);
    for (let i = first; i < end; i++) {
      const v = float32At(hex, i * 4);
      if (!Number.isFinite(v) || Math.abs(v) > 2) return 'int16';
    }
    return 'float32';
  }

  // ============ 鼓点检测 ============
  // 低通后的块能量对比滑动均值与方差。超过阈值且过了不应期时记一次鼓点。
  function receive(message) {
    const hex = message?.data;
    if (!active || typeof hex !== 'string' || hex.length < 16) return;
    const now = performance.now();
    lastData = now;
    if (!format) {
      format = detect(hex);
      if (!format) return;
    }
    const bytes = format === 'float32' ? 4 : 2, frame = bytes * 2;
    const frames = (hex.length >> 1) / frame | 0;
    const read = bytes === 4 ? float32At : int16At;
    // 同一包内各块按其在包中的时刻排队，读取时到点触发。
    const span = frames / RATE * 1000;
    // 跨数据包保留抽样相位和未满的分析块。
    let f = strideOffset;
    for (; f < frames; f += STRIDE) {
      const at = f * frame;
      const mono = (read(hex, at) + read(hex, at + bytes)) / 2;
      low += alpha * (mono - low);
      blockSum += low * low;
      if (++blockCount < BLOCK) continue;
      analyse(blockSum / BLOCK, now - span + (f / RATE) * 1000);
      blockSum = blockCount = 0;
    }
    strideOffset = f - frames;
  }
  function analyse(energy, at) {
    const deviation = energy - mean;
    mean += (1 - statsKeep) * deviation;
    variance = statsKeep * (variance + (1 - statsKeep) * deviation * deviation);
    const sigma = Math.sqrt(variance) + 1e-9;
    level = Math.min(1, Math.max(0, energy / (mean * 2 + 1e-9)));
    const score = deviation / sigma;
    if (score > THRESHOLD && at - lastBeat > REFRACTORY && mean > 1e-7) {
      lastBeat = at;
      pending.push({ at, strength: Math.min(1, .45 + (score - THRESHOLD) * .3) });
    }
  }

  function read(now) {
    if (!active || (scoreMode && !followScore(now))) return empty;
    while (pending.length && pending[0].at <= now) {
      const beat = pending.shift();
      impacts.push(beat);
      beatAt = beat.at;
      strength = beat.strength;
    }
    if (!scoreMode && now - lastData > WATCHDOG && now - lastEnable > WATCHDOG) {
      // 歌词特效退出时会关闭 PCM 并清空槽位。
      attach();
      enable(true);
    }
    const age = Math.max(0, now - beatAt);
    const pulse = strength * (1 - Math.exp(-age / ATTACK)) * Math.exp(-age / DECAY);
    // 能量本身缓慢衰减，静音段背景回到呼吸状态。
    level *= now - lastData > 300 ? .96 : 1;
    // 外圈比中心晚到约 0.4 秒。下一拍抵达中心时，上一拍仍在外圈传播。
    while (impacts.length && now - impacts[0].at >= TAIL+400) impacts.shift();
    waves.fill(0);
    const first = Math.max(0,impacts.length-4);
    let rebound = 0;
    for (let i=0;i<impacts.length;i++) {
      const impact=impacts[i], age=now-impact.at;
      if (i>=first) {
        const slot=(i-first)*2;
        waves[slot]=age/1000;
        waves[slot+1]=impact.strength;
      }
      if (age<TAIL) rebound += impact.strength * Math.sin(Math.PI * age / HALF_WAVE) * Math.exp(-age / DAMPING);
    }
    return { pulse, energy: level, rebound, waves };
  }

  return {
    start() {
      if (active) return;
      if (scoreMode) { active = true; return; }
      if (!adapter?.registerCallMap) return;
      active = true;
      shareSlot();
      attach();
      enable(true);
    },
    stop() {
      if (!active) return;
      active = false;
      blockSum = blockCount = strideOffset = 0;
      format = '';
      clearMotion();
      if (scoreMode) {
        lastRange = NaN;
        if (request || (retryOnStart && !marks.length)) { request?.abort(); request = null; track = undefined; }
        return;
      }
      native.removeRegisterCall('AudioData', 'audioplayer', receive);
      restoreRegistration();
      restoreRegistration = null;
      // 空数组仍占槽位，会使歌词特效的 REPAIR 登记失败。没有其他订阅者时关闭 PCM。
      const slot = adapter.registerCallMap[EVENT];
      if (!slot || (Array.isArray(slot) && !slot.length)) {
        adapter.registerCallMap[EVENT] = undefined;
        enable(false);
      }
    },
    read,
  };
}
