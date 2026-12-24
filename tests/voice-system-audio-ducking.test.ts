import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {
 AudioDuckingController,
 resolveAudioDuckingEnabled,
 type SystemAudioDevice
} from '../desktop/voice-audio-ducking.js';
import {VoiceBar} from '../desktop/voice-bar.js';

test('AudioDuckingController serializes concurrent ducks, skips muted/headphones, reads back applied volume, and recovers on startup',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'kteam-duck-'));
 const statePath=join(dir,'duck-state.json');
 try{
  let volume=80;
  let muted=false;
  let headphones=false;
  let setCalls=0;
  const device:SystemAudioDevice={
   available:true,
   async getVolume(){return volume;},
   async isMuted(){return muted;},
   async setVolume(v:number){
    setCalls++;
    await new Promise(r=>setTimeout(r,5));
    // Simulate macOS quantization step
    volume=Math.max(0,v-1);
   },
   async isHeadphonesActive(){return headphones;}
  };

  const ctrl=new AudioDuckingController(device,statePath,{enabled:true});

  // Concurrent duck() calls serialize and never overwrite original volume sentinel
  const [r1,r2]=await Promise.all([ctrl.duck(),ctrl.duck()]);
  assert.equal(r1.ducked,true);
  assert.equal(r1.originalVolume,80);
  assert.equal(r1.targetVolume,19);
  assert.equal(r2.ducked,false);
  assert.equal(r2.reason,'already_ducked');
  assert.equal(setCalls,1);

  const restored=await ctrl.restore();
  assert.equal(restored.restored,true);
  assert.equal(volume,79);
  assert.equal(existsSync(statePath),false);

  // Muted output skips ducking so restore never unmutes Mac
  muted=true;
  const mutedRes=await ctrl.duck();
  assert.equal(mutedRes.ducked,false);
  assert.equal(mutedRes.reason,'already_muted');
  assert.equal(setCalls,2);

  // Headphones active skips ducking
  muted=false;
  headphones=true;
  const hpRes=await ctrl.duck();
  assert.equal(hpRes.ducked,false);
  assert.equal(hpRes.reason,'headphones_active');

  // Crash recovery restores original volume
  headphones=false;
  volume=70;
  await ctrl.duck();
  assert.equal(existsSync(statePath),true);
  const restarted=new AudioDuckingController(device,statePath,{enabled:true});
  const recovered=await restarted.recoverOnStartup();
  assert.equal(recovered.restored,true);
  assert.equal(recovered.volume,70);
  assert.equal(existsSync(statePath),false);
 }finally{
  rmSync(dir,{recursive:true,force:true});
 }
});

test('AudioDuckingController keeps persisted sentinel if setVolume fails during restore or recovery (crash-safe)',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'kteam-duck-fail-'));
 const statePath=join(dir,'duck-state.json');
 try{
  let volume=80;
  let failSet=false;
  const device:SystemAudioDevice={
   available:true,
   async getVolume(){return volume;},
   async isMuted(){return false;},
   async setVolume(v:number){
    if(failSet)throw new Error('osascript_timeout');
    volume=v;
   },
   async isHeadphonesActive(){return false;}
  };

  const ctrl=new AudioDuckingController(device,statePath,{enabled:true});
  assert.equal((await ctrl.duck()).ducked,true);
  assert.equal(volume,20);
  assert.equal(existsSync(statePath),true);

  // First restore fails -> sentinel MUST remain on disk
  failSet=true;
  const failedRestore=await ctrl.restore();
  assert.equal(failedRestore.restored,false);
  assert.equal(failedRestore.reason,'device_error');
  assert.equal(existsSync(statePath),true);

  // Recovery after restart succeeds once device responds -> sentinel deleted
  failSet=false;
  const restarted=new AudioDuckingController(device,statePath,{enabled:true});
  const recovered=await restarted.recoverOnStartup();
  assert.equal(recovered.restored,true);
  assert.equal(volume,80);
  assert.equal(existsSync(statePath),false);
 }finally{
  rmSync(dir,{recursive:true,force:true});
 }
});

