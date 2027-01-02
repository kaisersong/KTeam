import type {PhoneFrame} from '../../voice-phone-contract';
import {messageDisplayText} from '../../../src/protocol/message-attachments';
import {api,type Message} from './api';
import {base64,microphone,utterance} from './voice-capture';
import {PauseDetector} from './voice-audio';
import {boostQuietSpeech} from './voice-microphone';
import {ReadbackEcho} from './voice-echo';
import {SpokenInterruption} from './voice-interruption';
import {speechSupported} from './platform';

type Target={roomId:string;botId:string};
type Chat=()=>{messages:Message[];refresh:()=>Promise<void>};
type Update=Partial<Pick<PhoneFrame,'user'|'reply'|'turn'|'phase'|'level'|'realtime'>>;
type Events={
 signal:AbortSignal;closing:Promise<boolean>[];phoneId?:string;
 update:(value:Update)=>void;fail:(e:unknown)=>void;muted:()=>boolean;
 onMute?:(callback:()=>void)=>void;
};

function volume(samples:Int16Array){
 let energy=0;
 for(const sample of samples)energy+=sample*sample;
 return Math.min(1,Math.round(Math.sqrt(energy/samples.length)/64)/64);
}

function listen(events:Events,receive:(pcm:Int16Array)=>void){
 const {signal,phoneId,closing}=events;
 let last=0;
 return microphone(signal,pcm=>{
  if(signal.aborted)return;
  if(phoneId&&!events.muted()&&performance.now()-last>=75){
   last=performance.now();events.update({level:volume(pcm)});
  }
  receive(pcm);
 },()=>events.fail(Error('voice_recorder_unavailable')),'conversation',undefined,phoneId?{id:phoneId,closing}:undefined);
}

function playback(events:Events){
 const context=new AudioContext({sampleRate:24000});
 const sources=new Set<AudioBufferSourceNode>();
 let next=0;
 let echo:{reference:ReadbackEcho;start:number;until:number}|undefined;
 let detector:SpokenInterruption|undefined;
 let afterPause=0,confirmed=0;
 let paused:Promise<void>|undefined,timer:ReturnType<typeof setTimeout>|undefined;
 const release=()=>{
  detector=undefined;afterPause=0;confirmed=0;clearTimeout(timer);
  if(!paused)return;
  const pending=paused;paused=undefined;
  void pending.then(()=>{
   if(!events.signal.aborted&&!paused)return context.resume();
  }).catch(error=>{if(!events.signal.aborted)events.fail(error);});
 };
 const stop=()=>{
  for(const node of sources){node.onended=null;node.stop();}
  sources.clear();next=0;echo=undefined;release();
 };
 events.signal.addEventListener('abort',()=>{
  stop();events.closing.push(context.close().then(()=>true,()=>false));
 },{once:true});
 const play=(audio:string,local=false)=>{
  const bytes=Uint8Array.from(atob(audio),c=>c.charCodeAt(0)),samples=new Int16Array(bytes.buffer);
  const buffer=context.createBuffer(1,samples.length,24000),channel=buffer.getChannelData(0);
  // Keep some acoustic headroom for the near speaker during local speech.
  const scale=(local ? .68 : 1)/32768;
  for(let i=0;i<samples.length;i++)channel[i]=samples[i]!*scale;
  const node=context.createBufferSource();node.buffer=buffer;node.connect(context.destination);
  sources.add(node);node.onended=()=>{
   if(sources.delete(node)&&!sources.size){
    release();events.update({phase:'listening',realtime:true,level:0});
   }
  };
  next=Math.max(context.currentTime+.015,next);
  if(local)echo={reference:new ReadbackEcho(samples),start:next,until:next+buffer.duration+.32};
  node.start(next);next+=buffer.duration;
  events.update({phase:'speaking',level:volume(samples)});
 };
 return {stop,play,get playing(){return sources.size>0;},
  microphone(frame:Int16Array){
   // Feed the same output reference to Chromium's AEC for both voice
   // paths. Filter any remaining matching local audio, including its tail.
   if(echo&&context.currentTime>echo.until)echo=undefined;
   echo?.reference.filter(frame,context.currentTime-echo.start);
   if(confirmed>0){
    // An interruption picked up at a distance can be much quieter than
    // the preceding question. Use bounded gain only after a second voiced
    // onset with the output silent. Stop at the next turn or after 2 s.
    confirmed--;
    boostQuietSpeech(frame);
    return;
   }
   if(!sources.size)return;
   if(paused){
    // A delayed ASR start must not let the answer resume over a person
    // who is still speaking. Ignore the acoustic tail, then require a
    // fresh syllable independent of the one that triggered the pause.
    if(echo&&++afterPause>7&&(detector??=new SpokenInterruption(80)).push(frame)){
     stop();confirmed=100;
     timer=setTimeout(()=>{
      if(!events.signal.aborted)events.update({phase:'listening',level:0});
     },2000);
    }
    return;
   }
   if(context.state!=='running')return;
   if(!(detector??=new SpokenInterruption(80)).push(frame))return;
   // Pause the output clock only. A false alarm resumes at the same sample.
   detector=undefined;
   paused=context.suspend().catch(()=>{});
   events.update({phase:'hearing'});
   timer=setTimeout(()=>{
    release();
    if(sources.size&&!events.signal.aborted)events.update({phase:'speaking'});
   },640);
  },
  muted(){detector=undefined;},
 };
}

