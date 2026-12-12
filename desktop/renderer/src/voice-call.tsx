import {useEffect,useRef,useState} from 'react';
import {Mic,MicOff,Phone,PhoneOff,AudioLines} from 'lucide-react';
import {api,explain,type Message} from './api';
import {Modal} from './components';
import {messageDisplayText} from '../../../src/protocol/message-attachments';
import {base64,microphone,utterance} from './voice-capture';
import {PauseDetector} from './voice-audio';
import {speechSupported} from './platform';

type Mode='bot'|'duplex';
type Props={roomId:string;botId:string;name:string;messages:Message[];refresh:()=>Promise<void>};
type Events={signal:AbortSignal;user:(text:string)=>void;reply:(text:string)=>void;status:(text:string)=>void;fail:(e:unknown)=>void;muted:()=>boolean};

function playback(){
 const context=new AudioContext({sampleRate:24000});
 const sources=new Set<AudioBufferSourceNode>();
 let next=0;
 const stop=()=>{for(const node of sources)node.stop();sources.clear();next=0;};
 return {stop,close(){stop();void context.close();},play(audio:string){
  const bytes=Uint8Array.from(atob(audio),c=>c.charCodeAt(0)),samples=new Int16Array(bytes.buffer);
  const buffer=context.createBuffer(1,samples.length,24000),channel=buffer.getChannelData(0);
  for(let i=0;i<samples.length;i++)channel[i]=samples[i]!/32768;
  const node=context.createBufferSource();node.buffer=buffer;node.connect(context.destination);
  sources.add(node);node.onended=()=>sources.delete(node);
  next=Math.max(context.currentTime+.015,next);node.start(next);next+=buffer.duration;
 }};
}

async function duplex(config:any,events:Events,{roomId,botId}:Props){
 const {signal,fail}=events;
 if(!config.settings.voice.hasRealtimeApiKey)throw Error('voice_call_key_required');
 const player=playback();
 signal.addEventListener('abort',player.close,{once:true});
 let sequence=0,interrupt=0,waiting=false;
 const queue:Int16Array[]=[];
 const {id}=await api.voiceDuplex({action:'start',roomId,botId,expectedRevision:config.revision});
 const end=()=>void api.voiceDuplex({action:'end',id}).catch(()=>{});
 if(signal.aborted){end();return;}
 signal.addEventListener('abort',end,{once:true});
 const exchange=async()=>{
  if(waiting||signal.aborted)return;
  const muted=events.muted();
  if(!muted&&queue.length<3)return;
  waiting=true;
  const frames=queue.splice(0,10);
  const pcm=new Int16Array(muted?0:frames.length*320);
  if(!muted)frames.forEach((frame,i)=>pcm.set(frame,i*320));
  try{
   const packet=await api.voiceDuplex({id,action:'audio',sequence:sequence++,pcm:base64(new Uint8Array(pcm.buffer)),muted});
   if(signal.aborted)return;
   if(packet.interrupt!==interrupt){player.stop();interrupt=packet.interrupt;}
   events.user(packet.user);events.reply(packet.reply);
   if(packet.audio)player.play(packet.audio);
  }catch(e){fail(e);}finally{waiting=false;}
 };
 await microphone(signal,frame=>{
  if(events.muted()){queue.length=0;return;}
  queue.push(frame);
  if(queue.length>75)fail(Error('voice_request_timeout'));
  else void exchange();
 },()=>fail(Error('voice_recorder_unavailable')));
 if(signal.aborted)return;
 events.status('通话中 · 可以随时打断');
 const timer=setInterval(()=>{if(events.muted())void exchange();},160);
 signal.addEventListener('abort',()=>clearInterval(timer),{once:true});
}

