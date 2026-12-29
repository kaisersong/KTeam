import type {TeamStore} from '../team-store.js';
import {projectGroupPlan,stageReviewId} from '../work-projection.js';
import {isLocalLimit} from '../../protocol/execution-failure.js';
import type {FailureReason,Outcome,Subject,WorkOrigin} from '../../protocol/work-insights.js';
import type {WorkResult} from './collector.js';

type Verdict=Pick<WorkResult,'outcome'|'at'|'reason'>;
export type Contribution={createdAt:number;result?:WorkResult;rootId:string};
const id=(x:unknown):x is string=>typeof x==='string'&&x.length>0;
const instant=(value:unknown)=>typeof value==='number'?value:typeof value==='string'?Date.parse(value):NaN;
const incomplete=new Set(['team_budget_exhausted','handoff_wait_expired','harness_session_busy',
 'handoff_budget_exhausted','harness_session_persist_failed','harness_runtime_close_failed',
 'tool_approval_result_unknown','work_waiting_for_members','work_waiting_for_approval','execution_timeout',
 'model_request_timeout','tool_batch_execution_unknown','host_restarted_result_unknown']);
function reason(job:any):FailureReason{
 const {code,phase,httpStatus}=job.failure;
 if(httpStatus===401||httpStatus===403||/permission|denied|forbidden|rejected|approval/.test(code))return 'permission';
 if(/network|connect|unavailable|upstream|socket/.test(code))return 'connection';
 if(/handoff|delegation|group_|member_/.test(code))return 'handoff';
 if(phase==='tool')return 'tool';
 if(phase==='model'||phase==='routing'||String(code).startsWith('model_'))return 'model';
 return 'other';
}
function receipt(row:any,bot?:string){
 return id(row?.botId)&&id(row?.messageId)&&id(row?.taskRef)&&(!bot||bot===row.botId);
}
function conclusion(job:any,bot?:string):Verdict|undefined{
 const at=instant(job.finishedAt??job.recoveredAt);
 if(!Number.isSafeInteger(at))return;
 if(!['delivered','blocked','stopped','unknown','cancelled'].includes(job.state))return;
 if(job.stopResultUnknown||job.needsReview||job.state==='unknown'||job.mailUnsettled||
    job.mailIntent?.status==='unknown'||job.codexWorkspaceRequest)return {at,outcome:'unverified'};
 if(job.state==='cancelled'||job.state==='stopped'&&['manual','fleet'].includes(job.stopCause))return {at,outcome:'cancelled'};
 const verified=Array.isArray(job.results)?job.results.filter((r:any)=>receipt(r,bot)):[];
 if(job.state==='delivered'){
  const complete=verified.length&&(!job.members?.length||job.members.every((member:string)=>verified.some((r:any)=>r.botId===member)));
  return {at,outcome:complete?'success':'unverified'};
 }
 // A resumable wait or a failure inferred from message text cannot end a goal.
 const failure=job.failure;
 if(job.state!=='blocked'||!id(failure?.code)||failure.evidence!=='captured'||failure.at!==job.finishedAt||
    incomplete.has(failure.code)||isLocalLimit(failure)||job.routingRepair?.attempted||job.groupPlanPending)return;
 if(failure.code.endsWith('_unknown')||failure.phase==='delivery')return {at,outcome:'unverified'};
 if(verified.length&&job.members?.length>verified.length)return {at,outcome:'partial'};
 return {at,outcome:'failed',reason:reason(job)};
}
function groupConclusion(group:any,jobs:any[]):Verdict|undefined{
 const plan=group.groupPlan,selected=new Set<string>(plan.members);
 if(!selected.size||selected.size!==plan.members.length)return;
 const results:Verdict[]=[];
 for(const bot of selected){
  const rows=jobs.filter(j=>j.trigger==='group-response'&&j.groupResponse?.sourceJobId===group.id&&
   j.groupResponse.botId===bot&&!j.groupResponse.researchClosure);
  const original=rows.filter(j=>!j.groupResponse.researchSummaryOf);
  if(original.length!==1||original[0].groupResponse.planningBlocked)return;
  const first=original[0];
  let verdict=conclusion(first,bot);
  // A read-only continuation delivers the same member's answer. A closure merely recaps the group.
  const summaries=rows.filter(j=>j.groupResponse.researchSummaryOf===first.id);
  if(plan.mode==='research'&&summaries.length===1&&first.state==='blocked'&&first.reason==='iteration_budget_exhausted'){
   verdict=conclusion(summaries[0],bot)??verdict;
  }
  if(!verdict)return;
  results.push(verdict);
 }
 const at=Math.max(...results.map(r=>r.at));
 const has=(outcome:Outcome)=>results.some(r=>r.outcome===outcome);
 if(has('unverified'))return {at,outcome:'unverified'};
 if(results.every(r=>r.outcome==='success'))return {at,outcome:'success'};
 if(has('cancelled'))return {at,outcome:results.every(r=>r.outcome==='cancelled')?'cancelled':'unverified'};
 if(has('success')||has('partial'))return {at,outcome:'partial'};
 const reasons=new Set(results.map(r=>r.reason));
 return {at,outcome:'failed',reason:reasons.size===1?results[0]?.reason:'other'};
}
function stageConclusion(store:TeamStore,job:any,original:Verdict):Verdict{
 const plan=projectGroupPlan(store,job);
 if(!plan?.stages.length)return {at:original.at,outcome:'unverified'};
 const reviews=plan.stages.map((stage,index)=>stage.witness&&stage.review?
  store.operation(stageReviewId(job.id,index)):undefined);
 const at=Math.max(original.at,...reviews.filter(Boolean).map(r=>instant(r.reviewedAt)));
 if(reviews.some(r=>!r||!['pass','rework'].includes(r.decision)))return {at,outcome:'unverified'};
 if(reviews.every(r=>r.decision==='pass'))return {at,outcome:'success'};
 if(reviews.some(r=>r?.decision==='rework')){
  return reviews.some(r=>r?.decision==='pass')?{at,outcome:'partial'}:{at,outcome:'failed',reason:'handoff'};
 }
 return {at,outcome:'unverified'};
}
function subjectOf(root:any):Subject{
 if(root.codexDispatch&&root.trigger==='codex-dispatch')return 'development';
 if(root.artifactPeerReview)return 'files';
 if(root.routine?.conversationReview)return 'analysis';
 if(root.groupPlan?.mode==='research')return 'answers';
 return 'unknown';
}
/** An outbox receipt or the original scheduled occurrence is the authority, never a job's claimed sender. */
export function workContribution(store:TeamStore,roomId:string,originId:string):Contribution|undefined{
 const jobs=store.jobsByOrigin(roomId,originId);
 const root=jobs.find(j=>j.id==='job-'+originId||j.trigger==='routine');
 if(!root||root.roomId!==roomId||root.originId!==originId||root.recoveryOf||root.peer||
    root.masterRelay||root.groupResponse||root.groupInput||root.stagedPriorJobId||root.researchAgreement)return;
 const createdAt=instant(root.createdAt);
 let origin:WorkOrigin='personal';
 if(root.trigger==='routine'){
  const op=store.operation(originId);
  if(!id(root.routine?.id)||!root.routine.admittedAt||op?.jobId!==root.id||op.roomId!==roomId||
    op.routineId!==root.routine.id||op.scheduledAt!==root.routine.scheduledAt||op.outcome!=='enqueued')return;
  if(!root.routine.trial)origin='scheduled';
 }else{
  if(root.trigger&&root.trigger!=='codex-dispatch')return;
  const sent=store.confirmedSubmission(roomId,originId);
  if(!sent)return;
  const input=store.operation('work-input:'+sent);
  if(root.artifactPeerReview){
   // Explicit independent inspection of a particular version. Edits to an earlier work item are not new goals.
   const peer=input?.artifactPeerReview;
   if(!peer||input.mode!=='queue'||input.roomId!==roomId||input.queuedJobId!==root.id||
      input.messageId!==originId||input.artifactReviewBotId!==root.artifactReviewBotId||
      !id(root.artifactReviewBotId)||!id(peer.toolCallId)||peer.toolCallId!==root.artifactPeerReview.toolCallId||
      !/^[a-f0-9]{64}$/.test(peer.sha256)||peer.sha256!==root.artifactPeerReview.sha256)return;
  }else if(input&&input.mode!=='independent')return;
 }
 let job=root,verdict:Verdict|undefined;
 const visited=new Set<string>();
 while(job){
  if(visited.size>=32||visited.has(job.id))throw Error('invalid_lineage');
  visited.add(job.id);
  let next=job.groupPlan?.discussionQueued&&job.groupPlan.mode!=='work'?
   groupConclusion(job,jobs):conclusion(job);
  if(next?.outcome==='success'&&job.groupPlan?.mode==='work')next=stageConclusion(store,job,next);
  if(next)verdict=next;
  const child=store.operation('work-recovery:'+job.id);
  if(!child)break;
  const recovery=jobs.find(r=>r.id===child.jobId);
  if(!recovery||recovery.trigger!=='recovery'||child.sourceJobId!==job.id||
     recovery.recoveryOf!==job.id||recovery.recoveryContext?.sourceJobId!==job.id||
     recovery.roomId!==roomId||recovery.originId!==originId||recovery.peer||recovery.masterRelay||
     recovery.groupInput||recovery.groupResponse)throw Error('invalid_recovery');
  job=recovery;
 }
 return {createdAt,rootId:root.id,result:verdict?{subject:subjectOf(root),origin,...verdict}:undefined};
}

