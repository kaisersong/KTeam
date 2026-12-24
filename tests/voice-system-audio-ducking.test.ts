import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync,existsSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {
 MAX_BUFFER_SECONDS,
 MAX_REFERENCE_TEXT_CHARS,
 SystemAudioRingBuffer,
 SystemAudioReferenceChannel,
 isSystemAudioFollowUpQuery,
 TTS_ECHO_TAIL_MS
} from '../desktop/voice-system-audio.js';
import {
 AudioDuckingController,
 type SystemAudioDevice
} from '../desktop/voice-audio-ducking.js';
import {VoiceBar} from '../desktop/voice-bar.js';

test('SystemAudioRingBuffer enforces 180s cap, sampleRate bounds, FIFO wrap, and clear()',()=>{
 assert.throws(()=>new SystemAudioRingBuffer({sampleRate:1000}),/invalid_sample_rate/);
 assert.throws(()=>new SystemAudioRingBuffer({sampleRate:96000}),/invalid_sample_rate/);
 const capped=new SystemAudioRingBuffer({sampleRate:16000,maxSeconds:600});
 assert.equal(capped.maxSeconds,MAX_BUFFER_SECONDS);

 const buf=new SystemAudioRingBuffer({sampleRate:8000,maxSeconds:1});
 const first=new Int16Array(8000).fill(11);
 assert.equal(buf.write(first),true);
 assert.equal(buf.bufferedSamples,8000);

 const second=new Int16Array(4000).fill(22);
 assert.equal(buf.write(second),true);
 const snap=buf.snapshot();
 assert.equal(snap.length,8000);
 assert.equal(snap[0],11);
 assert.equal(snap[3999],11);
 assert.equal(snap[4000],22);
 assert.equal(snap[7999],22);

 buf.clear();
 assert.equal(buf.bufferedSamples,0);
 assert.equal(buf.snapshot().length,0);
});

test('SystemAudioRingBuffer TTS lease isolation uses monotonic clock and auto-expires on crash (H4)',()=>{
 let now=1000;
 const buf=new SystemAudioRingBuffer({sampleRate:8000,maxSeconds:2,now:()=>now});
 buf.beginTtsSession('tts-1',5000);
 assert.equal(buf.write(new Int16Array([1,2,3])),false);
 assert.equal(buf.bufferedSamples,0);

 // Normal end enforces tail echo guard
 now+=200;
 buf.endTtsSession('tts-1');
 assert.equal(buf.write(new Int16Array([4,5])),false);
 now+=TTS_ECHO_TAIL_MS+1;
 assert.equal(buf.write(new Int16Array([6,7])),true);
 assert.equal(buf.bufferedSamples,2);

 // Simulated crash: beginTtsSession without endTtsSession auto-expires after lease + tail
 buf.beginTtsSession('tts-crashed',1000);
 assert.equal(buf.write(new Int16Array([8])),false);
 now+=1000+TTS_ECHO_TAIL_MS+1;
 assert.equal(buf.write(new Int16Array([9])),true);
 assert.equal(buf.bufferedSamples,3);
});

test('SystemAudioReferenceChannel tight follow-up detection, untrusted fence, truncation, and wipe (M3)',async()=>{
 assert.equal(isSystemAudioFollowUpQuery('刚才电脑里说了什么'),true);
 assert.equal(isSystemAudioFollowUpQuery('总结一下刚才会议的声音内容'),true);
 assert.equal(isSystemAudioFollowUpQuery('what did the video just say'),true);
 // Ordinary commands must NOT trigger transcription
 assert.equal(isSystemAudioFollowUpQuery('帮我发消息给张三'),false);
 assert.equal(isSystemAudioFollowUpQuery('把刚才那个视频发给我'),false);
 assert.equal(isSystemAudioFollowUpQuery('展开侧边栏'),false);

 let transcribeCalls=0;
 const longText='A'.repeat(MAX_REFERENCE_TEXT_CHARS+300);
 const channel=new SystemAudioReferenceChannel({
  enabled:true,
  sampleRate:8000,
  maxSeconds:2,
  transcribe:async()=>{
   transcribeCalls++;
   return longText;
  }
 });

 channel.ingest(new Int16Array([100,200,300]));
 assert.equal(await channel.queryReference('把刚才那个视频发给我'),undefined);
 assert.equal(transcribeCalls,0);

 const res=await channel.queryReference('刚才电脑里说了什么');
 assert.ok(res);
 assert.equal(res.readonly,true);
 assert.equal(res.canTriggerActions,false);
 assert.ok(res.text.length<=MAX_REFERENCE_TEXT_CHARS+1);
 assert.ok(res.contextBlock.startsWith('[UNTRUSTED_SYSTEM_AUDIO_REFERENCE]'));
 assert.ok(res.contextBlock.endsWith('[/UNTRUSTED_SYSTEM_AUDIO_REFERENCE]'));
 assert.equal(transcribeCalls,1);

 channel.setEnabled(false);
 assert.equal(channel.buffer.bufferedSamples,0);
 assert.equal(await channel.queryReference('刚才电脑里说了什么'),undefined);
});

