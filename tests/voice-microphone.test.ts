import assert from 'node:assert/strict';
import {test} from 'node:test';
import {openVoiceMicrophone} from '../desktop/renderer/src/voice-microphone.js';
import {PlaybackMeter,PauseDetector,PlaybackSpeechFilter} from '../desktop/renderer/src/voice-audio.js';

function input(echoCancellation:boolean|string|undefined,state='live'){
 const requests:MediaStreamConstraints[]=[];
 let stopped=0;
 const track={readyState:state,getSettings:()=>({echoCancellation}),stop(){stopped++;}};
 const stream={getAudioTracks:()=>[track],getTracks:()=>[track]} as unknown as MediaStream;
 const devices={async getUserMedia(options:MediaStreamConstraints={}){requests.push(options);return stream;}};
 return {devices,requests,stopped:()=>stopped};
}

test('voice strip suppresses system playback by default and accepts speaker input only for that recording',async()=>{
 for(const mode of ['control','conversation'] as const){
  for(const hear of [false,true,false,undefined]){
   const echo=hear===undefined?true:hear?false:'all';
   const d=input(echo);
   const mic=await openVoiceMicrophone(d.devices,new AbortController().signal,mode,hear);
   assert.deepEqual(d.requests,[{audio:{channelCount:1,noiseSuppression:mode!=='control'||hear!==true,autoGainControl:mode!=='control',
    echoCancellation:hear===undefined?true:{exact:echo}}}]);
   assert.equal(d.stopped(),0);
   const pcm=Int16Array.of(-32768,-120,0,120,32767);
   mic.prepare?.(pcm);
   assert.deepEqual([...pcm],mode==='control'&&hear===true?[-32768,-357,0,357,32767]:[-32768,-120,0,120,32767]);
   mic.release();
   assert.equal(d.stopped(),1);
  }
 }
});

test('外放模式下的稳定底噪不能开启或拖住一轮，短暂停顿和原始识别音频保持不变',()=>{
 const meter=new PlaybackMeter();
 let detector=new PauseDetector(650);
 for(let i=0;i<12;i++)detector.push(meter.measure(new Int16Array(320),false),false,true);
 const feed=(voice:boolean)=>{
  const pcm=Int16Array.from({length:320},(_,i)=>Math.round(650*Math.sin(Math.PI*i/8)+(voice?2200*Math.sin(Math.PI*i/5):0)));
  const copy=pcm.slice();
  const end=detector.push(meter.measure(pcm,detector.started),false,true);
  assert.deepEqual(pcm,copy);
  return end;
 };
 for(let turn=0;turn<2;turn++){
  for(let i=0;i<70;i++)assert.equal(feed(false),false);
  assert.equal(detector.started,false);
  for(let i=0;i<90;i++)assert.equal(feed(i<30||i>=40),false);
  assert.equal(detector.started,true);
  for(let i=0;i<64;i++)assert.equal(feed(false),false);
  assert.equal(feed(false),true);
  assert.equal(detector.silentMs,1300);
  detector=detector.next();
 }
});

test('低电平预热后噪声抬升不会误触发，语音中底噪升高后仍能正常断句',()=>{
 let seed=338;
 for(const speaking of [false,true]){
  const meter=new PlaybackMeter(),detector=new PauseDetector(650);
  const feed=(level:number,voice=false)=>{
   const pcm=Int16Array.from({length:320},(_,i)=>{
    seed=seed*16807%2147483647;
    return (seed/2147483647*2-1)*level+(voice?2400*Math.sin(Math.PI*i/40):0);
   });
   return detector.push(meter.measure(pcm,detector.started),false,true);
  };
  for(let i=0;i<20;i++)feed(12);
  if(speaking)for(let i=0;i<85;i++)assert.equal(feed(200,true),false);
  assert.equal(detector.started,speaking);
  const ended=Array.from({length:120}).some(()=>feed(1700));
  assert.equal(ended,speaking);
  assert.equal(detector.started,speaking);
 }
});

test('voice strip refuses missing, weakened or ignored echo settings without a second capture',async()=>{
 for(const [hear,actual] of [[false,true],[false,false],[false,'remote-only'],[false,undefined],[true,'all']] as const){
  const d=input(actual);
  await assert.rejects(openVoiceMicrophone(d.devices,new AbortController().signal,'control',hear),/voice_echo_unavailable/);
  assert.equal(d.stopped(),1);
  assert.equal(d.requests.length,1);
 }
 const d=input('all','ended');
 await assert.rejects(openVoiceMicrophone(d.devices,new AbortController().signal,'control',false),/voice_recorder_unavailable/);
 assert.equal(d.stopped(),1);
});

test('microphone cancellation while requesting permission releases a late stream and never reopens it',async()=>{
 const d=input('all'),controller=new AbortController();
 const opening=openVoiceMicrophone(d.devices,controller.signal,'control',false);
 controller.abort();
 await assert.rejects(opening,{name:'AbortError'});
 await assert.rejects(openVoiceMicrophone(d.devices,controller.signal,'control',true),{name:'AbortError'});
 assert.equal(d.stopped(),1);
 assert.equal(d.requests.length,1);
});

