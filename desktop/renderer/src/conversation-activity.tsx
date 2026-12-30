import {EventRecord,ExpiredWorkAction,GroupPlanRecord,WorkEvidence,useRecord} from './work-record-preview';
import {useEffect,useId,useState,useRef} from 'react';
import {ArrowLeft,ArrowRight,Activity,Bug,CheckCircle2,Clock3,AlertCircle} from 'lucide-react';
import {activityRecords,messageRecordEvents,activityStateLabels,activityEventLabel,messageRecordEventStatus,type ActivityRecord} from '../../../src/protocol/activity-records';
import {attentionJobIds,workAttentionLabel,type WorkAttention} from '../../../src/protocol/conversation-work';
import {api,explain,type Bot} from './api';
import {deliveryReviewText} from '../../../src/protocol/message-attachments';
import {continuationText} from '../../../src/protocol/work-recovery-view';

const time=(value?:string)=>value&&Number.isFinite(Date.parse(value))?new Date(value).toLocaleString(): '时间未记录';
type Props={attention?:WorkAttention[];focusJobId?:string;roomId:string;jobs:any[];tasks:any[];bots:Bot[];mode:'activity'|'inspector';onBack:()=>void;onInspect:()=>void;onLocate:(id:string)=>void;onReview:(task:any)=>Promise<void>};
function DeliveryReview({roomId,task,onReview}:{roomId:string;task:any;onReview:Props['onReview']}){
 const [expanded,show]=useState(false),[delivery,setDelivery]=useState(''),[error,setError]=useState(''),[busy,setBusy]=useState(false);
 const guard=useRef(false);
 const [attempt,retry]=useState(0);
 useEffect(()=>{
  if(!expanded||!task.deliveryId)return;
  let current=true;
  setError('');setDelivery('');
  void api.conversationMessage({roomId,messageId:task.deliveryId}).then(({message})=>{
   if(!current)return;
   const text=deliveryReviewText(roomId,task.deliveryId,message);
   if(!text)throw Error('review_delivery_changed');
   setDelivery(text);
  }).catch(()=>{if(current)setError('暂时无法读取交付，请重新核对。');});
  return ()=>{current=false;};
 },[roomId,task.deliveryId,expanded,attempt]);
 const pass=async()=>{
  if(guard.current||!expanded||task.deliveryId&&!delivery)return;
  guard.current=true;setBusy(true);
  try{await onReview(task);show(false);}
  finally{guard.current=false;setBusy(false);}
 };
 return <section className="review-delivery">
  <div className="task-row">
   <p>{task.terms?.description||'团队工作'}<small>任务 {task.taskRef.slice(-8).toUpperCase()} · 第 {task.revision} 版</small></p>
   {!expanded&&task.canReview!==false&&<button type="button" className="secondary" onClick={()=>{setError('');setDelivery('');show(true);}}>核对交付</button>}
  </div>
  {task.canReview===false?<p className="muted">暂未具备验收条件，请核对交付凭据。</p>:expanded&&<>
   <p className="review-answer">{error||delivery||(task.deliveryId?'正在读取交付…':'请在原工作核对全部交付内容后再确认。')}</p>
   <div className="workspace-inline">
    <button type="button" className="secondary" disabled={busy} onClick={()=>show(false)}>取消</button>
    {error?<button type="button" className="secondary" onClick={()=>retry(value=>value+1)}>重新读取交付</button>:
     <button type="button" className="primary" disabled={busy||!!task.deliveryId&&!delivery} onClick={()=>void pass()}>确认验收通过</button>}
   </div>
  </>}
 </section>;
}

