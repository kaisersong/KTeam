import {useEffect,useRef,useState} from 'react';
import {ArrowRight,Check,History,Plus,RefreshCw,Users} from 'lucide-react';
import type {CollaborationAction,CollaborationJob,CollaborationMember,NetworkView} from '../../../src/protocol/aimp-network';
import {api} from './api';
import {AttachmentResults,fileStages} from './aimp-file-results';
import {Modal} from './components';
import {canSelect,collaborationCandidates,isActive,readyToShare,stages,type Collaborator} from './aimp-collab-model';
import {JointComposer,type JointEntry} from './joint-composer';
import './aimp-collaboration.css';

const date=(stamp:number)=>new Date(stamp).toLocaleString('zh-CN',{month:'short',day:'numeric',hour:'2-digit',minute:'2-digit'});
const fields=[['task','分工'],['draft','初稿'],['review','收到的伙伴评语'],['revision','修订稿']] as const;
const stageCounts=[['task','分工'],['sent','发出'],['draft','初稿'],['review','互评'],['revision','修订']] as const;

function MemberResults({member}:{member:CollaborationMember}){
 return <section className="ac-member">
  <h4><bdi>{member.address}</bdi></h4>
  {fields.map(([field,label])=>member[field]
   ?<details key={field}>
     <summary>{label}</summary>
     <div className="ac-text" dir="auto">{member[field]}</div>
    </details>
   :<div className="ac-missing" key={field}>{label} · 暂无</div>)}
 </section>;
}

const partial=(job:CollaborationJob)=>job.attachments?.phase==='completed'&&!!job.attachments.uncovered?.length;
const label=(job:CollaborationJob)=>partial(job)?'附件已签收，部分方向未覆盖':
 job.attachments?fileStages[job.attachments.phase]:stages[job.phase];
export function CollaborationProgress({job,busy,cancel}:{job:CollaborationJob;busy:boolean;cancel:()=>void}){
 const [confirm,setConfirm]=useState(false);
 const active=isActive(job);
 return <div className="ac-progress">
  <div className="ac-row">
   <span role="status" className={'ac-status ac-'+(partial(job)?'partial':job.phase)}>{label(job)}</span>
   <span className="ac-hint">{date(job.created)} 发起{active?' · '+date(job.until)+' 截止':''}</span>
  </div>
  <div className="ac-text ac-goal" dir="auto">{job.goal}</div>
  {job.attachments?<AttachmentResults job={job}/>:<ol className="ac-stages" aria-label="已收到的协作进度">
   {stageCounts.map(([key,label])=>{
    const count=job.members.filter(member=>member[key]).length;
    return <li key={key} data-done={count===2}>{label}<b>{count}/2</b></li>;
   })}
   <li data-done={!!job.summary}>汇总<b>{job.summary?'已完成':'—'}</b></li>
  </ol>}
  {job.summary&&<section className="ac-summary"><h3>小K汇总</h3><div className="ac-text" dir="auto">{job.summary}</div></section>}
  {job.error&&(job.phase==='cancelled'?<p className="ac-hint">{job.error}</p>:<p role="alert" className="ac-error">未能完成联合任务 · <bdi>{job.error}</bdi></p>)}
  {!job.attachments&&<div className="ac-members">{job.members.map(m=><MemberResults key={m.address} member={m}/>)}</div>}
  {active&&<div className="ac-row ac-end">
   {confirm&&<>
    <span className="ac-hint">小K将停止后续处理。已发出的消息无法撤回，远端可能仍在工作。</span>
    <button className="secondary" type="button" disabled={busy} onClick={()=>setConfirm(false)}>继续等待</button>
   </>}
   <button className="secondary" type="button" disabled={busy} onClick={()=>{if(confirm){setConfirm(false);cancel();}else setConfirm(true);}}>
    {confirm?'确认取消任务':'取消联合任务'}
   </button>
  </div>}
 </div>;
}