test('AudioDuckingController honors live resolveEnabled setting toggle and VoiceBar draft-only ducking',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'kteam-vbar-duck-'));
 const statePath=join(dir,'duck.json');
 try{
  let volume=80;
  let settingEnabled=false;
  const device:SystemAudioDevice={
   available:true,
   async getVolume(){return volume;},
   async isMuted(){return false;},
   async setVolume(v:number){volume=v;},
   async isHeadphonesActive(){return false;}
  };
  const audioDucking=new AudioDuckingController(device,statePath,{
   enabled:true,
   resolveEnabled:async()=>settingEnabled
  });

  // Disabled via live settings -> ducking skipped
  assert.equal((await audioDucking.duck()).reason,'disabled');
  assert.equal(volume,80);

  // Enable via live settings -> VoiceBar draft-only audio start/finish ducks & restores
  settingEnabled=true;
  const bar=new VoiceBar(async(_route,raw:any)=>{
   if(raw.action==='inspectVoice')return {ok:true,stamp:'11111111-1111-4111-8111-111111111111',provider:'https://api.example.com',model:'m',asr:'https://asr.example.com',streaming:true};
   if(raw.action==='beginVoice')return {ok:true};
   if(raw.action==='voiceAudio')return raw.packet?.action==='start'?{ok:true,id:'22222222-2222-4222-8222-222222222222'}:{ok:true,text:'hello'};
   return {ok:true};
  },()=>Date.now(),undefined,{notify:()=>{},audioDucking});

  const target={roomId:'r1',botId:'b1'};
  const inspected=await bar.invoke(target,{action:'inspect'}) as any;
  const started=await bar.invoke(target,{action:'begin',stamp:inspected.stamp,confirmed:true}) as any;
  const streamStart=await bar.invoke(target,{action:'audio',id:started.id,packet:{action:'start'}}) as any;
  await new Promise(r=>setTimeout(r,20));
  assert.equal(volume,20);
  await bar.invoke(target,{action:'audio',id:started.id,packet:{action:'finish',id:streamStart.id,sequence:0,pcm:'AA=='}});
  await new Promise(r=>setTimeout(r,20));
  assert.equal(volume,80);
  await bar.invoke(target,{action:'stop',id:started.id});
 }finally{
  rmSync(dir,{recursive:true,force:true});
 }
});

test('resolveAudioDuckingEnabled reads nested settings.voice.audioDucking from api.integrationSettings() response', async () => {
 const dir=mkdtempSync(join(tmpdir(),'kteam-duck-shape-'));
 try{
  assert.equal(resolveAudioDuckingEnabled({revision:'r1',settings:{voice:{audioDucking:false}}}),false);
  assert.equal(resolveAudioDuckingEnabled({revision:'r2',settings:{voice:{audioDucking:true}}}),true);
  assert.equal(resolveAudioDuckingEnabled({revision:'r3',settings:{voice:{}}}),true);
  assert.equal(resolveAudioDuckingEnabled(undefined),true);

  let currentResponse:unknown={revision:'r1',settings:{voice:{audioDucking:false}}};
  let volume=60; const setCalls:number[]=[]; const device:SystemAudioDevice={available:true,async getVolume(){return volume;},async isMuted(){return false;},async setVolume(v:number){setCalls.push(v);volume=v;},async isHeadphonesActive(){return false;}};
  const ducking=new AudioDuckingController(device,join(dir,'duck.json'),{
   resolveEnabled:async()=>resolveAudioDuckingEnabled(currentResponse),
  });
  const disabledResult=await ducking.duck();
  assert.equal(disabledResult.ducked,false);
  assert.equal(disabledResult.reason,'disabled');
  assert.equal(setCalls.length,0);

  currentResponse={revision:'r2',settings:{voice:{audioDucking:true}}};
  const enabledResult=await ducking.duck();
  assert.equal(enabledResult.ducked,true);
  assert.equal(setCalls.length,1);
  await ducking.restore();
 }finally{
  rmSync(dir,{recursive:true,force:true});
 }
});
