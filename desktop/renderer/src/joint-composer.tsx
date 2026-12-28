import {useEffect,useRef,useState} from 'react';
import type {CollaborationAction,NetworkView} from '../../../src/protocol/aimp-network';
import {messageAnchors} from '../../../src/protocol/message-reference';
import {canSelect,collaborationCandidates,readyToShare,type Collaborator} from './aimp-collab-model';
import {jointPrompt,promptPeers,type JointPrompt} from './aimp-prompt';
import {useAimpSkill} from './aimp-skill';
import {loadAimpDirectory} from './aimp-directory';

type Draft={
 room?:string;bot?:string;value:string;enabled:boolean;busy:boolean;hasReply:boolean;hasFiles:boolean;
 consumed:()=>void;
};
type Start=Extract<CollaborationAction,{action:'start'}>;

export function jointBlock(prompt:JointPrompt,value:string,hasReply:boolean,hasFiles:boolean){
 if(hasFiles||hasReply||messageAnchors(value).length||/^\s*>\s*原消息\s*\[/m.test(value))
  return '联合任务只共享纯文本。请先移除附件、回复或引用。';
 if(!prompt.goal.trim())return '请在输入框里写下两位协作者要一起完成的目标。';
 if(prompt.goal.length>2000)return '联合任务目标不能超过 2000 字。';
}

// A submit only stages the current local draft. Only the distinct, labelled
// confirmation control can start a signed collaboration.
export function useJointComposer(input:Draft){
 const {room,value,enabled,hasReply,hasFiles,busy,consumed}=input;
 const skill=useAimpSkill(room,input.bot);
 const [staged,setStaged]=useState<{room?:string;value:string;mode:'preview'|'plain'}>();
 const choice=staged&&staged.room===room&&staged.value===value?staged.mode:undefined;
 const setChoice=(mode?:'preview'|'plain')=>setStaged(mode?{room,value,mode}:undefined);
 const preview=useRef<HTMLDivElement>(null);
 useEffect(()=>setStaged(undefined),[room,value,enabled,hasReply,hasFiles,input.bot,skill?.version]);
 const prompt=room&&enabled&&skill&&choice!=='plain'?jointPrompt(value,skill.words):undefined;
 if(!prompt||!skill)return;
 return {prompt,skill,busy,preview,consumed,prepared:choice==='preview',
  block:jointBlock(prompt,value,hasReply,hasFiles),
  plain:()=>setChoice('plain'),edit:()=>setChoice(undefined),
  prepare:()=>{
   if(busy)return;
   if(choice==='preview')preview.current?.focus();
   else setChoice('preview');
  }};
}
export type JointEntry=NonNullable<ReturnType<typeof useJointComposer>>;

export function JointComposer({entry,running,busy,start,progress,listError}:{
 entry:JointEntry;running:boolean;listError:boolean;busy:boolean;start:(request:Start,consumed:()=>void)=>Promise<void>;progress:()=>void;
}){
 const action=<button type="button" className="jc-link" disabled={busy} onClick={entry.plain}>改为普通消息</button>;
 if(!entry.prepared||entry.block||running||listError){
  const hint=entry.block??(listError?'正在重新核对任务状态…':running?'已有联合任务正在进行。':'联合任务 · 发送后确认协作者和共享内容');
  return <div className="jc-hint"><span role="status">{hint}</span>
   {running&&<button className="jc-link" type="button" onClick={progress}>查看进度</button>}{action}</div>;
 }
 return <SharePrompt entry={entry} busy={busy} start={start}/>;
}

function SharePrompt({entry,busy,start}:{entry:JointEntry;busy:boolean;start:(request:Start,consumed:()=>void)=>Promise<void>}){
 const {prompt}=entry;
 const [network,setNetwork]=useState<NetworkView>();
 const [chosen,choose]=useState<Collaborator[]>([]);
 const [retry,refresh]=useState(0);
 const submitted=useRef(false),mounted=useRef(false);
 const [checking,check]=useState(false),[stale,changed]=useState(false);
 useEffect(()=>{mounted.current=true;return ()=>{mounted.current=false;};},[]);
 useEffect(()=>{
  let live=true;
  setNetwork(undefined);choose([]);
  void loadAimpDirectory().then(next=>{
   if(!live)return;
   setNetwork(next);
   if(!retry)choose(promptPeers(prompt,collaborationCandidates(next)));
  },()=>{if(live)setNetwork({status:'disconnected',revision:''});});
  return ()=>{live=false;};
 },[retry]);
 const available=collaborationCandidates(network);
 const [a,b]=chosen;
 const ready=readyToShare(available,chosen,prompt.goal);
 const disabled=busy||entry.busy||checking;
 const canPair=available.some(peer=>available.some(other=>canSelect([peer],other)));
 const hint=stale?'技能已变化或暂时不可用。请返回编辑，重新核对。':!network?'正在核对共享权限…':!canPair?'需要两位已关联、双向 L3 且开启自动处理的协作者。':
  !ready?prompt.recipients&&!chosen.length?'未能唯一匹配两位协作者，请手动选择。':'请选择两位协作者':'两位协作者都能看到目标和分工，并直接互评。';
 const confirm=async()=>{
  if(disabled||submitted.current||!network||!ready||!a||!b)return;
  if(stale)return;
  submitted.current=true;check(true);
  try{
   const current=await entry.skill.current();
   if(!mounted.current)return;
   if(!current){changed(true);return;}
   await start({action:'start',goal:prompt.goal,peers:[a.address,b.address],revision:network.revision},entry.consumed);
  }finally{submitted.current=false;if(mounted.current)check(false);}
 };
 return <div className="jc-review" ref={entry.preview} tabIndex={-1} role="group" aria-label="确认联合任务">
  <div className="jc-title"><strong>联合任务</strong>
   <button className="jc-link" type="button" disabled={disabled} onClick={()=>{entry.edit();if(stale)entry.skill.reload();}}>返回编辑</button></div>
  <div className="jc-goal" dir="auto">{prompt.goal}</div>
  <div className="jc-peers">
   {available.map(p=>{
    const selected=chosen.some(c=>c.address===p.address);
    return <button type="button" key={p.address} aria-label={'选择 '+p.address} aria-pressed={selected} disabled={disabled||!selected&&!canSelect(chosen,p)}
     onClick={()=>choose(selected?chosen.filter(c=>c.address!==p.address):[...chosen,p])}>
     <span aria-hidden>{selected?'✓ ':'＋ '}</span><bdi>{p.address}</bdi></button>;
   })}
  </div>
  <div className="jc-confirm"><span role="status">{hint}</span>
   {!canPair&&network&&<button className="jc-link" type="button" disabled={disabled} onClick={()=>refresh(n=>n+1)}>刷新名单</button>}
   <button className="primary" type="button" disabled={!ready||disabled||stale} onClick={()=>void confirm()}>确认共享并开始</button>
  </div>
 </div>;
}
