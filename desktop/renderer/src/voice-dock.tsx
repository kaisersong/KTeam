import {memo,useCallback,useEffect,useLayoutEffect,useRef,useState} from 'react';
import {AudioLines,ChevronDown,ChevronUp,Mic,MicOff,Monitor,Phone,PhoneOff,Settings2,X} from 'lucide-react';
import type {PhoneFrame,PhoneAction} from '../../voice-phone-contract';
import {VoiceAvatar,useIdleFold} from './voice-avatar';
import {VoicePresence} from './voice-presence';
import {IconButton} from './voice-strip';
import './voice-dock.css';

type Props={
 name:string;autoCall:boolean;autoListen?:boolean;folded?:boolean;fold?:(folded:boolean,phoneId?:string)=>void;assist?:()=>void;screen?:()=>void;settings:()=>void;
};
type Turn=Pick<PhoneFrame,'turn'|'user'|'reply'>;
type Job={id:string;quick:boolean;since?:number;destination?:Destination|'timeout';timer?:ReturnType<typeof setTimeout>};
type Destination='assist'|'screen'|'end';
const labels={connecting:'正在接通',listening:'正在听',hearing:'在听你说',thinking:'正在思考',speaking:'正在回答',muted:'麦克风已静音',error:'通话已停止'};

// Each packet contains replacement text, including revisions. Keep a bounded,
// display-only transcript and never pass it into a subsequent call.
export function withPhoneCaption(rows:Turn[],{turn,user,reply}:Turn){
 const last=rows.at(-1);
 if(!user&&!reply||last&&turn<last.turn)return rows;
 const same=last?.turn===turn;
 if(same&&last.user===user&&last.reply===reply)return rows;
 return [...(same?rows.slice(0,-1):rows.slice(-49)),{turn,user,reply}];
}

const Captions=memo(function Captions({rows,name}:{rows:Turn[];name:string}){
 const view=useRef<HTMLDivElement>(null),follow=useRef(true);
 useLayoutEffect(()=>{
  const node=view.current,sel=window.getSelection?.();
  if(!node||!follow.current||sel&&!sel.isCollapsed&&node.contains(sel.anchorNode))return;
  node.scrollTop=node.scrollHeight;
 },[rows]);
 return <div className="phone-captions" ref={view} tabIndex={0} role="log" aria-label="通话字幕"
   onScroll={e=>{const v=e.currentTarget;follow.current=v.scrollHeight-v.scrollTop-v.clientHeight<6;}}>
   {rows.map(row=><div key={row.turn} className="phone-turn">
    {row.user&&<div className="voice-line"><b>我</b><span>{row.user}</span></div>}
    {row.reply&&<div className="voice-line from-k"><b>{name}</b><span>{row.reply}</span></div>}
   </div>)}
 </div>;
});

function Duration({since}:{since:number}){
 const elapsed=()=>Math.floor((Date.now()-since)/1000);
 const [seconds,setSeconds]=useState(elapsed);
 useEffect(()=>{
  const timer=setInterval(()=>setSeconds(elapsed()),1000);
  return ()=>clearInterval(timer);
 },[since]);
 const pad=(v:number)=>String(v).padStart(2,'0');
 return <time className="phone-duration">{pad(Math.floor(seconds/60))}:{pad(seconds%60)}</time>;
}

