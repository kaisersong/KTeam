import {useEffect,useRef,useState} from 'react';
import {Mic,MicOff,Phone,PhoneOff,AudioLines,Monitor} from 'lucide-react';
import {explain,type Message} from './api';
import {Modal} from './components';
import {openVoiceSession} from './voice-session';
import {clientPlatform} from './platform';
import {ScreenAssist} from './screen-assist';
import {VoiceAssistEntry} from './voice-assist-entry';

type Props={
 roomId:string;botId:string;name:string;messages:Message[];refresh:()=>Promise<void>;
 assistant?:boolean;external?:boolean;openVoiceSettings?:()=>void;openModelSettings?:()=>void;
 requestAssist?:string;consumeRequest:()=>void;openComputerSettings:()=>void;notice:(message:string)=>void;
 onGoal?:(messageId:string,title:string)=>void;
};

export function VoiceCall(props:Props){
 const [assist,setAssist]=useState(false),[ready,setReady]=useState(false),[switching,setSwitching]=useState(false);
 const transition=useRef(0),closing=useRef<Promise<boolean>[]>([]);
 const supported=clientPlatform()==='mac';
 const [open,setOpen]=useState(false),[status,setStatus]=useState(''),[paused,setPaused]=useState(false);
 const [error,setError]=useState(''),[user,setUser]=useState(''),[reply,setReply]=useState(''),[muted,setMuted]=useState(false);
 const current=useRef(props);current.current=props;
 const captions=useRef<HTMLDivElement>(null);
 useEffect(()=>{if(captions.current)captions.current.scrollTop=captions.current.scrollHeight;},[user,reply]);
 const active=useRef<AbortController|null>(null),mute=useRef(false);
 const hangup=()=>{
  setReady(false);active.current?.abort();active.current=null;setStatus('');mute.current=false;setMuted(false);
 };
 const close=()=>{transition.current++;hangup();setSwitching(false);setAssist(false);setOpen(false);setUser('');setReply('');setError('');};
 async function collaborate(){
  if(!supported||assist||switching)return;
  if(!open){setAssist(true);return;}
  if(!ready||!active.current){props.notice('请在通话接通后再开始屏幕协作。');return;}
  const token=++transition.current;
  setSwitching(true);hangup();setUser('');setReply('');
  let timeout:ReturnType<typeof setTimeout>|undefined;
  const ok=await Promise.race([
   Promise.all(closing.current).then(results=>results.every(Boolean),()=>false),
   new Promise<boolean>(resolve=>{timeout=setTimeout(()=>resolve(false),5000);}),
  ]);
  clearTimeout(timeout);
  if(transition.current!==token)return;
  setSwitching(false);
  if(ok)setAssist(true);
  else setError('无法确认原通话音频流已关闭，未开启屏幕协作。');
 }
 useEffect(()=>{
  if(!props.requestAssist)return;
  props.consumeRequest();
  if(supported)void collaborate();else props.notice('这台设备不支持屏幕协作。');
 },[props.requestAssist]);
 useEffect(()=>{
  const leave=()=>{transition.current++;active.current?.abort();};
  window.addEventListener('pagehide',leave);
  return ()=>{leave();window.removeEventListener('pagehide',leave);};
 },[]);
 const dialing=useRef(false);
 async function start(){
  if(active.current||switching||assist||dialing.current)return;
  if(props.assistant&&!props.external&&window.kteam?.openAssistantPhone){
   dialing.current=true;
   try{
    const result=await window.kteam.openAssistantPhone(props.roomId);
    if(!result.ok)props.notice(result.code==='voice_busy'||result.code==='assist_busy'?
     '请先结束正在进行的录音、通话或协作。':'暂时无法打开小K通话，请稍后重试。');
   }catch{props.notice('暂时无法打开小K通话，请稍后重试。');}
   finally{dialing.current=false;}
   return;
  }
  window.dispatchEvent(new Event('kteam:calling'));
  setOpen(true);setPaused(false);
  const controller=new AbortController(),{signal}=controller;
  active.current=controller;setStatus('正在接通…');setUser('');setReply('');setError('');
  const fail=(e:unknown)=>{
   if(signal.aborted)return;
   hangup();setError((e as Error)?.name==='NotAllowedError'?'请允许 KTeam 使用麦克风':explain(e));
  };
  closing.current=[];
  try{
   await openVoiceSession(props,{
    signal,closing:closing.current,fail,muted:()=>mute.current,
    update:({user,reply,phase,realtime})=>{
     if(signal.aborted)return;
     if(user!==undefined)setUser(user);
     if(reply!==undefined)setReply(reply);
     if(phase==='thinking')setStatus('等待回复…');
     if(phase==='listening'||phase==='hearing')setStatus(realtime?'通话中 · 可以随时打断':'正在聆听 · 停顿后发送到当前聊天');
     if(phase==='speaking')setStatus('通话中 · 可以随时打断');
    },
   },()=>current.current);
   if(!signal.aborted)setReady(true);
  }catch(e){fail(e);}
 }
 const name=props.name;
 return <>
  {supported&&<VoiceAssistEntry notice={props.notice} roomId={props.external?undefined:props.roomId} open={!props.external&&!window.kteam?.openVoiceAssist?()=>void collaborate():undefined}/>}
  {assist&&<ScreenAssist roomId={props.roomId} botId={props.botId} name={name} messages={props.messages} fromCall={open} openComputerSettings={props.openComputerSettings} openVoiceSettings={props.openVoiceSettings} openModelSettings={props.openModelSettings} onGoal={props.onGoal}
   onClose={(hangup,message)=>{
    setAssist(false);
    if(hangup||!open)close();else setPaused(true);
    if(message)props.notice(message);
   }}/>}
  <button type="button" className="icon-button voice-call-entry" title="语音通话" aria-label="语音通话" onClick={()=>void start()}><Phone size={18} aria-hidden="true"/></button>
  {open&&!assist&&<Modal title="语音通话" className="voice-call" onClose={close}>
   <div className="call-center"><AudioLines size={30}/><h3>{name}</h3>
    {paused&&<p role="status">屏幕协作已关闭。点击继续语音可重新接通，原画面不会带入通话。</p>}
    {status&&<p role="status">{muted?'麦克风已静音':status}</p>}</div>
   {switching&&<p role="status">正在关闭通话音频…</p>}
   {error&&<p role="alert" className="flow-error">{error}</p>}
   {(user||reply)&&<div className="call-captions" ref={captions}>{user&&<p><strong>我</strong>{user}</p>}{reply&&<p><strong>{name}</strong>{reply}</p>}</div>}
   <div className="call-actions">{ready&&supported&&!props.external&&<button className="secondary" onClick={()=>void collaborate()}><Monitor size={17}/>协作此窗口</button>}{status?<><button className="secondary" aria-pressed={muted} onClick={()=>{mute.current=!muted;setMuted(!muted);}}>{muted?<MicOff size={17}/>:<Mic size={17}/>}{muted?'取消静音':'静音'}</button><button className="primary hangup" onClick={close}><PhoneOff size={17}/>挂断</button></>:<button className="primary" disabled={switching} onClick={()=>void start()}><Phone size={17}/>{paused?'继续语音':'重新拨打'}</button>}</div>
  </Modal>}
 </>;
}