export function proactiveTransition(store:TeamStore,before:any,after:any){
 if(!before||before.roomId!==after.roomId||!id(after.messageId)||before.messageId)return;
 const installation=store.state<string>('installation-id');
 const owner=installation?store.operation('assistant:'+installation):null;
 if(owner?.status!=='complete'||!id(owner.receipt?.botId)||owner.receipt.roomId!==after.roomId||
    store.settings(after.roomId)?.kind!=='assistant')return;
 const brief=after.id==='assistant-daily-brief:'+after.day+':'+after.slot;
 const meeting=after.id.startsWith('assistant-daily-early-meetings:'+after.roomId+':');
 const notice=after.id.startsWith('assistant-notice:')&&after.botId===owner.receipt.botId;
 const field=brief?'delivery':'status';
 if(!['attempted','unconfirmed'].includes(before[field])||after[field]!=='sent')return;
 if(brief&&(!after.items?.length||after.missed))return;
 if(notice){
  const job=store.job(after.jobId);
  if(job?.trigger!=='assistant-notice'||job.originId!==after.id||job.roomId!==after.roomId)return;
 }
 if(!brief&&!meeting&&!notice)return;
 const createdAt=instant(brief?after.at:meeting?after.checkedAt:after.decidedAt);
 const subject=brief?'writing':meeting?'schedule':'messages';
 store.insights?.result(createdAt,undefined,{at:Date.now(),subject,origin:'proactive',outcome:'success'});
}
