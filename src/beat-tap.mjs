/**
 * [INPUT]: 网易云逐曲节拍（有效缓存或匿名接口）、打击乐区间和歌词播放时钟。
 * [OUTPUT]: createBeatTap 提供 start、stop 和 read。read 复用最近四拍的拍龄与力度数组。
 * [POS]: 背景按播放位置取样。暂停、定位或越过静音边界时清空余震。连续进入鼓段时保留起始拍。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
export function createBeatTap() {
  const waves = new Float32Array(8), reading = {waves};
  const impacts = [];
  let active = false;
  // ============ 官方节拍时间表 ============
  let track, marks = [], firstMark = 0, lastMark = Infinity, markStrength = 0, request;
  let beatsPerBar = 0, firstBeat = 1, cachedScore, retryOnStart = false;
  let lastRange = NaN, rangeAnchor = 0, rangeAt = 0, rangeSpeed = 1;
  let nextMark = 0, previousPosition = NaN, previousRead = 0;
  function clearMotion() {
    impacts.length = 0;
    waves.fill(0);
    previousPosition = NaN;
  }
  function setScore(feature) {
    const text = feature?.beat?.downbeatCompressed;
    if (typeof text !== 'string' || !text) return;
    const times = text.split(',').map(value => value.trim() ? Number(value) : NaN);
    if (times.some((t,i) => !Number.isFinite(t) || t < 0 || (i && t <= times[i-1]))) return;
    const drum = feature.drumTime, sound = feature.silenceTime;
    const hasDrums = Number.isFinite(drum?.s) && Number.isFinite(drum.e) && drum.e > drum.s;
    const hasSound = Number.isFinite(sound?.s) && Number.isFinite(sound.e) && sound.e > sound.s;
    firstMark = Math.max(hasDrums ? drum.s : 0, hasSound ? sound.s : 0);
    lastMark = Math.min(hasDrums ? drum.e : Infinity, hasSound ? sound.e : Infinity);
    markStrength = hasDrums ? .72 : .36;
    const bar = feature.beat.beatsPerBar, first = feature.beat.beatFirst;
    beatsPerBar = Number.isInteger(bar) && bar > 1 ? bar : 0;
    firstBeat = Number.isInteger(first) && first >= 1 && first <= bar ? first : 1;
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
    setScore(cached);
    if (marks.length || !/^\d+$/.test(id)) return;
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
    if (!marks.length) { clearMotion(); return false; }
    const delta = pos - previousPosition;
    const speed = clock.speed;
    const discontinuous = !Number.isFinite(delta) || delta < 0 || now - previousRead > 250 ||
      Math.abs(delta - (now - previousRead) * speed) > 200;
    if (pos < firstMark || pos > lastMark) {
      clearMotion();
      previousPosition = pos;
      previousRead = now;
      return false;
    }
    // 连续进入鼓段时从边界起算。定位后从当前位置之后接续。
    if (discontinuous || previousPosition < firstMark) {
      if (discontinuous) clearMotion();
      let lo = 0, hi = marks.length;
      while (lo < hi) {
        const mid = (lo + hi) >> 1;
        if (discontinuous ? marks[mid] <= pos : marks[mid] < firstMark) lo = mid + 1;
        else hi = mid;
      }
      nextMark = lo;
    }
    if (!discontinuous) {
      while (nextMark < marks.length && marks[nextMark] <= pos) {
        const i = nextMark++;
        const accent = beatsPerBar && (firstBeat - 1 + i) % beatsPerBar === 0;
        impacts.push({ at: now - (pos - marks[i]) / speed, strength: markStrength * (accent ? 1.14 : 1) });
      }
    }
    previousPosition = pos;
    previousRead = now;
    return true;
  }

  function read(now) {
    if (!active || !followScore(now)) return reading;
    // 背景每拍起伏 0.62 秒，与 backdrop.mjs 的着色器一致。着色器最多接收四拍。
    while (impacts.length && (impacts.length > 4 || now - impacts[0].at >= 620)) impacts.shift();
    waves.fill(0);
    for (let i = 0; i < impacts.length; i++) {
      waves[i*2] = (now - impacts[i].at) / 1000;
      waves[i*2+1] = impacts[i].strength;
    }
    return reading;
  }
  return {
    start() { active = true; },
    stop() {
      active = false;
      clearMotion();
      lastRange = NaN;
      if (request || (retryOnStart && !marks.length)) {
        request?.abort();
        request = null;
        track = undefined;
      }
    },
    read,
  };
}