function retryDelay(signal:AbortSignal,ms:number){
 return new Promise<void>(resolve=>{
  const done=()=>{clearTimeout(timer);signal.removeEventListener('abort',done);resolve();};
  const timer=setTimeout(done,ms);
  signal.addEventListener('abort',done,{once:true});
 });
}

async function duplex(config:any,events:Events,{roomId,botId}:Target){
 const {signal,fail,update}=events;
 const player=playback(events);
 let windowAnswer=false,spoken=false,muteRevision=0;
 let sequence=0,interrupt=0,waiting=false,user='',reply='',quiet:ReturnType<typeof setTimeout>|undefined;
 let id='',turn=0,fresh=false,attempt=0,connectedAt=0;
 let opening:Promise<{id:string}>|undefined,closing=Promise.resolve(true);
 const queue:Int16Array[]=[];
 const clear=()=>{for(const frame of queue)frame.fill(0);queue.length=0;player.muted();};
 const close=()=>{
  id='';
  // One close per connection, including a late successful handshake. A
  // hangup during recovery also waits for the previous close to finish.
  if(opening){
   closing=opening.then(({id})=>api.voiceDuplex({action:'end',id}).then(()=>true),()=>true).catch(()=>false);
   opening=undefined;
  }
  return closing;
 };
 signal.addEventListener('abort',()=>{
  clear();clearTimeout(quiet);
  events.closing.push(close());
 },{once:true});
 const connect=async(reason?:unknown)=>{
  const recovering=!!id;
  if(recovering){
   clear();player.stop();windowAnswer=spoken=false;clearTimeout(quiet);
   if(!await close())throw Error('voice_call_failed');
  }
  while(!signal.aborted){
   if(reason){
    const code=(reason as Error).message;
    if(code==='voice_call_rejected')throw Error('voice_call_failed');
    if(code!=='voice_call_failed'&&code!=='voice_request_timeout')throw reason;
    const delay=[250,900][attempt++];
    if(delay===undefined)throw Error('voice_call_failed');
    update({phase:'connecting',level:0});
    await retryDelay(signal,delay);
    if(signal.aborted)return;
   }
   try{
    opening=api.voiceDuplex({action:'start',roomId,botId,expectedRevision:config.revision});
    const session=await opening;
    if(signal.aborted)return;
    id=session.id;sequence=interrupt=0;connectedAt=performance.now();
    if(recovering){
     fresh=true;user=reply='';
     update({phase:'listening',turn:++turn,user,reply,level:0});
    }
    return;
   }catch(e){reason=e;}
  }
 };
 await connect();
 if(signal.aborted)return;
 const exchange=async()=>{
  if(!id||waiting||signal.aborted)return;
  const muted=events.muted(),revision=muteRevision;
  if(!muted&&queue.length<3)return;
  waiting=true;
  const frames=queue.splice(0,10);
  const pcm=new Int16Array(muted?0:frames.length*320);
  if(!muted)frames.forEach((frame,i)=>pcm.set(frame,i*320));
  try{
   const packet=await api.voiceDuplex({id,action:'audio',sequence:sequence++,pcm:base64(new Uint8Array(pcm.buffer)),muted});
   if(signal.aborted||packet.interrupt<interrupt)return;
   // A handshake alone doesn't count as recovery on a flapping link.
   if(attempt&&performance.now()-connectedAt>=15_000)attempt=0;
   const started=packet.interrupt!==interrupt;
   if(started||windowAnswer!==!!packet.windowAnswer){
    player.stop();spoken=false;windowAnswer=!!packet.windowAnswer;
   }
   if(started){interrupt=packet.interrupt;if(!fresh)turn++;}
   // Both sides are snapshots. A changed interrupt is a new caption pair,
   // including when the same words are spoken twice.
   if(started||user!==packet.user||reply!==packet.reply){
    clearTimeout(quiet);
    fresh=false;user=packet.user;reply=packet.reply;
    const phase=player.playing?'speaking':reply?'listening':'hearing';
    update({turn,user,reply,phase,realtime:true});
    if(phase==='hearing'&&events.phoneId)quiet=setTimeout(()=>{
     if(!signal.aborted&&!player.playing)update({phase:user?'thinking':'listening'});
    },650);
   }
   // The one-shot readback can arrive many snapshots after its caption.
   // Do not replay it on an ASR revision or across a mute/unmute cycle.
   if(packet.audio&&windowAnswer){
    if(!spoken&&reply&&!muted&&!events.muted()&&revision===muteRevision){
     spoken=true;clearTimeout(quiet);
     try{player.play(packet.audio,true);}
     catch{player.stop();update({phase:'listening',level:0});}
    }
   }else if(packet.audio){clearTimeout(quiet);player.play(packet.audio);}
  }catch(e){
   if(!signal.aborted)await connect(e).catch(fail);
  }finally{
   waiting=false;
   // The next complete batch may already be waiting after a slow exchange.
   if(!signal.aborted&&!events.muted()&&queue.length>=3)void exchange();
  }
 };
 events.onMute?.(()=>{
  muteRevision++;
  if(windowAnswer){spoken=true;player.stop();update({phase:'listening',level:0});}
  clear();void exchange();
 });
 await listen(events,frame=>{
  // Keep the microphone reservation but never replay audio from an outage.
  if(!id)return;
  if(events.muted()){clear();return;}
  player.microphone(frame);
  queue.push(frame);
  if(queue.length>75)fail(Error('voice_request_timeout'));
  else void exchange();
 });
 if(signal.aborted)return;
 update({phase:'listening',realtime:true});
 const timer=setInterval(()=>{if(events.muted())void exchange();},160);
 signal.addEventListener('abort',()=>clearInterval(timer),{once:true});
}

