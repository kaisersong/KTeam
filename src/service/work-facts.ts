import {localLimitMessage} from '../protocol/execution-failure.js';
import {projectAssignment,noDeliveryType,type CollaborationFacts,type WorkReference} from '../ontology/collab-projection.js';
import {createHash} from 'node:crypto';
import {latestWorkRoot} from '../protocol/work-recovery-view.js';
import {KTeamError,fields,record,text} from '../errors.js';
import type {TeamStore} from './team-store.js';
import type {Upstreams} from '../adapters/upstream.js';
import {rootBudgetView} from './root-budget.js';
const version=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const labels:Record<string,string>={blocked:'执行受阻',unknown:'结果待核实',waiting:'等待交付',waiting_user:'需要本人确认',routing:'选择成员',queued:'已排队',running:'正在执行',stopping:'正在停止'};
const reasons:Record<string,string>={handoff_wait_expired:'查看已交付的结果，核对缺口后再决定是否继续',
 model_response_protocol_invalid:'请先核对工具回执，模型未能返回有效总结',
 handoff_result_unknown:'成员回执待查证，请勿重复派工'};
const changed=()=>new KTeamError('work_fact_changed',409);

export class WorkFacts{
 constructor(private upstream:Upstreams,private store:TeamStore){}
 private async eligible(roomId:string){
  const snapshot=await this.upstream.membership(roomId),room=snapshot.room as any;
  if(room?.roomId!==roomId||room.status!=='active'||room.sharedWorkspaceId||this.store.settings(roomId)?.kind!=='group'||
   this.store.state('deleted-conversation:'+roomId)||!(snapshot.members as any[]).some(m=>m.status==='active'&&m.role==='owner'&&m.subject?.kind==='user'&&m.subject.userId==='user.local'))
   throw new KTeamError('work_fact_unavailable',403);
  return {title:String(room.title).slice(0,120),scope:room.revision,roomId};
 }
 private async read(roomId:string){
  const scope=await this.eligible(roomId);
  const rows:any[]=[],j=latestWorkRoot(this.store.jobs(roomId)) as any;
  if(j&&labels[j.state]&&!j.stagedDraftPrivate&&!j.peer&&!j.masterRelay){
   const budget=rootBudgetView(this.store,j),check=j.handoffWait?.reconciliation;
   const needs=check?.receipts?.some((r:any)=>['failed','unknown','late'].includes(r.state));
   const next=localLimitMessage(j.failure)??reasons[j.failure?.code]??(needs?'核对交接凭据':j.state==='unknown'?'请核对实际结果，未确认前不要重试':
    j.state==='waiting_user'?'回到原会话处理审批或补充材料':j.state==='blocked'?'核对原会话中的阻断原因':'无需操作');
   rows.push({...scope,kind:'work',id:j.id,originId:j.originId,owner:j.activeBotId??j.groupPlan?.ownerId,
    status:labels[j.state],next,lastReceipt:j.results?.at(-1)?.messageId,
    confirmed:check?.receipts?.filter((r:any)=>r.state==='verified').length,required:check?.receipts?.length,
    nextCheckAt:check?.nextCheckAt,deadline:check?.contractDeadline??budget?.deadline,
    calls:budget?.calls,limit:budget?.limit,held:budget?.held,unknown:budget?.unknown,tools:budget?.tools,
    inputTokens:budget?.inputTokens,outputTokens:budget?.outputTokens});
  }
  return rows.map(row=>({...row,requiresDecision:row.next!=='无需操作',version:version(row)}));
 }
 async list(){
  const ids=new Set<string>();
  for(const j of this.store.jobs())if(labels[j.state]&&this.store.settings(j.roomId)?.kind==='group')ids.add(j.roomId);
  const rooms=[...ids].slice(0,48),items:any[]=[];let incomplete=rooms.length<ids.size;
  for(let i=0;i<rooms.length;i+=4){
   const batch=await Promise.allSettled(rooms.slice(i,i+4).map(id=>this.read(id)));
   for(const r of batch){if(r.status==='fulfilled')items.push(...r.value);else if(!(r.reason instanceof KTeamError&&r.reason.status===403))incomplete=true;}
  }
  return {ok:true,incomplete,items:items.sort((a,b)=>Number(b.requiresDecision)-Number(a.requiresDecision)||(a.deadline??Infinity)-(b.deadline??Infinity))};
 }
 // Resolve only pinned, authorized work references. Never expose a room-wide
 // task list, roster, message bodies or external project credentials.
 async ontology(allowed:(ref:WorkReference)=>boolean):Promise<CollaborationFacts>{
  const snapshot=await this.list(), result:CollaborationFacts={items:[],incomplete:snapshot.incomplete};
  const rows=snapshot.items.filter(allowed);
  for(const row of rows){
   try{
    const job=row.kind==='work'?this.store.job(row.id):undefined;
    const ref=job?.roomId===row.roomId?job?.task?.taskRef:undefined;
    const tasks=ref?(await this.upstream.aimp(row.roomId,'tasks')).tasks as any[]:[];
    const task=tasks.find(t=>t.roomId===row.roomId&&t.taskRef===ref);
    let declaration:unknown;
    const artifact=task?.artifacts?.length===1?task.artifacts[0]:undefined;
    if(artifact?.media_type===noDeliveryType && task.artifactVerification?.verified===true){
     const prefix='message://'+row.roomId+'/';
     if(typeof artifact.ref!=='string'||!artifact.ref.startsWith(prefix))throw changed();
     const id=artifact.ref.slice(prefix.length);
     if(!id||id.includes('/'))throw changed();
     const message=(await this.upstream.conversationMessage(row.roomId,id)).message as any;
     if(message?.messageId!==id||message.sourceRef?.kind!=='aimp_reply'||message.sourceRef.taskRef!==ref||
       message.threadId!==task.threadId)throw changed();
     declaration=message.text;
     const fresh=((await this.upstream.aimp(row.roomId,'tasks')).tasks as any[]).find(t=>t.roomId===row.roomId&&t.taskRef===ref);
     if(!fresh||fresh.revision!==task.revision||fresh.headId!==task.headId)throw changed();
    }
    const assignment=task?projectAssignment(task,declaration):undefined;
    const current=(await this.read(row.roomId)).find(r=>r.id===row.id&&r.version===row.version);
    if(!current||(ref&&this.store.job(row.id)?.task?.taskRef!==ref))throw changed();
    if(ref&&!assignment)result.incomplete=true;
    const latest=job&&this.store.job(row.id), op=latest?.currentHandoffId&&this.store.operation(latest.currentHandoffId);
    const handoff=op&&op.jobId===row.id&&op.roomId===row.roomId&&op.version===latest.handoffVersion&&op.children?.length?
     {id:version(op.id),revision:op.revision,state:op.status,deadline:op.deadline}:undefined;
    result.items.push({id:row.id,roomId:row.roomId,version:row.version,status:row.status,
     owner:row.owner,next:row.next,deadline:row.deadline,assignment,handoff});
   }catch(error){if(!(error instanceof KTeamError&&error.status===403))result.incomplete=true;}
  }
  return result;
 }
 async locate(value:unknown){
  const input=record(value);fields(input,['roomId','id','version']);
  const roomId=text(input.roomId,'room_id'),match=async()=>{
   const row=(await this.read(roomId)).find(item=>item.id===input.id&&item.version===input.version);
   if(!row)throw changed();
   return row;
  };
  const row=await match(),message=row.originId?(await this.upstream.conversationMessage(roomId,row.originId)).message:undefined;
  await match();return {ok:true,roomId,message};
 }
}