export function CollaborationForm({network,goal,setGoal,busy,start,refresh}:{
 network?:NetworkView;goal:string;setGoal:(v:string)=>void;busy:boolean;
 start:(request:Extract<CollaborationAction,{action:'start'}>)=>void;refresh:()=>void;
}){
 const [chosen,setChosen]=useState<Collaborator[]>([]);
 const available=collaborationCandidates(network);
 const hasPair=available.some(a=>available.some(b=>canSelect([a],b)));
 const valid=readyToShare(available,chosen,goal);
 const [a,b]=chosen;
 return <div className="ac-editor">
  <div className="ac-row">
   <h3>选择两位协作者 <span>{chosen.length} / 2</span></h3>
   <button type="button" className="ac-link" disabled={busy} onClick={()=>{setChosen([]);refresh();}}><RefreshCw size={13}/>刷新名单</button>
  </div>
  {available.length>0&&<div className="ac-peers" role="group" aria-label="选择两个不同的本人账号">
   {available.map(peer=>{
    const selected=chosen.some(p=>p.address===peer.address);
    return <button key={peer.address} type="button" aria-label={'选择 '+peer.address} aria-pressed={selected}
     disabled={busy||(!selected&&!canSelect(chosen,peer))}
     onClick={()=>setChosen(selected?chosen.filter(p=>p.address!==peer.address):[...chosen,peer])}>
      <span className="ac-mark">{selected?<Check size={14} aria-hidden/>:<Plus size={14} aria-hidden/>}</span>
      <span><strong>@{peer.handle}</strong><bdi>{peer.address}</bdi></span>
    </button>;
   })}
  </div>}
  {!network?<p className="ac-hint">正在核对本人账号和双向权限…</p>:!hasPair&&<p className="ac-hint">请在设置的 AIMP Network 中关联两个本人账号，确认双向 L3，再为每个地址保存不限定关键词的自动处理规则。</p>}
  <label className="ac-editor-label" htmlFor="aimp-collab-goal">联合任务目标<span>{goal.length} / 2000</span></label>
  <textarea id="aimp-collab-goal" aria-label="联合任务目标" rows={5} maxLength={2000} disabled={busy}
   placeholder="写下目标、可共享的材料和交付要求，小K将负责任务拆分与汇总。" value={goal} onChange={event=>setGoal(event.target.value)}/>
  <div className="ac-consent" id="ac-consent">
   <Users size={17} aria-hidden/>
   <span>本轮会向两位所选 Agent 共享完整目标与分工。双方需预先同意加入同一协作组，将直接交换初稿、互评并修订，结果仅回传给小K汇总。</span>
  </div>
  <div className="ac-row ac-end">
   <button type="button" className="primary" aria-describedby="ac-consent" disabled={!valid||busy}
    onClick={()=>{if(network&&a&&b&&valid&&!busy)start({action:'start',revision:network.revision,goal:goal.trim(),peers:[a.address,b.address]});}}>
    确认共享并开始<ArrowRight size={16} aria-hidden/>
   </button>
  </div>
 </div>;
}

type Page='new'|'history'|'progress';
const newest=(jobs:CollaborationJob[])=>[...jobs].sort((a,b)=>b.created-a.created);

