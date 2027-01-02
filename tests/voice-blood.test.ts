import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {test} from 'node:test';
import {pitchPeriod} from '../src/protocol/voice-pitch.js';
import {createVoiceKernel,measuredEnergy,pauseLimit,startVoiceKernel} from '../desktop/renderer/src/voice-blood.js';

test('内置 Blood 模块来源一致且无导入，PCM 极值、非零均值和重复调用与原检测器相同',()=>{
 execFileSync(process.execPath,['scripts/voice-blood.mjs']);
 const engine=createVoiceKernel();
 assert.throws(()=>engine.energy(new Int16Array(319)),/voice_kernel_frame/);
 assert.throws(()=>engine.pitch(new Int16Array(321),0),/voice_kernel_frame/);
 let seed=1741;
 for(let k=0;k<512;k++){
  const pcm=Int16Array.from({length:320},(_,i)=>{
   seed=(Math.imul(seed,1664525)+1013904223)>>>0;
   if(k<4)return [0,32767,-32768,i%2?32767:-32768][k]!;
   return k%3?Math.sin(2*Math.PI*i/(k%231+8))*23500+k:seed;
  });
  const copy=pcm.slice();
  const mean=k%2?pcm.reduce((a,b)=>a+b,0)/320:0;
  const energy=pcm.reduce((a,b)=>a+b*b,0);
  assert.equal(engine.energy(pcm),energy);
  assert.equal(engine.pitch(pcm,mean),pitchPeriod(pcm,mean));
  assert.deepEqual(pcm,copy);
 }
 assert.equal(startVoiceKernel(),true);
 assert.equal(startVoiceKernel(),true);
 assert.equal(measuredEnergy(new Int16Array([3,4])),25);
 assert.equal(pauseLimit(650,true,25,'utility'),320);
 assert.equal(pauseLimit(650,true,25,'continuation'),2200);
 assert.equal(pauseLimit(650,false,25,'utility'),650);
});