export function ConversationActivity({attention=[],focusJobId,roomId,jobs,tasks,bots,mode,onBack,onInspect,onLocate,onReview}:Props){
 const [tab,setTab]=useState<'runs'|'events'|'raw'>('runs'),[selected,setSelected]=useState(focusJobId??''),[page,setPage]=useState<any>(),[before,setBefore]=useState<number>(),[trail,setTrail]=useState<(number|undefined)[]>([]),[error,setError]=useState(''),[loading,setLoading]=useState(false),[attempt,setAttempt]=useState(0);
 const sequence=useRef(0);
 useEffect(()=>{if(focusJobId)setSelected(focusJobId);},[focusJobId]);
 useEffect(()=>{const id=++sequence.current;setLoading(true);setError('');void api.workRecords({roomId,before}).then(value=>{if(sequence.current===id)setPage(value);}).catch(error=>{if(sequence.current===id)setError(explain(error));}).finally(()=>{if(sequence.current===id)setLoading(false);});return()=>{sequence.current++;};},[roomId,before,attempt,before===undefined?jobs[0]?.id:undefined]);
 const items=new Map<string,any>((page?.jobs??jobs).map((job:any)=>[job.id,job]));
 for(const job of jobs){const prior=items.get(job.id);if(prior&&Number(job.viewRevision)>Number(prior.viewRevision))items.set(job.id,job);}
 const selectedId=selected||focusJobId||[...items.keys()][0],base=items.get(selectedId),read=useRecord({roomId,jobId:selectedId,part:'summary'},mode==='inspector'&&!!selectedId,base?.viewRevision);
 if(read.data?.job&&(!base||read.data.viewRevision>=Number(base.viewRevision??0)))items.set(read.data.job.id,read.data.job);
 const uid=useId(),records=activityRecords([...items.values()],roomId),record=records.find(item=>item.id===selectedId)??(!selectedId?records[0]:undefined),steps=record?messageRecordEvents(record).steps:[];
 // An approval pause and its resume can both emit a request for a single tool.
 // Keep these separate from the results, including when no result is available yet.
 const requested=record?.events.some(event=>event.type==='tool_started');
 const pendingByJob=new Map<string,WorkAttention>();
 for(const item of attention)for(const id of attentionJobIds(item))if(!pendingByJob.has(id))pendingByJob.set(id,item);
 const statusLabel=(record:ActivityRecord)=>{
  const item=items.get(record.id),continued=item?.continued;
  if(!continued&&(item?.approvalExpired||item?.expiredApproval))return "确认已过期，待继续";
  if(record.state==="blocked"&&continued)return "中断后已继续 · "+continuationText(continued);
  const pending=pendingByJob.get(record.id);
  return pending&&['waiting','running'].includes(record.state)?workAttentionLabel(pending):activityStateLabels[record.state]??record.state;
 };
 const names=(item:ActivityRecord)=>item.botIds.map(id=>bots.find(bot=>bot.id===id)?.name.replace(/ · KTeam .+$/,'')??'原成员').join('、');
 const review=mode==='activity'?tasks.filter(task=>task.state==='delivered').reverse():[];
 const tabs=[['runs','运行记录'],['events','技术事件'],['raw','原始记录']] as const;
 return <section className="conversation-activity" aria-label={mode==='activity'?'会话活动':'会话检查器'}>
  <button className="activity-back" onClick={onBack}><ArrowLeft size={15}/>返回详情</button>
  <header className="activity-heading">{mode==='activity'?<Activity size={20}/>:<Bug size={20}/>}<h3>{mode==='activity'?'活动':'检查器'}</h3></header>
  {mode==='inspector'?<div className="activity-tabs" role="tablist" aria-label="检查器记录类型">{tabs.map(([key,label],index)=><button key={key} id={uid+'-'+key} role="tab" aria-controls={uid+'-content'} aria-selected={tab===key} tabIndex={tab===key?0:-1} onClick={()=>setTab(key)} onKeyDown={event=>{const next=event.key==='ArrowRight'?(index+1)%3:event.key==='ArrowLeft'?(index+2)%3:event.key==='Home'?0:event.key==='End'?2:undefined;if(next!==undefined){event.preventDefault();setTab(tabs[next]![0]);document.getElementById(uid+'-'+tabs[next]![0])?.focus();}}}>{label}</button>)}</div>:<p className="muted">这段对话最近的工作、状态与结果。交付后的验收状态仍以原工作为准。</p>}
  {review.length>0&&<details className="workspace-section activity-review">
   <summary>待验收 · {review.length} 项</summary>
   {review.map(task=><DeliveryReview key={task.taskRef+':'+task.headId} task={task} roomId={roomId} onReview={onReview}/>)}
  </details>}
  {error&&<p className="flow-error" role="alert">{error}<button className="text-button" onClick={()=>setAttempt(value=>value+1)}>重新读取</button></p>}{read.error&&<p className="flow-error" role="alert">{read.error}<button className="text-button" onClick={read.retry}>重新读取原工作</button></p>}{(loading||read.loading)&&<p className="muted" role="status">正在核对原记录…</p>}
  <div id={uid+'-content'} role={mode==='inspector'?'tabpanel':undefined} aria-labelledby={mode==='inspector'?uid+'-'+tab:undefined} tabIndex={mode==='inspector'?0:undefined}>
   {mode==='inspector'&&tab==='runs'&&read.data?.job?.id===selectedId&&
    <ExpiredWorkAction key={selectedId} roomId={roomId} record={read.data.job} reload={read.retry}/>}
   {!records.length?(loading||error?<p className="muted">原活动记录尚未核实。</p>:<div className="activity-empty"><Clock3 size={24}/><p>这段对话尚无已记录的活动。</p><small>成员开始处理消息后，运行记录会显示在这里。</small></div>):<>
    {mode==='inspector'&&<label className="activity-select">查看哪次工作<select aria-label="检查器工作" value={record?.id} onChange={event=>setSelected(event.target.value)}>{records.map(item=><option key={item.id} value={item.id}>{time(item.createdAt)} · {statusLabel(item)}</option>)}</select></label>}
    {mode==='activity'?<ol className="activity-runs">{records.map(item=><li key={item.id}><RunSummary record={item} status={statusLabel(item)} names={names(item)} onLocate={onLocate}/><button className="text-button" onClick={()=>{setSelected(item.id);setTab('runs');onInspect();}}>查看运行记录<ArrowRight size={14}/></button></li>)}</ol>:record&&<>
     {tab==='runs'&&<><RunSummary record={record} status={statusLabel(record)} names={names(record)} onLocate={onLocate}/><GroupPlanRecord key={record.id} plan={read.data?.job?.groupPlan} bots={bots} roomId={roomId} jobId={record.id} onReviewed={read.retry}/>{read.data?.job&&<WorkEvidence record={read.data.job}/>}<h4 className="activity-subheading">工具与交接记录 · {steps.length}</h4><ol className="activity-steps">{steps.map((event,index)=><li key={index}><span>{activityEventLabel(event)}</span><small>{messageRecordEventStatus(event,record.state)}</small>{event.code&&<p className="flow-error">{explain(event.code)}</p>}</li>)}</ol>{!steps.length&&<p className="muted">{requested?'已发起调用请求，暂无执行结果。可在技术事件中核对。':'暂无可展示的工具记录。部分成员可能没有上报步骤。'}</p>}<button className="text-button" onClick={()=>setTab('events')}>查看事件详情<ArrowRight size={14}/></button></>}
     {tab==='events'&&<><p className="muted">已记录的运行与工具事件。参数与返回值可能经过脱敏或缩短，不能作为完整执行审计。</p>{!record.events.length&&<p className="activity-empty">这次工作没有已记录的事件。</p>}{record.events.map(event=><EventRecord key={event.id} roomId={roomId} jobId={record.id} jobState={record.state} event={event} revision={items.get(record.id)?.viewRevision}/>)}</>}
     {tab==='raw'&&<><p className="muted">当前工作已保存的记录投影。仅显示运行与工具事件，已隐藏工作内部状态及宿主配置。内容可能经过脱敏或截断。</p><pre className="activity-raw" aria-label="Raw 运行记录">{JSON.stringify(record,null,2)}</pre></>}
     {record.eventsLimited&&<p className="muted">当前为有界记录投影，更早步骤以原工作实际保留范围为准。</p>}
    </>}
    <p className="activity-limit muted">每页 20 次原工作；展开事件后读取已保存的参数和返回预览。</p>
   </>}
  </div>
  <div className="workspace-inline">{trail.length>0&&<button className="secondary" disabled={loading} onClick={()=>{setBefore(trail.at(-1));setTrail(value=>value.slice(0,-1));setSelected('');}}>上一页</button>}{page?.nextBefore!==undefined&&<button className="secondary" disabled={loading} onClick={()=>{setTrail(value=>[...value,before].slice(-1000));setBefore(page.nextBefore);setSelected('');}}>查看更早工作</button>}{before!==undefined&&<button className="text-button" onClick={()=>{setBefore(undefined);setTrail([]);setSelected('');}}>最近工作</button>}</div>
 </section>;
}
function RunSummary({record,status,names,onLocate}:{record:ActivityRecord;status:string;names:string;onLocate:(id:string)=>void}){
 const Icon=['blocked','unknown','stopped'].includes(record.state)?AlertCircle:record.state==='delivered'?CheckCircle2:Clock3;
 return <div className="activity-run"><header><Icon size={17}/><strong>{status}</strong></header><time>{time(record.createdAt)}</time>{record.sourceLabel&&<p>{record.sourceLabel}</p>}{names&&<p>{names}</p>}{record.reason&&<p className="muted">{explain(record.reason)}</p>}<small>模型调用 {record.calls} 次 · 事件记录 {record.events.length} 条</small><div className="workspace-inline">{record.originId&&<button className="secondary" onClick={()=>onLocate(record.originId!)}>查看原消息</button>}{record.resultMessageIds.map((id,index)=><button className="secondary" key={id} onClick={()=>onLocate(id)}>查看答复{record.resultMessageIds.length>1?' '+(index+1):''}</button>)}</div></div>;
}
