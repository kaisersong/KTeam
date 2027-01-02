import assert from 'node:assert/strict';
import {test} from 'node:test';
import {ReadbackEcho} from '../desktop/renderer/src/voice-echo.js';

// Render at the two device rates independently, including sub-sample
// acoustic delay. Avoid a single repeating tone with ambiguous alignment.
function speech(t:number){
 if(t<0||t>=1)return 0;
 const phase=2*Math.PI*(157*t+109*t*t)+.8*Math.sin(65*t);
 return 8000*Math.sin(phase)+3000*Math.sin(2*phase)+1800*Math.sin(3700*t+19*Math.sin(28*t));
}
const source=Int16Array.from({length:24000},(_,i)=>Math.round(speech(i/24000)));
const frame=(start:number,gain:number)=>Int16Array.from({length:320},(_,i)=>Math.round(gain*speech((start+i)/16000)));
const voice=Int16Array.from({length:320},(_,i)=>Math.round(3500*Math.sin(.136*i+.0003*i*i)+2050*Math.sin(.27*i)));
const rms=(x:Int16Array)=>Math.sqrt(x.reduce((sum,n)=>sum+n*n,0)/x.length);

test('本机回读按实际延迟和音量相减，保留跨帧起止并适应极性反转',()=>{
 const original=source.slice(),echo=new ReadbackEcho(source);
 for(const [start,delay,gain] of [
  [-113,587,.08],[997,321,1.2],[4801.375,1411,.33],[8139,4069,-.6],
  [11271,5099,.015],[15847,1522,.4],
 ] as const){
  const mic=frame(start,gain),before=rms(mic);
  echo.filter(mic,(start+delay)/16000);
  assert.ok(rms(mic)<before*.035,`start=${start}, delay=${delay}, gain=${gain}`);
 }
 assert.deepEqual(source,original);
});

test('无关人声、静音、参考音缺失、超时和未开始的音频都原样通过',()=>{
 const echo=new ReadbackEcho(source);
 for(const [detector,mic,time] of [
  [echo,voice.slice(),.66],[echo,new Int16Array(320),.82],
  [new ReadbackEcho(new Int16Array(24000)),voice.slice(),.56],
  [new ReadbackEcho(new Int16Array()),voice.slice(),.09],
  [echo,frame(0,.2),-.01],[echo,frame(15680,.6),1.34],
  [echo,frame(0,.2),Number.NaN],
 ] as const){
  const original=mic.slice();
  detector.filter(mic,time);
  assert.deepEqual(mic,original);
 }
});

test('同时说话和尾音处的插话不被截断，轻声插话保留在相减后的信号里',()=>{
 const echo=new ReadbackEcho(source);
 for(const at of [7284,15837]){
  const mixed=frame(at,.36).map((x,i)=>x+voice[i]!);
  const original=mixed.slice();
  echo.filter(mixed,(at+1251)/16000);
  assert.deepEqual(mixed,original);
  const quiet=voice.map((x,i)=>i>=145?Math.round(x*.09):0);
  const near=frame(at,.8).map((x,i)=>x+quiet[i]!);
  echo.filter(near,(at+1251)/16000);
  assert.ok(rms(near.map((x,i)=>x-quiet[i]!))<rms(quiet)*.18);
 }
});

test('稀疏采样巧合与直流偏移不能单独触发回声消除',()=>{
 const mic=frame(7219,.6).map((x,i)=>i%7===0?x:voice[i]!);
 const original=mic.slice();
 new ReadbackEcho(source).filter(mic,.55);
 assert.deepEqual(mic,original);
 const biased=voice.map(x=>200+Math.round(x/200));
 const before=biased.slice();
 new ReadbackEcho(new Int16Array(24000).fill(300)).filter(biased,.55);
 assert.deepEqual(biased,before);
});