export function VoiceDock({name,autoCall,autoListen,folded,fold,assist,screen,settings}:Props){
 const panel=window.pointAssist;
 const [frame,setFrame]=useState<PhoneFrame>();
 const [rows,setRows]=useState<Turn[]>([]);
 const [expanded,setExpanded]=useState(true);
 const [issue,setIssue]=useState('');
 const [stopping,setStopping]=useState(false);
 const current=useRef<Job|undefined>(undefined);
 const initial=useRef(autoListen?'listen':autoCall?'call':undefined);
 const live=frame?.stage==='live',active=live||frame?.stage==='connecting';
 const leaving=useCallback((destination:Destination)=>{
  if(destination==='assist')assist?.();
  if(destination==='screen')screen?.();
 },[assist,screen]);
 const leave=useRef(leaving);leave.current=leaving;
 const command=useCallback((action:Exclude<PhoneAction,'start'|'listen'>,destination?:Job['destination'])=>{
  const job=current.current;
  if(!job||job.destination)return;
  if(action==='stop'){
   job.destination=destination??'end';
   setStopping(true);
   clearTimeout(job.timer);
   job.timer=setTimeout(()=>{if(current.current===job)setIssue('还未确认音频已停止，请关闭浮窗。');},5500);
  }
  void panel.phone(action,job.id).catch(()=>{
   if(current.current===job)setIssue('未能确认通话状态，请关闭浮窗。');
  });
 },[panel]);
 const start=useCallback((quick=false)=>{
  if(current.current)return;
  if(!quick)fold?.(false);
  const id=crypto.randomUUID();
  const job:Job={id,quick};current.current=job;
  setRows([]);setExpanded(true);setStopping(false);setIssue('');
  setFrame({id,stage:'connecting',turn:0,user:'',reply:'',phase:'connecting',level:0,muted:false});
  job.timer=setTimeout(()=>{
   if(current.current===job){
    setIssue('接通超时，正在关闭语音。');
    command('stop','timeout');
   }
  },20000);
  void panel.phone(quick?'listen':'start',id).catch(()=>{
   if(current.current!==job)return;
   clearTimeout(job.timer);
   current.current=undefined;setFrame(undefined);setStopping(false);
   if(job.destination==='timeout')setIssue('接通超时，请检查麦克风权限后重试。');
   else if(job.destination==='end')fold?.(true);
   else if(!job.destination)setIssue('暂时无法接通小K，请检查成员设置或结束其他录音后重试。');
  });
 },[panel,fold,command]);
 useLayoutEffect(()=>panel.onPhoneFrame(next=>{
  const job=current.current;
  if(!job||job.id!==next.id)return;
  if(next.stage==='ended'||next.stage==='failed'){
   clearTimeout(job.timer);
   current.current=undefined;setStopping(false);
   if(next.stage==='failed')setIssue(next.error||'通话中断，请重试。');
   else if(job.destination==='timeout')setIssue('接通超时，语音已关闭。请检查麦克风权限后重试。');
   else if(job.destination&&job.destination!=='end'){leave.current(job.destination);return;}
   else{setIssue('');fold?.(true);}
  }else if(job.destination)return;
  else if(next.stage==='live'){
   clearTimeout(job.timer);
   job.since??=Date.now();
   if(job.quick&&next.phase!=='listening')fold?.(false);
  }
  setFrame(next);setRows(previous=>withPhoneCaption(previous,next));
 }),[panel,fold]);
 useEffect(()=>{
  if(initial.current){
   const mode=initial.current;initial.current=undefined;
   start(mode==='listen');
  }
  return panel.onEntry(entry=>{
   if(entry!=='call')return;
   if(current.current?.quick)fold?.(false);
   else if(!current.current)start();
  });
 },[panel,start,fold]);
 useEffect(()=>()=>clearTimeout(current.current?.timer),[]);
 const mute=()=>command(frame?.muted?'unmute':'mute');
 useLayoutEffect(()=>panel.onToggle(()=>{
  if(current.current){if(live&&!current.current.quick)mute();else command('stop');}
  else assist?.();
 }));
 const error=!!issue;
 const quick=!!current.current?.quick;
 const listening=quick&&live&&frame.phase==='listening'&&!stopping&&!error;
 useLayoutEffect(()=>{if(error)fold?.(false);},[error,fold,frame?.id]);
 // Only a call explicitly started on the avatar may stay live in a small
 // window. Keep the microphone switch visible until the stop is confirmed.
 useEffect(()=>{
  if(!listening||folded||!fold)return;
  const id=frame.id;
  let timer:ReturnType<typeof setTimeout>|undefined;
  const schedule=()=>{
   clearTimeout(timer);
   if(window.getSelection()?.isCollapsed===false)return;
   timer=setTimeout(()=>{
    if(current.current?.id===id&&!current.current.destination&&window.getSelection()?.isCollapsed!==false)fold(true,id);
   },4500);
  };
  schedule();
  document.addEventListener('selectionchange',schedule);
  return ()=>{clearTimeout(timer);document.removeEventListener('selectionchange',schedule);};
 },[listening,folded,fold,frame?.id,frame?.turn,frame?.user,frame?.reply]);
 const phase=error?'error':stopping?'connecting':active?frame.phase:'idle';
 const status=stopping?'正在挂断':error?'通话已停止':active?labels[frame.phase]:frame?'通话已结束':'麦克风已关闭';
 const idleFold=useIdleFold(!active&&!error,fold);
 if(folded)return <VoiceAvatar expand={()=>fold?.(false)}
  listen={stopping?'stopping':live?'on':active?'connecting':'off'}
  toggle={()=>{if(current.current)command('stop');else start(true);}}/>;
 return <div className="voice-surface"><section {...idleFold} className="voice-strip voice-dock" data-phase={phase} aria-label={name+'语音浮窗'}>
  <div className="strip-head">
   {(!active||listening)&&fold?<button type="button" className="voice-fold" aria-label="收为头像" onClick={()=>fold(true,listening?frame.id:undefined)}>
    <VoicePresence phase={phase}/>
   </button>:<VoicePresence phase={phase} level={frame?.level}/>}
   <div className="phone-who">
    <strong><span>{name}</span>{live&&current.current?.since!==undefined&&<Duration since={current.current.since}/>}</strong>
    <small role="status">{status}</small>
   </div>
   {active?<div className="phone-live">
    <div className="phone-bars" aria-hidden="true">
     {[.24,.55,.92,.45,.81,.6,.31].map((v,i)=><i key={i} style={{transform:'scaleY('+(0.13+v*(frame.muted?0:frame.level)*.87)+')'}}/>)}
    </div>
    {live&&assist&&<IconButton hint="挂断并开始语音协作" disabled={stopping} onClick={()=>command('stop','assist')}><AudioLines size={17}/></IconButton>}
    {live&&screen&&<IconButton hint="挂断并选择协作窗口" disabled={stopping} onClick={()=>command('stop','screen')}><Monitor size={16}/></IconButton>}
    {live&&!quick&&<IconButton hint={frame.muted?'取消静音':'静音'} className="phone-mute" aria-pressed={frame.muted} disabled={stopping} onClick={mute}>
     {frame.muted?<MicOff size={17}/>:<Mic size={17}/>}
    </IconButton>}
    <IconButton hint={quick?'关闭语音接收':'挂断'} className="phone-end" disabled={stopping} onClick={()=>command('stop')}>
     {quick?<MicOff size={17}/>:<PhoneOff size={17}/>}
    </IconButton>
   </div>:<div className="phone-start">
    <button type="button" className="phone-dial" onClick={()=>start()}><Phone size={15}/>{frame||error?'重拨':'通话'}</button>
    {assist&&<button type="button" className="phone-assist" onClick={assist}><AudioLines size={16}/>协作</button>}
   </div>}
   {rows.length>0&&<IconButton hint={expanded?'收起字幕':'展开字幕'} aria-expanded={expanded} onClick={()=>setExpanded(v=>!v)}>
    {expanded?<ChevronUp size={16}/>:<ChevronDown size={16}/>}
   </IconButton>}
   <IconButton hint={active?'挂断并关闭浮窗':'关闭浮窗'} onClick={()=>void panel.finish(false)}><X size={16}/></IconButton>
  </div>
  {issue&&<div className="strip-detail strip-error" role="alert">{issue}
   {!active&&<IconButton hint="语音设置" onClick={settings}><Settings2 size={17}/></IconButton>}
  </div>}
  {expanded&&live&&!frame.realtime&&<p className="phone-context">停顿后发送到{name}会话</p>}
  {expanded&&!!rows.length&&<Captions rows={rows} name={name}/>}
 </section></div>;
}
