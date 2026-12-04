/**
 * [INPUT]: 向生产检测器传入官方节拍标记与播放时钟。
 * [OUTPUT]: 检查鼓段起始拍、静音、连续两拍的波龄和力度、定位、无效缓存回退与网络恢复。
 * [POS]: 验证背景实际传给着色器的节拍输入。
 * [PROTOCOL]: Update this header on change, then check AGENTS.md
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { createBeatTap } from '../src/beat-tap.mjs';

function scoreTap(clock,request) {
  return runInNewContext('('+createBeatTap.toString()+')()',{
    window:{__hlBeatClock:()=>clock},AbortController,URLSearchParams,
    performance:{now:()=>0},fetch:request,
  });
}
function lastImpact(tap, time) {
  const {waves} = tap.read(time);
  for (let i=6; i>=0; i-=2) if (waves[i+1]) return {age:waves[i],strength:waves[i+1]};
  return {age:0,strength:0};
}
const score={beat:{downbeatCompressed:'0,500,1000,1500,2000,2500'},drumTime:{s:400,e:1750}};

test('官方节拍限于打击乐区间，暂停和跳转时丢弃余震', () => {
  const clock={track:'42',position:0,speed:1,playing:true,feature:score};
  const tap=scoreTap(clock,()=>assert.fail('已有节拍时不应请求'));
  tap.start();
  const read=(time,pos=time)=>{clock.position=pos;return lastImpact(tap,time).strength;};
  for(let t=0;t<500;t+=20) assert.equal(read(t),0);
  assert.ok(read(560)>.3);assert.ok(read(710)>.5);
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
  assert.equal(lastImpact(tap,30).strength,0);
  clock.position=510;tap.read(90);clock.position=570;assert.ok(lastImpact(tap,150).strength>.3);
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
    return lastImpact(tap,time).strength;
  }
  for(let t=0;t<=500;t+=20)at(t);
  assert.ok(at(560)>.5);assert.ok(at(710)>.5);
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
  for(let t=0;t<=560;t+=20){clock.position=t;value=lastImpact(tap,t).strength;}
  assert.ok(value>.3 && value<.4);
  clock.position=710;assert.ok(lastImpact(tap,710).strength>.3);
  clock.position=725;assert.equal(lastImpact(tap,725).strength,0);
});

test('beatFirst 依官方一基拍位标记小节重拍', () => {
  const feature={...score,beat:{...score.beat,beatFirst:3,beatsPerBar:4}};
  const clock={track:'42',position:0,speed:1,playing:true,feature};
  const tap=scoreTap(clock,()=>assert.fail('已有节拍时不应请求'));
  tap.start();
  const peaks=[];
  for(let t=0;t<=1560;t+=20){
    clock.position=t;const value=lastImpact(tap,t).strength;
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
  clock.position=500;tap.read(110);clock.position=560;assert.ok(lastImpact(tap,170).strength>.3);
  tap.stop();tap.start();tap.read(190);assert.equal(attempts,2);tap.stop();
});

test('连续跨过鼓段起点时发首拍，定位和暂停恢复时跳过旧拍', () => {
  const feature={...score,drumTime:{s:500,e:1750}};
  const clock={track:'42',position:460,speed:1,playing:true,feature};
  const tap=scoreTap(clock,()=>assert.fail('有效缓存不应请求'));
  tap.start();
  const read=(time,position,playing=true)=>{
    Object.assign(clock,{position,playing});
    return lastImpact(tap,time);
  };
  assert.equal(read(0,460).strength,0);
  assert.equal(read(20,480).strength,0);
  const first=read(60,520);
  assert.ok(first.strength>.5 && Math.abs(first.age-.02)<.001);
  assert.equal(tap.read(60).waves[3],0,'进鼓段前的拍点仍静音');
  assert.equal(read(80,0).strength,0);
  assert.equal(read(100,520).strength,0,'向前定位');
  assert.equal(read(120,540).strength,0);
  assert.equal(read(140,480,false).strength,0);
  assert.equal(read(160,520).strength,0,'暂停后恢复');
});

for (const [name,beat,expected] of [
  ['仅有拍号',{beatsPerBar:4},1],
  ['时标无效',{downbeatCompressed:'0,500,'},1],
  ['时标有效',score.beat,0],
]) {
  test('缓存'+name+'时按需请求一次并播放节拍', async () => {
    const clock={track:'42',position:440,speed:1,playing:true,feature:{...score,beat}};
    let attempts=0;
    const tap=scoreTap(clock,async()=>{
      attempts++;
      return {ok:true,json:async()=>({data:[score]})};
    });
    tap.start();tap.read(0);tap.read(10);
    await new Promise(resolve=>setImmediate(resolve));
    assert.equal(attempts,expected);
    tap.read(20);
    clock.position=520;
    assert.ok(lastImpact(tap,100).strength>.5);
    tap.stop();tap.start();tap.read(120);
    assert.equal(attempts,expected);
  });
}