export function AimpCollaboration({joint}:{joint?:JointEntry}={}){
 const [open,setOpen]=useState(false),[page,setPage]=useState<Page>('new');
 const [jobs,setJobs]=useState<CollaborationJob[]>([]);
 const [selected,select]=useState('');
 const [error,setError]=useState(''),[listError,failed]=useState(false);
 const [goal,setGoal]=useState('');
 const [network,setNetwork]=useState<NetworkView>();
 const [busy,setBusy]=useState(false),writing=useRef(false);
 const epoch=useRef(0),lookup=useRef(0);
 const running=jobs.find(isActive),job=jobs.find(j=>j.id===selected);
 const current=running??jobs[0];
 const refresh=useRef<()=>void>(()=>{});
 useEffect(()=>{
  // Only a write invalidates an outstanding snapshot. A slow read must not
  // lose every response to a faster timer or a burst of host notifications.
  let live=true,reading=false,pending=false;
  let timer:ReturnType<typeof setTimeout>|undefined;
  async function read(){
   if(!live||writing.current)return;
   if(reading){pending=true;return;}
   clearTimeout(timer);reading=true;pending=false;
   const token=epoch.current;
   let poll=false;
   try{
    const response=await api.aimpCollaboration({action:'list'});
    if(live&&token===epoch.current){
     setJobs(newest(response.jobs));failed(false);
     poll=response.jobs.some(isActive);
    }
   }catch{
    if(live&&token===epoch.current){failed(true);poll=true;}
   }finally{
    reading=false;
    if(live&&!writing.current){
     if(pending)void read();
     else if(poll)timer=setTimeout(requestList,3000);
    }
   }
  }
  function requestList(){void read();}
  const resume=()=>{if(document.visibilityState==='visible')requestList();};
  const unsubscribe=window.kteam?.onAimpChanged?.(requestList);
  window.addEventListener('focus',resume);
  document.addEventListener('visibilitychange',resume);
  refresh.current=requestList;
  requestList();
  return ()=>{
   live=false;refresh.current=()=>{};clearTimeout(timer);unsubscribe?.();
   window.removeEventListener('focus',resume);
   document.removeEventListener('visibilitychange',resume);
  };
 },[]);
 async function directory(){
  const token=++lookup.current;
  setNetwork(undefined);
  try{
   const next=await api.aimpNetwork();
   if(token===lookup.current)setNetwork(next);
  }catch{if(token===lookup.current)setNetwork({status:'disconnected',revision:''});}
 }
 function show(next:Page,item?:CollaborationJob){
  setPage(next);select(item?.id??'');setOpen(true);setError('');refresh.current();
  if(next==='new')void directory();
 }
 async function change(request:Exclude<CollaborationAction,{action:'list'}>,fromInput?:()=>void){
  if(writing.current)return;
  writing.current=true;setBusy(true);setError('');epoch.current++;
  try{
   const next=newest((await api.aimpCollaboration(request)).jobs);
   setJobs(next);failed(false);
   const item=request.action==='start'?next.find(j=>!jobs.some(old=>old.id===j.id)&&j.goal===request.goal):next.find(j=>j.id===request.id);
   if(fromInput){
    if(!item)throw Error('aimp_start_unconfirmed');
    fromInput();setOpen(true);
   }else if(request.action==='start')setGoal('');
   if(item){setPage('progress');select(item.id);}
   else setPage('history');
  }catch(reason){
   if(fromInput){
    joint?.edit();
    setPage('history');setOpen(true);
   }
   if(request.action==='start'&&String(reason).includes('aimp_storage_locked')){
    setError('R2 配置不可用，请在预览中核对或导入当前设备的配置。本轮尚未发出。');
   }else if(request.action==='start'&&String(reason).includes('aimp_invalid_attachments')){
    setError('请检查附件。支持 UTF-8 文本、Markdown、JSON、CSV 和非交错 8 位 RGB 或 RGBA PNG，各不超过 1 MiB。');
   }else if(request.action==='start'&&String(reason).includes('aimp_assistant_unavailable')){
    setError('小K暂时无法处理该任务，请检查助理是否暂停、模型是否可用，以及目标中是否含有密钥。');
   }else if(request.action==='start'&&String(reason).includes('aimp_busy')){
    setError('已有任务在运行，或当前正在投递消息。请先查看进度，再发起新任务。');setPage('history');
   }else if(request.action==='start'&&/aimp_stale|permission_required|invalid_peers/.test(String(reason))){
    setError('权限或连接已变化，目标已保留。请重新核对两个账号。');if(!fromInput)void directory();
   }else{
    setError('操作结果待核对。请先查看历史任务，避免重复发送。');setPage('history');
   }
  }finally{writing.current=false;setBusy(false);refresh.current();}
 }
 return <>
  <button type="button" aria-haspopup="dialog" aria-label="AIMP 联合任务" className="icon-button composer-tool"
   data-hint="联合任务" onClick={()=>show(current?'progress':'new',current)}>
   <svg aria-hidden="true" width="16" height="14" viewBox="0 0 16 14" fill="none" stroke="currentColor" strokeWidth="1.4">
    <circle cx="5.35" cy="7" r="4.3"/><circle cx="10.65" cy="7" r="4.3"/>
   </svg>
  </button>
  {joint&&!open&&<JointComposer entry={joint} busy={busy} listError={listError} running={!!running}
   progress={()=>show('progress',running)} start={(request,consumed)=>change(request,consumed)}/>}
  {open&&<Modal title="AIMP 联合任务" className="aimp-collaboration" onClose={()=>{setOpen(false);lookup.current++;}}>
   <div className="ac-tabs">
    <button type="button" aria-pressed={page==='new'} disabled={busy} onClick={()=>show('new')}><Plus size={15}/>发起任务</button>
    <button type="button" aria-pressed={page==='history'} disabled={busy} onClick={()=>show('history')}><History size={15}/>历史任务 · {jobs.length}</button>
   </div>
   {error&&<p role="alert" className="ac-error">{error}</p>}
   {listError&&<div className="ac-error" role="alert">暂时无法读取历史任务。<button type="button" onClick={()=>refresh.current()}>重新读取</button></div>}
   {page==='new'&&running&&<p className="ac-hint">已有任务正在进行。请等待小K汇总，或在历史任务中取消本轮。</p>}
   {page==='new'&&<CollaborationForm key={network?.revision??'checking'} network={network} goal={goal} setGoal={setGoal}
    busy={busy||listError||!!running} refresh={()=>void directory()} start={request=>void change(request)}/>}
   {page==='history'&&<div className="ac-history">
    {!listError&&!jobs.length&&<p className="ac-hint">还没有联合任务。</p>}
    {jobs.map(item=><button key={item.id} type="button" disabled={busy} onClick={()=>show('progress',item)}>
     <span><bdi>{item.goal}</bdi><small>{date(item.created)} · {label(item)}</small></span><ArrowRight size={16} aria-hidden/>
    </button>)}
   </div>}
   {page==='progress'&&(job?<CollaborationProgress key={job.id} job={job} busy={busy} cancel={()=>void change({action:'cancel',id:job.id})}/>
    :<p role="status">当前任务不可用，请查看历史任务。</p>)}
  </Modal>}
 </>;
}
