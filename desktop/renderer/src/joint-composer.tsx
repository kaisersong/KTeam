import {useEffect,useRef,useState} from 'react';
import type {AttachmentDraft} from './composer-attachments';
import type {AttachmentSharing,CollaborationAction,NetworkView} from '../../../src/protocol/aimp-network';
import {messageAnchors} from '../../../src/protocol/message-reference';
import {canSelect,collaborationCandidates,readyToShare,type Collaborator} from './aimp-collab-model';
import {attachmentHints,jointPrompt,promptPeers,type JointPrompt} from './aimp-prompt';
import {useAimpSkill} from './aimp-skill';
import {loadAimpDirectory} from './aimp-directory';

type Draft={
 room?:string;bot?:string;value:string;enabled:boolean;busy:boolean;hasReply:boolean;hasFiles:boolean;
 consumed:()=>void;uploads?:AttachmentDraft[];
};
function selected(rows:AttachmentDraft[]|undefined,room?:string){
 if(!room||!rows?.length||rows.length>5||!rows.every(row=>!row.sendId&&row.status==='staged'&&row.bytes>0&&row.bytes<=1048576&&
   /\.(csv|txt|md|json|png)$/i.test(row.name)))return;
 if(new Set(rows.map(row=>row.name.toLowerCase().split('.').pop())).size!==rows.length)return;
 return {roomId:room,ids:rows.map(row=>row.id),names:rows.map(row=>row.name)};
}
type Start=Extract<CollaborationAction,{action:'start'}>;

export function jointBlock(prompt:JointPrompt,value:string,hasReply:boolean,hasFiles:boolean){
 if(hasFiles||hasReply||messageAnchors(value).length||/^\s*>\s*原消息\s*\[/m.test(value))
  return '请先移除附件、回复或引用，再检查本次共享内容。';
 if(!prompt.goal.trim())return '请在输入框里写下两位协作者要一起完成的目标。';
 if(prompt.goal.length>2000)return '联合任务目标不能超过 2000 字。';
}

// A submit only stages the current local draft. Only the distinct, labelled
// confirmation control can start a signed collaboration.
export function useJointComposer(input:Draft){
 const skill=useAimpSkill(input.room,input.bot);
 return useJointWithSkill(input,skill);
}

export function useJointWithSkill(input:Draft,skill:ReturnType<typeof useAimpSkill>){
 const {room,value,enabled,hasReply,hasFiles,busy,consumed}=input;
 const files=selected(input.uploads,room);
 const fileKey=files?.ids.join(',');
 const [staged,setStaged]=useState<{room?:string;value:string;mode:'preview'|'plain'}>();
 const choice=staged&&staged.room===room&&staged.value===value?staged.mode:undefined;
 const setChoice=(mode?:'preview'|'plain')=>setStaged(mode?{room,value,mode}:undefined);
 const preview=useRef<HTMLDivElement>(null);
 useEffect(()=>setStaged(undefined),[room,value,enabled,hasReply,hasFiles,fileKey,input.bot,skill?.version]);
 const prompt=room&&enabled&&skill&&choice!=='plain'?jointPrompt(value,skill.words):undefined;
 if(!prompt||!skill)return;
 return {prompt,skill,busy,preview,consumed,files,prepared:choice==='preview',
  block:hasFiles&&!files?'请等待暂存完成，或移除附件。支持 TXT、Markdown、JSON、CSV 和 PNG，每种限一份，单份 ≤ 1 MiB。':jointBlock(prompt,value,hasReply,hasFiles&&!files),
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
 const hints=attachmentHints(entry.skill.words,prompt.goal,network?.attachmentStorage===true);
 const share=!!entry.files||hints.suggested;
 const {routes,mode,needsCloud}=hints;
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
 const mismatch=share&&(!routes.length||needsCloud||prompt.goal.length>1600);
 const ready=readyToShare(available,chosen,prompt.goal)&&!mismatch;
 const disabled=busy||entry.busy||checking;
 const canPair=available.some(peer=>available.some(other=>canSelect([peer],other)));
 const hint=stale?'技能已变化或暂时不可用。请返回编辑，重新核对。':!network?'正在核对共享权限…':!canPair?'需要两位已关联、双向 L3 且开启自动处理的协作者。':
  mismatch?prompt.goal.length>1600?'附件任务目标最多 1600 字。':needsCloud?'此目标需要加密中转，请先在 AIMP 设置里导入 R2 配置。':'目标中没有允许的可用线路。':
  !ready?prompt.recipients&&!chosen.length?'未能唯一匹配两位协作者，请手动选择。':'请选择两位协作者':share?'仅这三位可查看本次目标和分析。':'两位协作者都能看到目标和分工，并直接互评。';
 const confirm=async()=>{
  if(disabled||submitted.current||!network||!ready||!a||!b)return;
  if(stale)return;
  submitted.current=true;check(true);
  try{
   const current=await entry.skill.current();
   if(!mounted.current)return;
   if(!current){changed(true);return;}
   const files=entry.files;
   const attachments:AttachmentSharing={mode,routes,lan:'all',...(files?{uploads:{roomId:files.roomId,ids:files.ids}}:{})};
   await start({action:'start',goal:prompt.goal,peers:[a.address,b.address],revision:network.revision,
    ...(share?{attachments}:{})},entry.consumed);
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
  {share&&<div className="jc-sharing">
   <div>{entry.files?<bdi>{entry.files.names.join('、')}</bdi>:'按目标生成 CSV 和 PNG 柱状图'} · 每份 ≤ 1 MiB · 45 分钟内有效</div>
   <div>{mode==='verify'?'按目标逐路验证，自动探测每对设备的可用线路。':routes.includes('r2')?
    routes.length===1?'按目标使用加密中转。':'自动选择线路，优先直连，必要时加密中转。':'自动选择可用的直连线路。'}
    {entry.files?'仅向两位协作者发送所选资料。':'三方互传。'}各自的模型分析实收内容摘要，结果在组内共享。</div>
  </div>}
  <div className="jc-confirm"><span role="status">{hint}</span>
   {!canPair&&network&&<button className="jc-link" type="button" disabled={disabled} onClick={()=>refresh(n=>n+1)}>刷新名单</button>}
   <button className="primary" type="button" disabled={!ready||disabled||stale} onClick={()=>void confirm()}>确认共享并开始</button>
  </div>
 </div>;
}
