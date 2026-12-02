/**
 * [INPUT]: 使用 beat-tap.mjs 的实际检测器。合成 PCM 按原生回调格式送入。
 * [OUTPUT]: node --test 检查静音前奏、不同包长的能量与脉冲。
 * [POS]: 在同一播放时刻对照整包与拆包的结果。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createBeatTap } from '../src/beat-tap.mjs';

function sample(format, packets, intro) {
  const rate = 44100, bytes = format === 'float32' ? 4 : 2;
  let now = 0, receive;
  const native = {
    _envAdapter: {registerCallMap:{}},
    appendRegisterCall(cmd, ns, callback) { receive = callback; },
    call() {},
  };
  const tap = runInNewContext('(' + createBeatTap.toString() + ')()', {
    window:{legacyNativeCmder:native}, performance:{now:() => now},
  });
  tap.start();
  const samples = [];
  let position = 0;
  for (let block = 0; block < 90; block++) {
    for (const frames of packets) {
      const packet = Buffer.alloc(frames * bytes * 2);
      for (let i = 0; i < frames; i++) {
        const t = (position + i - intro) / rate;
        const amplitude = t < 0 ? 0 : .8 * Math.exp(-15 * (t % .45)) * Math.sin(2 * Math.PI * 85 * t);
        for (let channel = 0; channel < 2; channel++) {
          const offset = (i * 2 + channel) * bytes;
          if (format === 'float32') packet.writeFloatLE(amplitude, offset);
          else packet.writeInt16LE(Math.round(amplitude * 32767), offset);
        }
      }
      position += frames;
      now = 1000 * position / rate;
      receive({data:packet.toString('hex')});
    }
    samples.push(tap.read(now));
  }
  return samples;
}

for (const format of ['float32', 'int16']) {
  test(format + ' 静音前奏后的鼓点不受分包影响', () => {
    const whole = sample(format, [1024], 2048);
    assert.ok(whole.filter(s => s.pulse > .2).length > 10);
    for (const packets of [[512, 512], [255, 769]]) {
      const split = sample(format, packets, 2048);
      for (const [i, value] of split.entries()) {
        assert.ok(Math.abs(value.pulse - whole[i].pulse) < 1e-9);
        assert.ok(Math.abs(value.energy - whole[i].energy) < 1e-9);
      }
    }
  });
}
