/**
 * [INPUT]: 向生产检测器传入合成 PCM、节拍标记与播放时钟。
 * [OUTPUT]: 检查分包、静音、回弹、连续两拍的波龄、定位与网络恢复。
 * [POS]: 对照 Mac 节拍时间表和旧版音频桥的行为。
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

test('450 毫秒间隔的合成鼓点先压下再回弹', () => {
  const rate = 44100, step = 1024 / rate * 1000;
  const values = sample('float32', [1024], 2048);
  assert.ok(values.slice(0,2).every(s => s.rebound === 0));
  const crests = [], troughs = [];
  for (let i = 1; i < values.length - 1; i++) {
    const before = values[i-1].rebound, now = values[i].rebound, after = values[i+1].rebound;
    if (now > .1 && before < now && after < now) crests.push(i*step);
    if (now < -.025 && before > now && after > now) troughs.push(i*step);
  }
  assert.ok(crests.length >= 4 && troughs.length >= 4);
  for (let i=0; i<4; ++i) {
    assert.ok(troughs[i] - crests[i] > 140 && troughs[i] - crests[i] < 210);
    if (i) assert.ok(Math.abs(crests[i] - crests[i-1] - 450) < 45);
  }
});

function scoreTap(clock,request) {
  return runInNewContext('('+createBeatTap.toString()+')()',{
    window:{ncmChannelOSX:{},__hlBeatClock:()=>clock},AbortController,URLSearchParams,
    performance:{now:()=>0},fetch:request,
  });
}
const score={beat:{downbeatCompressed:'0,500,1000,1500,2000,2500'},drumTime:{s:400,e:1750}};

test('官方节拍限于打击乐区间，暂停和跳转时丢弃余震', () => {
  const clock={track:'42',position:0,speed:1,playing:true,feature:score};
  const tap=scoreTap(clock,()=>assert.fail('已有节拍时不应请求'));
  tap.start();
  const read=(time,pos=time)=>{clock.position=pos;return tap.read(time).rebound;};
  for(let t=0;t<=500;t+=20) assert.equal(read(t),0);
  assert.ok(read(560)>.3);assert.ok(read(710)<-.04);
  clock.playing=false;assert.equal(read(740),0);
  clock.playing=true;assert.equal(read(780,1500),0);
  assert.equal(read(850,1570),0);
  assert.equal(read(900,510),0);
  for(let t=950;t<2150;t+=50)read(t,510+t-900);
  assert.equal(read(2150,1760),0);
  tap.stop();assert.equal(read(2160,1770),0);
});

test('后拍抵达中心时保留前拍的外圈，暂停立即清空波列', () => {
  const clock={track:'42',position:0,speed:1,playing:true,feature:score};
  const tap=scoreTap(clock,()=>assert.fail('已有本地节拍'));
  tap.start();let waves;
  for(let ms=0;ms<=1080;ms+=20) {clock.position=ms;waves=tap.read(ms).waves;}
  assert.ok(Math.abs(waves[0]-.58)<.001 && Math.abs(waves[2]-.08)<.001);
  assert.ok(waves[1]>.5 && waves[3]>.5);
  clock.playing=false;assert.ok(tap.read(1100).waves.every(value=>value===0));
  tap.stop();
});

test('从网易云匿名读取当前曲目的节拍，切歌后丢弃旧请求', async () => {
  const clock={track:'42',position:450,speed:1,playing:true};
  const requests=[];
  const tap=scoreTap(clock,(url,options)=>new Promise(resolve=>requests.push({url,options,resolve})));
  tap.start();tap.read(0);tap.read(10);
  assert.equal(requests.length,1);
  assert.equal(requests[0].options.credentials,'omit');
  assert.match(requests[0].url,/^https:\/\/music\.163\.com\/api\/song\/feature\/detail\?/);
  assert.deepEqual(JSON.parse(new URL(requests[0].url).searchParams.get('c')),[{id:42,v:0}]);
  clock.track='43';tap.read(20);
  assert.equal(requests[0].options.signal.aborted,true);
  requests[0].resolve({ok:true,json:async()=>({data:[score]})});
  requests[1].resolve({ok:true,json:async()=>({data:[score]})});
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(tap.read(30).rebound,0);
  clock.position=510;tap.read(90);clock.position=570;assert.ok(tap.read(150).rebound>.3);
  clock.track='44';tap.read(160);tap.stop();
  assert.equal(requests[2].options.signal.aborted,true);
  tap.start();tap.read(170);assert.equal(requests.length,4);tap.stop();
});

test('长曲页脚每 500 毫秒更新一次，连续播放和向前定位分别处理', () => {
  const clock={track:'42',position:0,rangeStep:500,speed:1,playing:true,feature:score};
  const tap=scoreTap(clock,()=>assert.fail('已有节拍时不应请求'));
  tap.start();
  function at(time, start=0) {
    clock.position=start+Math.floor(time/500)*500;
    return tap.read(time).rebound;
  }
  for(let t=0;t<=500;t+=20)at(t);
  assert.ok(at(560)>.3);assert.ok(at(710)<-.04);
  for(let t=740;t<=800;t+=20)at(t);
  assert.equal(at(820,1500),0);
  assert.equal(at(855,1500),0);
  tap.stop();
});

test('没有鼓段标注时轻弹，仅在首尾静音边界之间生效', () => {
  const clock={track:'42',position:0,speed:1,playing:true,
    feature:{beat:score.beat,silenceTime:{s:100,e:720}}};
  const tap=scoreTap(clock,()=>assert.fail('已有节拍时不应请求'));
  tap.start();
  let value;
  for(let t=0;t<=560;t+=20){clock.position=t;value=tap.read(t).rebound;}
  assert.ok(value>.14 && value<.25);
  clock.position=710;assert.ok(tap.read(710).rebound<-.02);
  clock.position=725;assert.equal(tap.read(725).rebound,0);
});

test('beatFirst 依官方一基拍位标记小节重拍', () => {
  const feature={...score,beat:{...score.beat,beatFirst:3,beatsPerBar:4}};
  const clock={track:'42',position:0,speed:1,playing:true,feature};
  const tap=scoreTap(clock,()=>assert.fail('已有节拍时不应请求'));
  tap.start();
  const peaks=[];
  for(let t=0;t<=1560;t+=20){
    clock.position=t;const value=tap.read(t).rebound;
    if(t===560 || t===1060 || t===1560)peaks.push(value);
  }
  assert.ok(peaks[1]>peaks[0]*1.1 && peaks[1]>peaks[2]*1.1);
});

test('网络中断后接用稍晚到达的官方缓存，下次打开可重试', async () => {
  const clock={track:'42',position:440,speed:1,playing:true};
  let attempts=0;
  const tap=scoreTap(clock,async()=>{attempts++;throw Error('offline');});
  tap.start();tap.read(0);
  await new Promise(resolve=>setImmediate(resolve));
  tap.read(20);assert.equal(attempts,1);
  tap.stop();tap.start();tap.read(40);assert.equal(attempts,2);
  await new Promise(resolve=>setImmediate(resolve));
  clock.feature=score;tap.read(50);
  clock.position=500;tap.read(110);clock.position=560;assert.ok(tap.read(170).rebound>.3);
  tap.stop();tap.start();tap.read(190);assert.equal(attempts,2);tap.stop();
});