async function botCall(config:any,events:Events,current:()=>Props){
 const {signal,fail}=events;
 const {roomId,botId}=current();
 if(!config.settings.voice.asrEnabled)throw Error('voice_asr_unconfigured');
 let detector=new PauseDetector(1100),turn:ReturnType<typeof utterance>|undefined;
 let frames:Int16Array[]=[],count=0,finishing=false,speaking='',origin='',pending=false;
 const stopSpeech=()=>{
  if(!speaking)return;
  speaking='';
  if(speechSupported())void api.stopSpeech().catch(()=>{});
  else window.speechSynthesis.cancel();
 };
 const discard=()=>{turn?.cancel();turn=undefined;frames=[];count=0;detector=new PauseDetector(1100);};
 signal.addEventListener('abort',()=>{discard();stopSpeech();},{once:true});
 const submit=async(capture:ReturnType<typeof utterance>)=>{
  finishing=true;frames=[];
  try{
   const text=await capture.finish();
   if(signal.aborted||capture!==turn)return;
   events.user(text);events.status('等待回复…');
   pending=true;
   const result=await api.send({roomId,text,id:'msg_'+crypto.randomUUID().replaceAll('-','')});
   if(signal.aborted)return;
   origin=result.messageId;
   void current().refresh().catch(()=>{});
  }catch(e){
   if(signal.aborted||capture!==turn)return;
   if((e as Error).message==='voice_no_speech')events.status('正在聆听');
   else fail(e);
  }finally{
   if(capture===turn){turn=undefined;count=0;detector=new PauseDetector(1100);}
   pending=false;finishing=false;
  }
 };
 const check=()=>{
  if(!origin||pending||turn||signal.aborted)return;
  const messages=current().messages;
  const index=messages.findIndex(m=>m.messageId===origin);
  const answer=messages.find((m,i)=>m.sender.kind==='agent'&&m.sender.logicalAgentId===botId&&
   (m.replyToMessageId===origin||(!m.replyToMessageId&&index>=0&&i>index&&!messages.slice(index+1,i).some(row=>row.sender.kind==='user'))));
  if(!answer)return;
  origin='';const text=messageDisplayText(answer);
  if(!text.trim())return;
  events.reply(text);events.status('通话中 · 可以随时打断');speaking=answer.messageId;
  if(speechSupported()){
   void api.readAloud({roomId,messageId:answer.messageId}).then(()=>{
    if(!speaking||signal.aborted)void api.stopSpeech().catch(()=>{});
   }).catch(fail);
  }else{
   const line=new SpeechSynthesisUtterance(text);line.lang='zh-CN';
   window.speechSynthesis.speak(line);
  }
 };
 const timer=setInterval(check,180);
 signal.addEventListener('abort',()=>clearInterval(timer),{once:true});
 await microphone(signal,frame=>{
  if(events.muted()){if(!finishing&&(turn||frames.length))discard();return;}
  if(finishing){frames.push(frame);if(frames.length>18)frames.shift();return;}
  const complete=detector.push(frame);
  if(!turn){
   frames.push(frame);if(frames.length>18)frames.shift();
   if(!detector.started)return;
   stopSpeech();events.reply('');events.user('');events.status('正在聆听');
   turn=utterance(config,events.user,e=>{
    if((e as Error).message==='voice_no_speech')discard();else fail(e);
   });
   for(const item of frames)turn.feed(item);
   count=frames.length;frames=[];
  }else{turn.feed(frame);count++;}
  if(complete||count>=3000)void submit(turn);
 },()=>fail(Error('voice_recorder_unavailable')));
 if(!signal.aborted)events.status('正在聆听');
}

export function VoiceCall(props:Props){
 const [open,setOpen]=useState(false),[mode,setMode]=useState<Mode>('bot'),[status,setStatus]=useState('');
 const [error,setError]=useState(''),[user,setUser]=useState(''),[reply,setReply]=useState(''),[muted,setMuted]=useState(false);
 const current=useRef(props);current.current=props;
 const captions=useRef<HTMLDivElement>(null);
 useEffect(()=>{if(captions.current)captions.current.scrollTop=captions.current.scrollHeight;},[user,reply]);
 const active=useRef<AbortController|null>(null),mute=useRef(false);
 const hangup=()=>{
  active.current?.abort();active.current=null;setStatus('');mute.current=false;setMuted(false);
 };
 const close=()=>{hangup();setOpen(false);setUser('');setReply('');setError('');};
 useEffect(()=>{
  const leave=()=>active.current?.abort();
  window.addEventListener('pagehide',leave);
  return ()=>{leave();window.removeEventListener('pagehide',leave);};
 },[]);
 async function start(){
  if(active.current)return;
  const controller=new AbortController(),{signal}=controller;
  active.current=controller;setStatus('正在接通…');setUser('');setReply('');setError('');
  const fail=(e:unknown)=>{
   if(signal.aborted)return;
   hangup();setError((e as Error)?.name==='NotAllowedError'?'请允许 KTeam 使用麦克风':explain(e));
  };
  const events={signal,fail,status:setStatus,user:setUser,reply:setReply,muted:()=>mute.current};
  try{
   const config=await api.integrationSettings();
   if(signal.aborted)return;
   if(mode==='duplex')await duplex(config,events,props);else await botCall(config,events,()=>current.current);
  }catch(e){fail(e);}
 }
 const name=props.name;
 return <>
  <button className="icon-button" title="语音通话" aria-label="语音通话" onClick={()=>{window.dispatchEvent(new Event('kteam:calling'));setMode('bot');setOpen(true);}}><Phone size={18}/></button>
  {open&&<Modal title="语音通话" className="voice-call" onClose={close}>
   {!status&&<div className="voice-modes">{(['bot','duplex'] as const).map(value=><button key={value} type="button" aria-pressed={value===mode} onClick={()=>{setMode(value);setError('');setUser('');setReply('');}}>{value==='bot'?'当前 Bot':'实时对话'}</button>)}</div>}
   <div className="call-center"><AudioLines size={30}/><h3>{name}</h3>
    <p role="status">{status?(muted?'麦克风已静音':status):mode==='bot'?'每次停顿后自动发给当前 Bot，回复会朗读。消息保留在本会话中。':'接通时将成员设定和本单聊最近 12 条对话文字发给实时语音服务。可随时插话，不调用工具，不写入聊天。'}</p></div>
   {error&&<p role="alert" className="flow-error">{error}</p>}
   {(user||reply)&&<div className="call-captions" ref={captions}>{user&&<p><strong>我</strong>{user}</p>}{reply&&<p><strong>{name}</strong>{reply}</p>}</div>}
   <div className="call-actions">{status?<><button className="secondary" aria-pressed={muted} onClick={()=>{mute.current=!muted;setMuted(!muted);}}>{muted?<MicOff size={17}/>:<Mic size={17}/>}{muted?'取消静音':'静音'}</button><button className="primary hangup" onClick={close}><PhoneOff size={17}/>挂断</button></>:<button className="primary" onClick={()=>void start()}><Phone size={17}/>开始通话</button>}</div>
  </Modal>}
 </>;
}
