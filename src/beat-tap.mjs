/**
 * [INPUT]: 依赖网易云页面的 legacyNativeCmder：AudioData 回调登记表与 audioplayer.enableAudioData 命令。
 * [OUTPUT]: 导出 createBeatTap()，返回 { start(), stop(), read(now) }。read 给出鼓点脉冲 pulse 与低频能量 energy，均为 0–1。
 * [POS]: backdrop.mjs 的音频输入。经 toString 注入页面，常量写在函数体内。与网易云歌词特效共用 PCM，跨回调累计同一分析块。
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

  const native = window.legacyNativeCmder, adapter = native?._envAdapter;
  const EVENT = 'audioplayer.onAudioData';
  const empty = { pulse: 0, energy: 0 };
  if (!adapter?.registerCallMap) return { start() {}, stop() {}, read: () => empty };

  let active = false, format = '', low = 0, mean = 0, variance = 0, level = 0;
  let lastData = 0, lastEnable = 0, lastBeat = -1e9, beatAt = -1e9, strength = 0;
  let blockSum = 0, blockCount = 0, strideOffset = 0;
  const pending = [];
  const alpha = 1 - Math.exp(-2 * Math.PI * BASS_HZ * STRIDE / RATE);
  const blockMs = BLOCK * STRIDE / RATE * 1000;
  const statsKeep = Math.exp(-blockMs / 1000 / STATS_SECONDS);

  // ============ 与网易云共用登记表 ============
  // 歌词特效用 REPAIR 模式登记，槽位非空时静默失败；取消时清空整个槽位。
  // 本模块在槽位中时，把 REPAIR 改为 APPEND；被清空后补回自身。
  if (!adapter.__hlBeatPatched) {
    adapter.__hlBeatPatched = true;
    const register = adapter.registerCall, remove = adapter.removeRegisterCall;
    adapter.registerCall = function (cmd, ns, callback, mode) {
      if (ns + '.on' + cmd === EVENT && mode === 0 && Array.isArray(this.registerCallMap[EVENT])) mode = 2;
      return register.call(this, cmd, ns, callback, mode);
    };
    adapter.removeRegisterCall = function (cmd, ns, callback) {
      const result = remove.call(this, cmd, ns, callback);
      if (ns + '.on' + cmd === EVENT) this.__hlBeatRemoved?.(callback);
      return result;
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
    if (!active) return empty;
    while (pending.length && pending[0].at <= now) {
      const beat = pending.shift();
      beatAt = beat.at;
      strength = beat.strength;
    }
    if (now - lastData > WATCHDOG && now - lastEnable > WATCHDOG) {
      // 歌词特效退出时会关闭 PCM 并清空槽位。
      attach();
      enable(true);
    }
    const age = Math.max(0, now - beatAt);
    const pulse = strength * (1 - Math.exp(-age / ATTACK)) * Math.exp(-age / DECAY);
    // 能量本身缓慢衰减，静音段背景回到呼吸状态。
    level *= now - lastData > 300 ? .96 : 1;
    return { pulse, energy: level };
  }

  return {
    start() {
      if (active) return;
      active = true;
      adapter.__hlBeatRemoved = callback => { if (active && (!callback || callback === receive)) queueMicrotask(attach); };
      attach();
      enable(true);
    },
    stop() {
      if (!active) return;
      active = false;
      blockSum = blockCount = strideOffset = 0;
      format = '';
      pending.length = 0;
      adapter.__hlBeatRemoved = null;
      native.removeRegisterCall('AudioData', 'audioplayer', receive);
      // 空数组仍占槽位，会使歌词特效的 REPAIR 登记失败。没有其他订阅者时关闭 PCM。
      const slot = adapter.registerCallMap[EVENT];
      if (Array.isArray(slot) && !slot.length) {
        adapter.registerCallMap[EVENT] = undefined;
        enable(false);
      }
    },
    read,
  };
}