// A hosted answer often references only its work receipt. A nearby message
// from the same assistant can instead be a reminder or an unrelated reply.
async function phoneAnswer({roomId,botId}:Target,origin:string,active:()=>boolean,inspect:boolean){
 const {messages}=await api.messages({roomId,tail:true,limit:12});
 if(!active())return;
 const sequence=messages.find(m=>m.messageId===origin)?.roomSequence;
 const candidates=messages.filter(m=>(!sequence||m.roomSequence>sequence)&&m.sender.kind==='agent'&&m.sender.logicalAgentId===botId&&
  (!m.roomId||m.roomId===roomId)&&!m.assistantDailyCard&&!m.artifactReplyMessageId&&!m.sourceRef);
 const direct=candidates.find(m=>m.replyToMessageId===origin);
 if(direct)return direct;
 const replies=candidates.filter(m=>!m.replyToMessageId&&m.workRef);
 if(!replies.length&&!inspect)return;
 type Job={roomId:string;originId:string;state:string;results?:{botId:string;messageId:string;taskRef:string}[]};
 const {jobs}:{jobs:Job[]}=await api.workRecords({roomId});
 const work=jobs.filter(job=>job.roomId===roomId&&job.originId===origin);
 const answer=replies.find(m=>work.some(job=>
  job.results?.some(result=>result.botId===botId&&result.messageId===m.messageId&&result.taskRef===m.workRef)));
 if(!answer&&work.length&&work.every(job=>['blocked','stopped','unknown','cancelled','noop','held'].includes(job.state)))
  throw Error('voice_reply_unavailable');
 return answer;
}

function reader(events:Events,roomId:string){
 const {signal,update,fail}=events;
 let speaking='',timer:ReturnType<typeof setTimeout>|undefined;
 let playback:Promise<void>|undefined;
 const finish=(id:string)=>{
  if(speaking===id){speaking='';update({phase:'listening',level:0});}
 };
 const stop=()=>{
  if(!speaking)return;
  const previous=speaking;
  speaking='';clearTimeout(timer);
  if(!speechSupported()){window.speechSynthesis.cancel();return;}
  // A native read can still be opening. Drain it before allowing a new
  // session, and don't cancel speech owned by a different message.
  events.closing.push(Promise.resolve(playback).then(async()=>{
   if((await api.speechStatus()).speakingId===previous)await api.stopSpeech();
  }).then(()=>true,()=>false));
 };
 signal.addEventListener('abort',stop,{once:true});
 return {stop,play(answer:Message,text:string){
  const id=speaking=answer.messageId;
  if(!speechSupported()){
   const line=new SpeechSynthesisUtterance(text);line.lang='zh-CN';
   line.onstart=()=>{if(speaking===id)update({phase:'speaking'});};
   line.onend=()=>finish(id);
   line.onerror=()=>{if(speaking===id)fail(Error('speech_unavailable'));};
   window.speechSynthesis.speak(line);return;
  }
  const check=async()=>{
   try{
    if((await api.speechStatus()).speakingId!==id){finish(id);return;}
    if(speaking===id)timer=setTimeout(check,400);
   }catch(e){if(speaking===id)fail(e);}
  };
  playback=api.readAloud({roomId,messageId:id}).then(()=>{
   if(speaking!==id)return;
   update({phase:'speaking'});
   if(events.phoneId)timer=setTimeout(check,400);
  }).catch(e=>{if(speaking===id)fail(e);});
 }};
}