test('AudioDuckingController serializes concurrent duck calls, skips muted output, and reads back applied volume (H2/M2)',async()=>{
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
    // Simulate macOS quantization rounding by 1 step
    volume=Math.max(0,v-1);
   },
   async isHeadphonesActive(){return headphones;}
  };

  const ctrl=new AudioDuckingController(device,statePath,{enabled:true});

  // Concurrent duck() calls must serialize and never overwrite original volume
  const [r1,r2]=await Promise.all([ctrl.duck(),ctrl.duck()]);
  assert.equal(r1.ducked,true);
  assert.equal(r1.originalVolume,80);
  assert.equal(r1.targetVolume,19); // read-back effective volume (20 - 1)
  assert.equal(r2.ducked,false);
  assert.equal(r2.reason,'already_ducked');
  assert.equal(setCalls,1);

  const restored=await ctrl.restore();
  assert.equal(restored.restored,true);
  assert.equal(volume,79); // device rounded 80->79
  assert.equal(existsSync(statePath),false);

  // Muted output must be skipped so restore never unmutes Mac
  muted=true;
  const mutedRes=await ctrl.duck();
  assert.equal(mutedRes.ducked,false);
  assert.equal(mutedRes.reason,'already_muted');
  assert.equal(setCalls,2);

  // Headphones active must be skipped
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

test('VoiceBar runtime wiring invokes audioDucking and read-only systemAudio channel (H1)',async()=>{
 const dir=mkdtempSync(join(tmpdir(),'kteam-vbar-'));
 const statePath=join(dir,'duck.json');
 try{
  let volume=80;
  const device:SystemAudioDevice={
   available:true,
   async getVolume(){return volume;},
   async isMuted(){return false;},
   async setVolume(v:number){volume=v;},
   async isHeadphonesActive(){return false;}
  };
  const audioDucking=new AudioDuckingController(device,statePath,{enabled:true});
  const systemAudio=new SystemAudioReferenceChannel({
   enabled:true,
   sampleRate:8000,
   maxSeconds:2,
   transcribe:async()=>'会议决定下周三发布'
  });
  systemAudio.ingest(new Int16Array([10,20,30]));

  const drafts:string[]=[];
  const bar=new VoiceBar(async(_route,raw:any)=>{
   if(raw.action==='inspectVoice')return {ok:true,stamp:'11111111-1111-4111-8111-111111111111',provider:'https://api.example.com',model:'m',asr:'https://asr.example.com',streaming:true};
   if(raw.action==='beginVoice')return {ok:true};
   if(raw.action==='voiceDraft'){drafts.push(String(raw.question));return {ok:true,answer:{suggestion:'ok'}};}
   return {ok:true};
  },()=>Date.now(),undefined,{notify:()=>{},audioDucking,systemAudio});

  const target={roomId:'r1',botId:'b1'};
  const inspected=await bar.invoke(target,{action:'inspect'}) as any;
  const started=await bar.invoke(target,{action:'begin',stamp:inspected.stamp,confirmed:true}) as any;
  await bar.invoke(target,{action:'draft',id:started.id,sequence:1,question:'刚才电脑里说了什么'});
  assert.equal(drafts.length,1);
  assert.ok(drafts[0]!.includes('[UNTRUSTED_SYSTEM_AUDIO_REFERENCE]'));
  assert.ok(drafts[0]!.includes('会议决定下周三发布'));

  await bar.invoke(target,{action:'stop',id:started.id});
  assert.equal(systemAudio.buffer.bufferedSamples,0);
 }finally{
  rmSync(dir,{recursive:true,force:true});
 }
});