test('unsupported echo constraints are distinct from an OS microphone denial',async()=>{
 for(const name of ['OverconstrainedError','NotAllowedError']){
  const error=new DOMException('microphone',name);
  const devices={async getUserMedia():Promise<MediaStream>{throw error;}};
  await assert.rejects(openVoiceMicrophone(devices,new AbortController().signal,'control',false),
   name==='NotAllowedError'?{name}:/voice_echo_unavailable/);
 }
});

test('外放转写抑制低频、限制峰值并跨数据包保持连续，不跨语段复用',()=>{
 const tone=(hz:number,amplitude:number)=>Int16Array.from({length:3200},(_,i)=>Math.round(amplitude*Math.sin(2*Math.PI*hz*i/16000)));
 const peak=(samples:Int16Array)=>Math.max(...samples.map(v=>Math.abs(v)));
 const low=tone(40,1000),voice=tone(700,1000),packets=voice.slice();
 new PlaybackSpeechFilter().apply(low);
 new PlaybackSpeechFilter().apply(voice);
 assert.ok(peak(low.slice(640))<300);
 assert.ok(peak(voice)>2600);
 const filter=new PlaybackSpeechFilter();
 for(const p of [packets.subarray(0,640),packets.subarray(640,2240),packets.subarray(2240)])filter.apply(p);
 assert.deepEqual(packets,voice);
 const loud=tone(410,32767);
 filter.apply(loud);
 assert.ok(peak(loud)<=28501);
 const quiet=new Int16Array(320);
 new PlaybackSpeechFilter().apply(quiet);
 assert.equal(peak(quiet),0);
});

test('外放转写仅从稳定的无声前导估计噪声，保留弱元音和原始缓冲区',()=>{
 let seed=17;
 const lead=Array.from({length:25},()=>Int16Array.from({length:320},()=>{
  seed=(Math.imul(1664525,seed)+1013904223)>>>0;
  return (seed/2**32-.5)*960;
 }));
 const original=lead.map(x=>x.slice());
 const tone=Int16Array.from({length:320},(_,i)=>Math.round(350*Math.sin(2*Math.PI*200*i/16000)));
 const stream=()=>Int16Array.from([...lead.flatMap(x=>Array.from(x)),...tone]);
 const full=stream(),quiet=stream(),short=stream(),voiced=stream();
 new PlaybackSpeechFilter().apply(full);
 new PlaybackSpeechFilter(lead).apply(quiet);
 new PlaybackSpeechFilter(lead.slice(0,8)).apply(short);
 new PlaybackSpeechFilter(lead.map(()=>tone)).apply(voiced);
 const power=(x:Int16Array)=>x.reduce((a,v)=>a+v*v,0);
 assert.deepEqual(lead,original);
 assert.deepEqual(short,full);
 assert.deepEqual(voiced,full);
 assert.ok(power(quiet.subarray(1600,6400))<.12*power(full.subarray(1600,6400)));
 assert.ok(power(quiet.subarray(1600,6400))>0);
 assert.ok(power(quiet.slice(-180))>.95*power(full.slice(-180)));
});

test('外放前导的偶发周期不放大房间底噪，保留同音量的高频辅音，分包不改变结果',()=>{
 let seed=29;
 const noise=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/2**32-.5);
 const lead=Array.from({length:25},(_,n)=>Int16Array.from({length:320},(_,i)=>
  400*Math.sin(2*Math.PI*219*(320*n+i)/16000)+690*noise()));
 const consonant=Int16Array.from({length:320},()=>1100*noise());
 const raw=Int16Array.from([...lead.flatMap(frame=>Array.from(frame)),...consonant]);
 const spoken=raw.slice(),split=raw.slice();
 new PlaybackSpeechFilter(lead).apply(spoken);
 const filter=new PlaybackSpeechFilter(lead);
 for(let i=0;i<split.length;i+=640)filter.apply(split.subarray(i,i+640));
 assert.deepEqual(spoken,split);
 new PlaybackSpeechFilter().apply(raw);
 const power=(x:Int16Array)=>x.reduce((a,v)=>a+v*v,0);
 assert.ok(power(spoken.subarray(1600,6400))<.1*power(raw.subarray(1600,6400)));
 assert.ok(power(spoken.slice(-180))>.9*power(raw.slice(-180)));
});

test('短促无调辅音接元音不抬高整句底噪，持续噪声与单次脉冲仍不开口',()=>{
 for(const mode of ['word','noise','pulse','expired']){
  let seed=42;
  const meter=new PlaybackMeter(),detector=new PauseDetector(650);
  const feed=(level:number,pitch=0)=>{
   const raw=Int16Array.from({length:320},(_,i)=>{
    seed=seed*16807%2147483647;
    return level*(seed/2147483647*2-1)+(pitch?2580*Math.sin(2*Math.PI*i/pitch):0);
   });
   const copy=raw.slice();
   detector.push(meter.measure(raw,detector.started),false,true);
   assert.deepEqual(raw,copy);
  };
  for(let i=0;i<25;i++)feed(290);
  for(let i=0;i<6;i++)feed(1640);
  assert.equal(detector.started,false);
  if(mode==='expired')for(let i=0;i<21;i++)feed(1640);
  for(let i=0;i<10;i++){
   if(mode==='word'||mode==='expired'||mode==='pulse'&&i===1)feed(50,72+2*i);
   else feed(1640);
  }
  assert.equal(detector.started,mode==='word',mode);
 }
});