async function botCall(config:any,events:Events,target:Target,current?:Chat){
 const {signal,fail,update}=events;
 const {roomId,botId}=target;
 if(!config.settings.voice.asrEnabled)throw Error('voice_asr_unconfigured');
 const speech=reader(events,roomId);
 let detector=new PauseDetector(1100),turn:ReturnType<typeof utterance>|undefined;
 let frames:Int16Array[]=[],count=0,number=0,origin='';
 let finishing:'recognizing'|'sending'|undefined;
 let timer:ReturnType<typeof setTimeout>|undefined,deadline:typeof timer;
 const cancelWait=()=>{clearTimeout(timer);clearTimeout(deadline);origin='';};
 const discard=()=>{
  if(turn&&finishing!=='sending'){turn.cancel();events.closing.push(turn.drained());}
  turn=undefined;
  for(const frame of frames)frame.fill(0);
  frames=[];count=0;detector=new PauseDetector(1100);
 };
 signal.addEventListener('abort',()=>{cancelWait();discard();},{once:true});
 events.onMute?.(()=>{
  // Cancel pending recognition. A sent message can still receive its reply.
  if(finishing==='sending'){frames=[];return;}
  if(turn)update({phase:'listening'});
  discard();
 });
 async function check(id:string,attempt=0){
  const active=()=>origin===id&&!signal.aborted;
  if(!active())return;
  try{
   let answer:Message|undefined;
   if(current){
    const messages=current().messages;
    const index=messages.findIndex(m=>m.messageId===id);
    answer=messages.find((m,i)=>m.sender.kind==='agent'&&m.sender.logicalAgentId===botId&&
     (m.replyToMessageId===id||(!m.replyToMessageId&&index>=0&&i>index&&!messages.slice(index+1,i).some(row=>row.sender.kind==='user'))));
   }else answer=await phoneAnswer(target,id,active,attempt%5===4);
   if(!active())return;
   if(!answer){
    timer=setTimeout(()=>void check(id,attempt+1),current?180:Math.min(2000,380+150*attempt));return;
   }
   const text=messageDisplayText(answer);
   if(!text.trim()){
    if(events.phoneId)throw Error('voice_reply_unavailable');
    cancelWait();update({phase:'listening'});return;
   }
   update({reply:text,phase:'listening'});
   speech.play(answer,text);
   cancelWait();
  }catch(e){if(active())fail(e);}
 }
 const submit=async(capture:ReturnType<typeof utterance>)=>{
  finishing='recognizing';frames=[];
  try{
   const text=await capture.finish();
   if(signal.aborted||capture!==turn)return;
   finishing='sending';
   update({user:text,phase:'thinking'});
   const result=await api.send({roomId,text,id:'msg_'+crypto.randomUUID().replaceAll('-','')});
   if(signal.aborted)return;
   if(!result?.messageId)throw Error('voice_reply_unavailable');
   origin=result.messageId;
   if(current)void current().refresh().catch(()=>{});
   else deadline=setTimeout(()=>fail(Error('voice_reply_timeout')),90_000);
   void check(origin);
  }catch(e){
   if(signal.aborted||capture!==turn)return;
   if((e as Error).message==='voice_no_speech')update({phase:'listening'});
   else fail(e);
  }finally{
   if(capture===turn){turn=undefined;count=0;detector=new PauseDetector(1100);}
   finishing=undefined;
  }
 };
 await listen(events,frame=>{
  if(events.muted()){if(!finishing&&(turn||frames.length))discard();return;}
  if(finishing){frames.push(frame);if(frames.length>18)frames.shift();return;}
  const complete=detector.push(frame);
  if(!turn){
   frames.push(frame);if(frames.length>18)frames.shift();
   if(!detector.started)return;
   speech.stop();cancelWait();
   update({reply:'',user:'',turn:++number,phase:'hearing'});
   turn=utterance(config,user=>update({user}),e=>{
    if((e as Error).message==='voice_no_speech'){discard();update({phase:'listening'});}else fail(e);
   });
   for(const item of frames)turn.feed(item);
   count=frames.length;frames=[];
  }else{turn.feed(frame);count++;}
  if(complete||count>=3000)void submit(turn);
 });
 if(!signal.aborted)update({phase:'listening'});
}

export async function openVoiceSession(target:Target,events:Events,current?:Chat){
 const config=await api.integrationSettings();
 if(events.signal.aborted)return;
 const voice=config.settings.voice;
 const realtime=!!voice.hasRealtimeApiKey&&voice.realtimeEnabled!==false;
 events.update({realtime});
 if(realtime)await duplex(config,events,target);
 else await botCall(config,events,target,current);
}
