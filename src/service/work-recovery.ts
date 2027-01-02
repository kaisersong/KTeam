import {reserveAutomaticRecovery,unresolvedLocalExecution,verifyRecoveryEffects} from './recovery-admission.js';
import {routineSessionScope} from '../protocol/routine-execution.js';
import {unexecutedModelToolOutput} from '../protocol/model-tool-output.js';
import {processBirth,processGroup,sameProcessBirth} from '../runtime/platform-process.js';
import {Routines,routineWork} from './routines.js';
import {resumeWorkspace} from './kteam-space.js';
import {profile} from './bot-profile.js';
import {memoryReviewRooms} from '../runtime/harness-storage.js';
import {staleToolBatchApproval} from './stale-tool-batch.js';
import {sharedRuntime} from '../runtime/native.js';
import {harnessLocation,acquireHarnessStorage} from '../runtime/harness-storage.js';
import {join} from 'node:path';
import {createHash} from 'node:crypto';
import {KTeamError, fields, record, text} from '../errors.js';
import {executionFailure} from '../protocol/execution-failure.js';
import {routingAcknowledgementDelivered} from './group-conversation.js';
import {priorDiscussion} from './group-answer.js';
import {handoffChildJob} from './work-handoffs.js';
import {dependentWork as dependent,latestWorkRoot} from '../protocol/work-recovery-view.js';
import type {Upstreams} from '../adapters/upstream.js';
import type {TeamCoordinator} from './coordination.js';
import type {TeamStore} from './team-store.js';

const interrupted = (job: any) => job && !job.codexWorkspaceRequest && !job.codexDispatch && !job.groupResponse&&!job.groupInput&& ['stopped','unknown','blocked'].includes(job.state) && !['peer','assistant-relay','followup','assistant-notice','regenerate'].includes(job.trigger);
function latestWork(jobs:any[],reviewStore?:TeamStore){
 // The same dispatch reason also covers research. Only plain discussion can
 // preserve a review, and only while the cancelled approval still matches.
 const latest=latestWorkRoot(jobs,(prior,discussions)=>!!reviewStore&&discussions.every(job=>
  job.roomId===prior.roomId&&!job.trigger&&job.groupPlan?.mode==='discussion'&&job.groupPlan.discussionQueued===true
 )&&!!expiredConfirmation(reviewStore,prior));
 return routingAcknowledgementDelivered(latest,jobs)?undefined:latest;
}
const active = (job: any) => !dependent(job)&&['queued','held','routing','running','stopping'].includes(job.state);
const digest = (value: string) => createHash('sha256').update(value).digest('hex');

// Require a stopped wait and an undecided, cancelled approval in exactly the
// same scope. Never infer a timeout from model text or from the clock alone.
function expiredWait(store:TeamStore,job:any,botId:string){
 if(job?.state!=='blocked'||!job.currentHandoffId||job.activeBotId!==botId||
    !['handoff_wait_expired','tool_approval_expired'].includes(job.reason))return;
 const wait=store.operation(job.currentHandoffId);
 if(wait?.status!=='failed'||wait.roomId!==job.roomId||wait.jobId!==job.id||wait.botId!==botId||
    !wait.approvalId?.startsWith('tool-approval:'))return;
 const approval=store.operation(wait.approvalId);
 // The lifecycle lookup can seal a pending card before the wait scanner runs.
 // Its immutable host event and deadline must agree with the same failed wait.
 const last=approval?.approvalHistory?.at(-1);
 const sealed=approval?.reason==='expired'&&wait.reason===job.reason&&Number.isFinite(approval.expiresAt)&&
  approval.cancelledAt===approval.expiresAt&&last?.to==='expired'&&last.actor==='host'&&last.at===approval.expiresAt;
 if(approval?.durable&&approval.status==='cancelled'&&!approval.decision&&!approval.decidedAt&&
    (approval.reason===job.reason||sealed)&&approval.handoffId===wait.id&&approval.jobId===job.id&&
    approval.roomId===job.roomId&&approval.botId===botId){
  return [job.id,wait.id,wait.revision,approval.id,approval.revision];
 }
}
type Confirmation={witness:string;reviewTask?:string;discussion?:{taskRef:string;replies:NonNullable<ReturnType<typeof priorDiscussion>>}};
function expiredConfirmation(store:TeamStore,job:any):Confirmation|undefined{
 if(!job||job.peer||job.routine||job.artifactPeerReview||job.stopResultUnknown||job.stopCause||!job.activeBotId)return;
 if(interrupted(job)){
  const wait=expiredWait(store,job,job.activeBotId);
  if(wait)return {witness:digest(JSON.stringify([job.roomId,job.originId,wait]))};
 }
 // The owner and member can expire in the same scan, or the owner can
 // deliver a read-only summary while the delegated work is unfinished.
 if(!job.currentHandoffId||!['group','direct','assistant'].includes(store.settings(job.roomId)?.kind??''))return;
 const stage=store.operation(job.currentHandoffId);
 if(!stage?.taskRef||stage.jobId!==job.id||stage.roomId!==job.roomId||stage.botId!==job.activeBotId)return;
 // Older hosts only persisted needsReview for a delivered summary. A failed
 // parent still needs an exact task match and a cancelled member approval.
 const blocked=interrupted(job)&&job.state==='blocked'&&stage.taskRef===job.task?.taskRef;
 const timedOut=blocked&&job.reason==='handoff_wait_expired'&&stage.status==='failed'&&stage.reason===job.reason;
 const resume=job.handoffResume;
 const returned=stage.status==='returned'&&resume?.readonly&&resume.operationId===stage.id&&resume.botId===stage.botId;
 const review=returned&&job.state==='delivered'&&job.needsReview&&
  job.results?.some((r:any)=>r.botId===stage.botId&&r.taskRef===stage.taskRef&&r.messageId);
 const failed=returned&&blocked&&['model_connection_failed','model_execution_failed'].includes(job.reason);
 const replies=returned&&job.state==='noop'?priorDiscussion(store,job):undefined;
 if(!timedOut&&!review&&!failed&&!replies)return;
 for(const child of stage.children??[]){
  const peer=handoffChildJob(store,job,child);
  const wait=expiredWait(store,peer,child.botId);
  if(wait&&(timedOut||stage.results?.some((r:any)=>r.botId===child.botId&&r.state==='blocked'&&r.reason===peer.reason)))
   return {reviewTask:review?stage.taskRef:undefined,discussion:replies?{taskRef:stage.taskRef,replies}:undefined,
    witness:digest(JSON.stringify([job.roomId,job.originId,job.id,job.state,job.reason,stage.id,stage.revision,wait,replies]))};
 }
}

// Historical owners may have completed their members before a timeout
// acknowledgement suppressed the final reply. Only review a returned batch.
function timeoutReview(store:TeamStore,job:any){
 if(job?.trigger!=='recovery'||!job.currentHandoffId||job.state!=='noop'||job.stopResultUnknown)return;
 const stage=store.operation(job.currentHandoffId);
 if(!stage?.taskRef||stage.jobId!==job.id||stage.roomId!==job.roomId||stage.botId!==job.activeBotId||
    stage.status!=='returned'||job.handoffResume?.operationId!==stage.id||!stage.children?.length||
    !stage.children.every((child:any)=>handoffChildJob(store,job,child)?.state==='delivered'))return;
 const replies=priorDiscussion(store,job);
 if(replies)return {taskRef:stage.taskRef,replies};
}

interface RecoveryReply {
 botId:string;
 messageId:string;
 taskRef:string;
}

interface RecoveryBrief {
 sourceState:string;
 sourceJobId?:string;
 draftAvailable?:boolean;
 reviewGroupStages?:boolean;
 memberApprovalExpired?:boolean;
 reviewTimeoutDelivery?:boolean;
 failure?:{code:string;phase:string};
 completedReplies?:RecoveryReply[];
 unexecutedReply?:RecoveryReply;
 limited:boolean;
}

const validRef=(value:unknown):value is string=>typeof value==='string'&&/^[a-zA-Z0-9:_-]{1,160}$/.test(value);

function replyReference(value:any):RecoveryReply|undefined{
 if(validRef(value?.botId)&&validRef(value.messageId)&&validRef(value.taskRef)){
  return {botId:value.botId,messageId:value.messageId,taskRef:value.taskRef};
 }
}

async function verifyReplies(upstream:Upstreams,roomId:string,candidates:{jobId:string;reference:RecoveryReply}[]){
 const snapshot=candidates.length?await upstream.aimp(roomId,'tasks').catch(()=>undefined):undefined;
 const tasks=Array.isArray(snapshot?.tasks)?snapshot.tasks:[];
 return Promise.all(candidates.map(async ({jobId,reference})=>{
  const task=tasks.find(value=>value?.taskRef===reference.taskRef);
  const run=jobId+':'+reference.botId;
  const handoffPrefix=run+':handoff:';
  const runId=task?.runId;
  const resumedRun=typeof runId==='string'&&runId.startsWith(handoffPrefix)&&/^\d+$/.test(runId.slice(handoffPrefix.length));
  if(!task||task.roomId!==roomId||!['delivered','accepted'].includes(task.state)||
     task.artifactVerification?.verified!==true||!Array.isArray(task.artifacts)||(runId!==run&&!resumedRun))return;
  const response=await upstream.conversationMessage(roomId,reference.messageId).catch(()=>undefined);
  const actual=response?.message as any;
  if(actual?.roomId!==roomId||actual.messageId!==reference.messageId||
     actual.sender?.kind!=='agent'||actual.sender.logicalAgentId!==reference.botId||
     actual.sourceRef?.kind!=='aimp_reply'||actual.sourceRef.taskRef!==reference.taskRef||
     typeof actual.text!=='string'||!task.artifacts.some((artifact:any)=>
      artifact?.ref===`message://${roomId}/${reference.messageId}`&&artifact.sha256===digest(actual.text)))return;
  return {reference,unexecuted:unexecutedModelToolOutput(actual.text)};
 }));
}

async function verifiedDiscussion(upstream:Upstreams,roomId:string,discussion:Confirmation['discussion']){
 if(!discussion)throw new KTeamError('recovery_unavailable',409);
 const checks=await verifyReplies(upstream,roomId,discussion.replies.map(({jobId,...reference})=>({jobId,reference})));
 return checks.map(check=>{
  if(!check||check.unexecuted)throw new KTeamError('recovery_unavailable',409);
  return check.reference;
 });
}

/** Rebuild the model input from the linked work and current Room receipts. */
export async function readRecoveryContext(upstream:Upstreams,store:TeamStore,job:any):Promise<RecoveryBrief>{
 const prior=validRef(job.recoveryOf)?store.job(job.recoveryOf):undefined;
 if(job.recoveryContext?.reviewDiscussion===true){
  if(!prior||prior.roomId!==job.roomId||prior.originId!==job.originId||job.recoveryAutomatic!==false||
     store.operation('work-recovery:'+prior.id)?.jobId!==job.id)throw new KTeamError('recovery_unavailable',409);
  if(job.recoveryContext.reviewTimeoutDelivery){
   const completedReplies=await verifiedDiscussion(upstream,job.roomId,timeoutReview(store,prior));
   return {sourceJobId:prior.id,sourceState:prior.state,reviewTimeoutDelivery:true,reviewGroupStages:true,completedReplies,limited:false};
  }
  const completedReplies=await verifiedDiscussion(upstream,job.roomId,expiredConfirmation(store,prior)?.discussion);
  return {sourceJobId:prior.id,sourceState:prior.state,memberApprovalExpired:true,reviewGroupStages:true,completedReplies,limited:false};
 }
 if(!prior||prior.roomId!==job.roomId||prior.originId!==job.originId||
    !['blocked','unknown','stopped','delivered'].includes(prior.state)){
  return {sourceState:'unavailable',limited:true};
 }

 const failure=executionFailure(prior);
 const results:unknown[]=Array.isArray(prior.results)?prior.results:[];
 const marker=replyReference(job.recoveryContext?.unexecutedReply);
 const candidates=new Map<string,RecoveryReply>();
 // The explicit repair marker stays within the same verification budget.
 const recent=results.slice(-8);
 if(marker&&!recent.some(value=>replyReference(value)?.messageId===marker.messageId)){
  const original=results.find(value=>replyReference(value)?.messageId===marker.messageId);
  if(original)recent.unshift(original);
 }
 for(const result of recent.slice(0,8)){
  const reference=replyReference(result);
  if(reference)candidates.set(reference.messageId,reference);
 }

 const checks=await verifyReplies(upstream,job.roomId,[...candidates.values()].map(reference=>({jobId:prior.id,reference})));
 const completedReplies:RecoveryReply[]=[];
 let unexecutedReply:RecoveryReply|undefined;
 for(const check of checks){
  if(!check)continue;
  const {reference,unexecuted}=check;
  if(unexecuted){
   if(marker?.messageId===reference.messageId&&marker.botId===reference.botId&&marker.taskRef===reference.taskRef)unexecutedReply=reference;
  }else completedReplies.push(reference);
 }
 return {
  sourceJobId:prior.id,sourceState:prior.state,draftAvailable:!!(prior.answerDraft||prior.partialText),
  reviewGroupStages:job.recoveryContext?.reviewGroupStages===true,
  ...(job.recoveryContext?.memberApprovalExpired===true&&!job.recoveryAutomatic&&expiredConfirmation(store,prior)?.reviewTask
    ?{memberApprovalExpired:true}:{}),
  failure:failure&&{
   code:typeof failure.code==='string'&&/^[a-z0-9_]{1,80}$/.test(failure.code)?failure.code:'execution_failed',
   phase:['routing','preparing','model','tool','delivery'].includes(failure.phase)?failure.phase:'unknown',
  },
  completedReplies,unexecutedReply,
  limited:results.length>completedReplies.length+Number(!!unexecutedReply)||!!marker&&!unexecutedReply,
 };
}

type ReadJobs=TeamStore['jobs'];
const MAX_CACHED_HISTORY_ROWS=1000;

/** Link a user-requested continuation to preserved evidence. Old runs stay immutable. */
export class WorkRecovery {
 constructor(private upstream: Upstreams, private store: TeamStore, private coordinator: TeamCoordinator) {}
 async wakeSafe(){
  // The passes are ordered and may await I/O or enqueue recovery. Reuse only
  // reads made before the next database change, within this wake.
  const history=new Map<string|undefined,any[]>();
  let revision:number|undefined;
  let cachedRows=0;
  const readJobs:ReadJobs=roomId=>{
   const current=this.store.viewRevision();
   if(current!==revision){history.clear();cachedRows=0;revision=current;}
   const cached=history.get(roomId);
   if(cached)return cached;
   const jobs=this.store.jobs(roomId);
   // A large number of rooms should not keep every decoded tool trace alive.
   if(cachedRows+jobs.length<=MAX_CACHED_HISTORY_ROWS){
    history.set(roomId,jobs);
    cachedRows+=jobs.length;
   }
   return jobs;
  };
  await this.wakeRoutingRecovery(readJobs);
  await this.wakeModelRecovery(readJobs);
  await this.wakeCheckpointRecovery(readJobs);
  await this.wakeUnknownBatch(readJobs);
  // Only stale approval waits / busy recovery chains are eligible. No unknown runs.
  const rooms=new Set(readJobs().map(job=>job.roomId));
  for(const roomId of rooms){
   const jobs=readJobs(roomId),job=latestWork(jobs);
   if(memoryReviewRooms(this.store.root).includes(roomId))continue;
   if(job?.state!=='blocked'||!['harness_session_busy','handoff_wait_expired','tool_approval_result_unknown'].includes(job.reason)||this.store.settings(roomId)?.paused||jobs.some(job=>active(job)||job.state==='waiting')||this.store.operation('work-recovery:'+job.id))continue;
   const approvals=this.store.operationsWithPrefix('tool-approval:').filter(a=>a.roomId===roomId&&a.durable&&a.botId===job.activeBotId);
   for(const approval of approvals){
    if(job.reason==='tool_approval_result_unknown'&&approval.reason!=='runtime_changed_before_execution')continue;
    const binding=this.store.binding(approval.botId);if(!binding||binding.kind!=='xiaok-hosted'||binding.revision!==approval.bindingRevision||binding.fingerprint!==approval.modelFingerprint)continue;
    let bot:any,cwd:string;try{bot=((await this.upstream.listBots()).agents as any[]).find(bot=>bot.id===approval.botId);cwd=bot?resumeWorkspace(this.store,approval.botId,approval.roomId,profile(bot).workspace,approval.sessionCwd??approval.cwd):'';}catch{continue;}
    if(!bot||profile(bot).revision!==approval.profileRevision||cwd!==(approval.sessionCwd??approval.cwd))continue;
    const scope={routine:routineSessionScope(job),root:this.store.root,roomId,botId:approval.botId,bindingRevision:binding.revision,profileRevision:approval.profileRevision,fingerprint:binding.fingerprint,cwd};
    let release:(()=>void)|undefined;
    try{
     const {identity,directory}=harnessLocation(scope,cwd);release=acquireHarnessStorage(directory);
     const core=await sharedRuntime(),snapshot=await new core.FileSessionStore(join(directory,'sessions')).load('kteam_'+identity);
     const session=new core.AgentSessionState();if(!snapshot)continue;session.restoreSnapshot(snapshot);
     const batch=session.getToolBatch(),pending=staleToolBatchApproval(this.store,batch,scope);
     if(!pending)continue;
     const sameOrigin=this.store.job(batch.ownerId)?.originId===job.originId;
     // An expired approval is still a human decision point. Restarting the
     // same request here can immediately recreate the confirmation card.
     if(sameOrigin&&pending.status==='cancelled'&&
        ['handoff_wait_expired','tool_approval_expired','expired'].includes(pending.reason))continue;
     // An ended approval can still block a later independent request in the
     // session. Its own origin, admission and permissions remain in force.
     if(job.reason!=='harness_session_busy'&&!sameOrigin)continue;
     const autoId='auto-stale-batch:'+batch.ownerId+':'+batch.id;if(this.store.operation(autoId))continue;
     // Release before queue dispatch; opening the runtime revalidates all evidence.
     release();release=undefined;
     await this.continue(roomId,{jobId:job.id,requestId:'auto-stale-approval:'+job.id},autoId);break;
    }catch{/* Scope changes, active locks and unknown evidence remain blocked. */}finally{release?.();}
   }
  }
 }
 /** Retry only a first, untouched planning turn. A discussion receipt or another
  * admission for this message means that it has already been handled. */
 private untouchedTimeout(job:any,jobs:any[]){
  return job.stopCause==='timeout'&&job.reason==='execution_timeout'&&!job.stagedDelivery&&
   !job.answerDraft&&!job.partialText&&!job.groupPlan&&!job.toolTrace?.length&&
   this.store.state<any>('team-role-policy:'+job.roomId)?.status==='ready'&&
   !jobs.some(row=>row.id!==job.id&&row.originId===job.originId);
 }
 private async wakeRoutingRecovery(readJobs:ReadJobs){
  for(const roomId of new Set(readJobs().map(job=>job.roomId))){
   const jobs=readJobs(roomId),job=latestWork(jobs),failure=job&&executionFailure(job),team=this.store.settings(roomId);
   if(!job||job.trigger||job.recoveryOf||job.routingRepair?.attempted||!job.groupPlanPending||team?.kind!=='group'||team.mode!=='auto'||team.paused||team.quiet||job.state!=='blocked'||!failure||failure.phase!=='routing'||failure.evidence!=='captured'||job.stopResultUnknown||job.task||job.harness||job.executionScope||job.results?.length||(job.toolTrace??[]).some((event:any)=>!event.type||event.type.startsWith('tool_'))||jobs.some(active)||this.store.operation('work-recovery:'+job.id)||memoryReviewRooms(this.store.root).includes(roomId))continue;
   const timeout=failure.code==='execution_timeout'&&this.untouchedTimeout(job,jobs);
   if(!timeout&&failure.code!=='group_plan_invalid')continue;
   const at=Date.parse(job.createdAt);if(!Number.isFinite(at)||Date.now()-at<0||Date.now()-at>86400000)continue;
   const autoId=(timeout?'auto-routing-timeout:':'auto-routing-format:')+job.id;
   try{
    const tasks=(await this.upstream.aimp(roomId,'tasks')).tasks as any[];
    if(!this.view(roomId,tasks)?.canContinue)continue;
    await this.continue(roomId,{jobId:job.id,requestId:autoId},autoId,()=>{
     if(!timeout)return;
     const current=this.store.job(job.id),settings=this.store.settings(roomId);
     if(!current||settings?.mode!=='auto'||settings.quiet||!this.untouchedTimeout(current,this.store.jobs(roomId)))
      throw new KTeamError('recovery_unavailable',409);
    });
   }catch{/* Unverified scope and active work remain stopped; no tools are replayed. */}
  }
 }
 private async wakeModelRecovery(readJobs:ReadJobs){
  for(const roomId of new Set(readJobs().map(job=>job.roomId))){
   const jobs=readJobs(roomId),job=latestWork(jobs),failure=job&&executionFailure(job);
   if(job)await this.retryGroupReplyFormat(job,jobs);
   if(!job||job.state!=='blocked'||failure?.phase!=='model'||job.stopResultUnknown||!job.finishedAt||Date.now()-Date.parse(job.finishedAt)<5000||this.store.settings(roomId)?.paused||jobs.some(job=>active(job)||job.state==='waiting')||this.store.operation('work-recovery:'+job.id)||memoryReviewRooms(this.store.root).includes(roomId))continue;
   const groupReview=failure.code==='model_connection_failed'&&failure.evidence==='captured'
    &&jobs.some(next=>next.state==='queued'&&next.afterJobId===job.id)&&this.interruptedGroupReview(job);
   if(failure.code!=='execution_admission_unverified'&&!groupReview)continue;
   const autoId=groupReview?'auto-group-review:'+digest(JSON.stringify([roomId,job.originId])):'auto-admission:'+job.id;
   if(this.store.operation(autoId))continue;
   // Every started tool needs its own durable finished receipt. A later model
   // event alone does not prove that external effects or child processes ended.
   const trace=job.toolTrace??[];
   const pending=new Map<string,number>();let unknown=false;for(const event of trace){const key=JSON.stringify([event.runId,event.name]);if(event.type==='tool_started')pending.set(key,(pending.get(key)??0)+1);else if(event.type==='tool_finished'){if(event.state!=='completed')unknown=true;pending.set(key,Math.max(0,(pending.get(key)??0)-1));}}
   if(unknown)continue;
   const suspended=[...pending].filter(([,count])=>count>0);
   if(suspended.some(([key,count])=>count!==1||!trace.some((event:any)=>event.type==='run_suspended'&&event.runId===JSON.parse(key)[0])))continue;
   if(this.store.operationsWithPrefix('harness-process:'+job.id+':').some(row=>row.state!=='stopped'||row.stopConfirmed!==true)||this.store.state('harness-fence:'+job.activeBotId))continue;
   const approvals=this.store.operationsWithPrefix('tool-approval:').filter(row=>row.jobId===job.id);
   if(approvals.some(row=>row.durable?!['completed','denied','superseded'].includes(row.status):row.status==='pending'))continue;
   try{
    const binding=this.store.binding(job.activeBotId);if(!binding||binding.revision!==job.task?.bindingRevision)continue;
    if(suspended.length&&!await this.completedSuspendedTools(job,binding,suspended,approvals))continue;
    if(job.executionScope){const captured=job.executionScope.binding;if(captured?.revision!==binding.revision||captured?.fingerprint!==binding.fingerprint)continue;const bot=((await this.upstream.listBots()).agents as any[]).find(bot=>bot.id===job.activeBotId&&!bot.archivedAt);if(!bot||profile(bot).revision!==job.executionScope.profileRevision)continue;}
    const tasks=(await this.upstream.aimp(roomId,'tasks')).tasks as any[];
    const old=tasks.find(task=>task.taskRef===job.task?.taskRef);
    if(!old||old.state!=='halted')continue;
    await this.continue(roomId,{jobId:job.id,requestId:autoId},autoId);
   }catch{/* Retry observations later. Explicit denial never changes this job's eligibility. */}
  }
 }
 /** Retry an isolated, tool-free group reply against the same source once. */
 private async retryGroupReplyFormat(source:any,jobs:any[]){
  const roomId=source.roomId,settings=this.store.settings(roomId);
  if(this.store.workPaused()||settings?.kind!=='group'||settings.paused||settings.quiet||
   !['waiting','delivered','noop','running'].includes(source.state)||
   memoryReviewRooms(this.store.root).includes(roomId))return;
  const replies=jobs.filter(job=>job.originId===source.originId&&job.groupResponse?.sourceJobId===source.id);
  const candidates=replies.filter(job=>{
   const failure=executionFailure(job),reply=job.groupResponse;
   const age=Date.now()-Date.parse(job.finishedAt??'');
   return job.state==='blocked'&&!reply?.researchClosure&&!job.groupReplyFormatRetry&&!job.stopResultUnknown
    &&failure?.code==='model_response_protocol_invalid'&&failure.phase==='model'&&failure.evidence==='captured'
    &&age>=5000&&age<=86400000&&reply.mode!=='research'&&!reply.planningBlocked&&job.activeBotId===reply.botId
    &&source.groupPlan?.members.includes(reply.botId)&&!job.results?.length&&!job.toolTrace?.length
    &&!job.currentHandoffId&&!job.answerDraft
    &&!replies.some(other=>other.id!==job.id&&other.groupResponse.botId===reply.botId)
    &&!this.store.operation('group-reply-format:'+job.id);
  });
  if(!candidates.length)return;
  try{
   const tasks=(await this.upstream.aimp(roomId,'tasks')).tasks as any[];
   const membership=await this.upstream.membership(roomId);
   await this.coordinator.guardConversation(roomId,membership);
   if((membership.room as any)?.status!=='active')return;
   const roster=(await this.upstream.listBots()).agents as any[];
   for(const prior of candidates){
    const botId=prior.groupResponse.botId,binding=this.store.binding(botId),captured=prior.executionScope?.binding;
    const bot=roster.find(bot=>bot.id===botId&&!bot.archivedAt);
    if(!bot||profile(bot).revision!==prior.executionScope?.profileRevision||
      this.store.state('source-changing:'+botId)||this.store.state('harness-fence:'+botId)||
      binding?.kind!=='xiaok-hosted'||binding.revision!==captured?.revision||binding.fingerprint!==captured?.fingerprint||
      !tasks.some(task=>task.taskRef===prior.task?.taskRef&&task.state==='halted')||
      !(membership.members as any[]).some(member=>member.status==='active'&&member.subject?.logicalAgentId===botId))continue;
    this.store.transaction(()=>{
     const current=this.store.job(prior.id),currentJobs=this.store.jobs(roomId),operationId='group-reply-format:'+prior.id;
     if(this.store.workPaused()||this.store.settings(roomId)?.revision!==settings.revision||
      latestWork(currentJobs)?.id!==source.id||current?.state!=='blocked'||current.stopResultUnknown||
      currentJobs.some(other=>other.id!==prior.id&&other.groupResponse?.botId===botId&&other.originId===source.originId)||
      this.store.operation(operationId)||this.store.hasGeneratedFiles(roomId,prior.id)||
      this.store.operationsWithPrefix('tool-approval:').some(row=>row.jobId===prior.id)||
      this.store.operationsWithPrefix('harness-process:'+prior.id+':').length)return;
     reserveAutomaticRecovery(this.store,source);
     const id='job-'+operationId;
     this.store.enqueueFollowup({id,roomId,originId:source.originId,trigger:'group-response',
      groupResponse:structuredClone(prior.groupResponse),groupReplyFormatRetry:true,
      dependsOnJobIds:prior.dependsOnJobIds??[]});
     this.store.saveOperation({id:operationId,sourceJobId:prior.id,jobId:id,status:'queued'},0);
    });
   }
  }catch{/* Scope or terminal task receipts could not be verified. */}
 }
 /** A network failure during group review can strand every later message.
  * Reopen that review once for the original user turn, with old stage receipts. */
 private interruptedGroupReview(job:any){
  const settings=this.store.settings(job.roomId),plan=job.groupPlan;
  if(settings?.kind!=='group'||settings.mode!=='auto'||settings.quiet||plan?.mode!=='work'||plan.ownerId!==job.activeBotId||!plan.stageOperations?.some(Boolean)||job.results?.length)return false;
  if((job.toolTrace??[]).some((event:any)=>!event.type||event.type.startsWith('tool_')))return false;
  return plan.stageOperations.filter(Boolean).every((id:string)=>{
   const operation=this.store.operation(id);
   return operation?.jobId===job.id&&operation.roomId===job.roomId&&operation.botId===job.activeBotId&&operation.status==='returned'
    &&operation.results?.length>0&&operation.results.every((result:any)=>['delivered','blocked','stopped','cancelled','noop'].includes(result.state));
  });
 }
 /** A suspended tool emits started before asking for approval, then completes
  * under another run id. Check the real checkpoint instead of pairing run ids. */
 private async completedSuspendedTools(job:any,binding:any,suspended:[string,number][],approvals:any[]){
  if(binding.kind!=='xiaok-hosted'||typeof job.harness?.cwd!=='string')return false;
  const required=new Map<string,number>();for(const [key]of suspended){const name=JSON.parse(key)[1];required.set(name,(required.get(name)??0)+1);}
  for(const [name,count]of required)if(approvals.filter(row=>row.durable&&row.status==='completed'&&row.toolName===name&&row.bindingRevision===binding.revision&&row.modelFingerprint===binding.fingerprint).length<count)return false;
  let release:(()=>void)|undefined;
  try{
   const bot=((await this.upstream.listBots()).agents as any[]).find(bot=>bot.id===job.activeBotId&&!bot.archivedAt);if(!bot||resumeWorkspace(this.store,job.activeBotId,job.roomId,profile(bot).workspace,job.harness.cwd)!==job.harness.cwd)return false;
   if(approvals.some(row=>row.durable&&row.profileRevision!==profile(bot).revision))return false;
   const {identity,directory}=harnessLocation({routine:routineSessionScope(job),root:this.store.root,roomId:job.roomId,botId:job.activeBotId,bindingRevision:binding.revision,fingerprint:binding.fingerprint},job.harness.cwd);
   release=acquireHarnessStorage(directory);const core=await sharedRuntime(),snapshot=await new core.FileSessionStore(join(directory,'sessions')).load('kteam_'+identity);
   if(!snapshot||snapshot.cwd!==job.harness.cwd||snapshot.toolBatch||!JSON.stringify(snapshot.messages).includes(job.originId))return false;
   const calls=new Set<string>(),results=new Set<string>();for(const message of snapshot.messages??[])for(const block of message.content??[]){if(block.type==='tool_use'){if(!block.id||calls.has(block.id))return false;calls.add(block.id);}else if(block.type==='tool_result'){if(!block.tool_use_id||results.has(block.tool_use_id))return false;results.add(block.tool_use_id);}}
   return calls.size>0&&[...calls].every(id=>results.has(id))&&[...results].every(id=>calls.has(id));
  }catch{return false;}finally{release?.();}
 }
 /** Reconcile only the legacy checkpoint-only fence. Unknown process shutdowns stay fenced. */
 private async reconcileCheckpointFence(roomId:string,botId:string){
  const fence=this.store.state<any>('harness-fence:'+botId);if(!fence)return true;
  if(fence.reason!=='harness_runtime_close_failed'||typeof fence.jobId!=='string')return false;
  const job=this.store.job(fence.jobId),binding=this.store.binding(botId);
  if(fence.reason!=='harness_runtime_close_failed'||!job||job.roomId!==roomId||job.activeBotId!==botId||job.state!=='blocked'||job.stopResultUnknown||[...(job.toolTrace??[])].reverse().find((event:any)=>['run_failed','run_aborted'].includes(event.type))?.code!=='session_save_locked'||!binding||binding.kind!=='xiaok-hosted')return false;
  const captured=job.recoveryBindings?.[botId];if(!captured||captured.revision!==binding.revision||captured.fingerprint!==binding.fingerprint)return false;
  if(this.store.jobs().some(candidate=>candidate.activeBotId===botId&&(active(candidate)||candidate.state==='waiting')))return false;
  const processes=this.store.operationsWithPrefix('harness-process:'+job.id+':');
  for(const row of processes){
   if(row.state!=='stopped'||row.stopConfirmed===false)return false;
   if(row.pgid!=null){
    if(!Number.isSafeInteger(row.pgid)||row.pgid<=0)return false;
    try{if(processGroup(row.pgid,undefined,{birth:row.birth}).length)return false;}catch{return false;}
   }
   if(row.pid==null)continue;
   if(!Number.isSafeInteger(row.pid)||row.pid<=0)return false;
   try{process.kill(row.pid,0);}catch(error){if((error as NodeJS.ErrnoException).code==='ESRCH')continue;return false;}
   try{
    const actual=processBirth(row.pid);
    if(!actual||!row.birth||!sameProcessBirth(row.birth,row.birth)||sameProcessBirth(actual,row.birth))return false;
   }catch{return false;}
  }
  const task=((await this.upstream.aimp(roomId,'tasks')).tasks as any[]).find(task=>task.taskRef===job.task?.taskRef);if(task&&!['halted','delivered','rejected','expired','cancelled'].includes(task.state))return false;
  let release:(()=>void)|undefined;
  try{
   const bot=((await this.upstream.listBots()).agents as any[]).find(bot=>bot.id===botId&&!bot.archivedAt);if(!bot)return false;
   const cwd=resumeWorkspace(this.store,botId,roomId,profile(bot).workspace,job.harness?.cwd);if(job.harness?.cwd!==cwd)return false;
   const {identity,directory}=harnessLocation({routine:routineSessionScope(job),root:this.store.root,roomId,botId,bindingRevision:binding.revision,fingerprint:binding.fingerprint},cwd);release=acquireHarnessStorage(directory);
   const core=await sharedRuntime(),sessions=new core.FileSessionStore(join(directory,'sessions')),snapshot=await sessions.load('kteam_'+identity);if(!snapshot)return false;
   // Prove the checkpoint store accepts its saved state. This never executes a pending tool batch.
   await sessions.save(snapshot);
   return this.store.transaction(()=>{
    const current=this.store.state<any>('harness-fence:'+botId);
    if(current?.jobId!==job.id||current.reason!==fence.reason)return false;
    const live=this.store.operationsWithPrefix('harness-process:'+job.id+':');
    if(live.length!==processes.length||processes.some(row=>this.store.operation(row.id)?.revision!==row.revision))return false;
    // Old checkpoint rows predate stopConfirmed. Only the exact PID receipts verified
    // above may be upgraded, atomically with releasing the checkpoint fence.
    const at=new Date().toISOString();
    for(const row of processes)if(row.pid&&row.stopConfirmed===undefined)
     this.store.saveOperation({...row,stopConfirmed:true,stopReconciledAt:at},row.revision);
    this.store.setState('harness-checkpoint-reconciled:'+job.id,{at,sessionId:snapshot.sessionId,processIds:processes.map(row=>row.id)});
    this.store.setState('harness-fence:'+botId,null);
    return true;
   });
  }catch{return false;}finally{release?.();}
 }
 private async wakeCheckpointRecovery(readJobs:ReadJobs){
  for(const roomId of new Set(readJobs().map(job=>job.roomId))){
   const jobs=readJobs(roomId),job=latestWork(jobs);
   if(!job||job.state!=='blocked'||!['harness_runtime_close_failed','harness_session_persist_failed','handoff_budget_exhausted'].includes(job.reason)||this.store.settings(roomId)?.paused||jobs.some(job=>active(job)||job.state==='waiting')||this.store.operation('work-recovery:'+job.id)||memoryReviewRooms(this.store.root).includes(roomId))continue;
   const attempt='auto-checkpoint:'+digest(JSON.stringify([roomId,job.originId,job.reason]));
   // A recovery has a new job ID, while the original turn and failure remain the same.
   if(this.store.operation(attempt)||jobs.some(candidate=>candidate.originId===job.originId&&candidate.reason===job.reason&&this.store.operation('auto-checkpoint:'+candidate.id)))continue;
   if(job.reason==='harness_runtime_close_failed'&&!this.store.state('harness-fence:'+job.activeBotId)&&
    !this.store.state('harness-checkpoint-reconciled:'+job.id))continue;
   try{
    if(!await this.reconcileCheckpointFence(roomId,job.activeBotId))continue;
    const tasks=(await this.upstream.aimp(roomId,'tasks')).tasks as any[];
    if(!this.view(roomId,tasks)?.canContinue)continue;
    await this.continue(roomId,{jobId:job.id,requestId:attempt},attempt);
   }catch{/* Retry observations on the next tick; no old model/tool action is replayed here. */}
  }
 }
 private async wakeUnknownBatch(readJobs:ReadJobs){
  for(const roomId of new Set(readJobs().map(job=>job.roomId))){
   const jobs=readJobs(roomId),job=latestWork(jobs);
   if(!job||!interrupted(job)||!(job.reason==='tool_batch_execution_unknown'||executionFailure(job)?.code==='host_restarted_result_unknown')||this.store.settings(roomId)?.paused||jobs.some(job=>active(job)||job.state==='waiting')||this.store.operation('work-recovery:'+job.id)||memoryReviewRooms(this.store.root).includes(roomId))continue;
   const botId=job.activeBotId;
   if(typeof botId!=='string'||!botId)continue;
   const binding=this.store.binding(botId);if(!binding||binding.kind!=='xiaok-hosted'||job.stopResultUnknown||this.store.state('harness-fence:'+botId))continue;
   let release:(()=>void)|undefined;
   try{
    const bot=((await this.upstream.listBots()).agents as any[]).find(bot=>bot.id===botId&&!bot.archivedAt);if(!bot)continue;
    const cwd=resumeWorkspace(this.store,botId,roomId,profile(bot).workspace,job.harness?.cwd),{identity,directory}=harnessLocation({routine:routineSessionScope(job),root:this.store.root,roomId,botId,bindingRevision:binding.revision,fingerprint:binding.fingerprint},cwd);
    release=acquireHarnessStorage(directory);const core=await sharedRuntime(),snapshot=await new core.FileSessionStore(join(directory,'sessions')).load('kteam_'+identity),batch=snapshot?.toolBatch;
    if(!batch||!['executing','preparing'].includes(batch.state))continue;
    let owner=job;const seen=new Set<string>();while(owner&&owner.id!==batch.ownerId&&!seen.has(owner.id)){seen.add(owner.id);owner=this.store.job(owner.recoveryOf);}
    if(!owner||owner.id!==batch.ownerId||owner.roomId!==roomId||owner.originId!==job.originId||owner.activeBotId!==botId||!interrupted(owner)||owner.stopResultUnknown)continue;
    const autoId='auto-unknown-batch:'+botId+':'+batch.id;if(this.store.operation(autoId))continue;
    release();release=undefined;await this.continue(roomId,{jobId:job.id,requestId:'auto-result-check:'+job.id},autoId);
   }catch{/* Active owners and unverifiable sources are never replayed. */}finally{release?.();}
  }
 }
 view(roomId: string, tasks: any[]) {
  const jobs = this.store.jobs(roomId), job = latestWork(jobs,this.store);
  return this.describe(roomId,tasks,jobs,job);
 }
 // An explicit work-detail selection can outlive both the conversation page
 // and the recent approvals list. It is never an authorization to run a tool.
 expiredApproval(job:any){
  if(!job||this.store.operation('work-recovery:'+job.id))return;
  return expiredConfirmation(this.store,job)?.witness;
 }
 private describe(roomId:string,tasks:any[],jobs:any[],job:any){
  const confirmation=expiredConfirmation(this.store,job),reviewTask=confirmation?.reviewTask;
  if (!interrupted(job)&&!reviewTask) return null;
  const continuation = this.store.operation('work-recovery:' + job.id);
  const failure = executionFailure(job);
  const priorTask = tasks.find(task => task.taskRef === (reviewTask??job.task?.taskRef));
  const needsStop = unresolvedLocalExecution(this.store,job) || !!confirmation&&this.store.hasActiveWork(roomId) || (reviewTask
   ? !['delivered','accepted'].includes(priorTask?.state)
   : priorTask && ['proposed','committed','working','blocked','result_unknown'].includes(priorTask.state));
  return {jobId: job.id, state: job.state, hostInterrupted: failure?.code === 'host_restarted_result_unknown',
   ...(confirmation?{approvalExpired:true}:{}),...(reviewTask?{memberApprovalExpired:true}:{}),
   canContinue: job.handoffRecovery!=='interrupted' && !job.artifactPeerReview && !this.store.workPaused() && !this.store.settings(roomId)?.paused && !jobs.some(active) && !needsStop && !continuation,
   reason: this.store.workPaused() || this.store.settings(roomId)?.paused ? 'team_paused' : needsStop ? 'recovery_waiting_stop' : undefined,
   hasGeneratedFiles:this.store.hasGeneratedFiles(roomId,job.id), hasDraft: !!(job.answerDraft || job.partialText), completedReplies: (job.results ?? []).length,
   native: !!job.activeBotId && this.store.binding(job.activeBotId)?.kind === 'local-native'};
 }
 async continue(roomId: string, value: unknown, autoId?:string, assertCurrent=()=>{}) {
  const input = record(value); fields(input, ['jobId','requestId','unexecutedReplyId','expiredApproval']);
  const jobId = text(input.jobId, 'job_id'), requestId = text(input.requestId, 'request_id', 128);
  await this.coordinator.guardConversation(roomId);
  let prior = this.store.job(jobId);
  const confirmation=prior?.roomId===roomId&&input.unexecutedReplyId===undefined?expiredConfirmation(this.store,prior):undefined;
  const selected=input.expiredApproval!==undefined;
  if((autoId&&confirmation)||(selected&&(!confirmation||input.expiredApproval!==confirmation.witness||autoId)))
   throw new KTeamError('recovery_unavailable',409);
  const timeout=!autoId&&!selected&&input.unexecutedReplyId===undefined&&prior?.roomId===roomId?timeoutReview(this.store,prior):undefined;
  const reviewTask=confirmation?.reviewTask,discussion=timeout??confirmation?.discussion;
  if(discussion&&!selected&&!timeout)throw new KTeamError('recovery_unavailable',409);
  if(reviewTask||discussion){
   // Keep the delivered receipt intact. Only its owner may review the remaining
   // work in a fresh admission, after verifying both parent and child effects.
   prior={...prior,state:'blocked',task:{taskRef:reviewTask??discussion?.taskRef},members:[prior.activeBotId],
    results:(prior.results??[]).filter((r:any)=>r.botId!==prior.activeBotId)};
  }
  let unexecutedReply:any;
  if(input.unexecutedReplyId!==undefined){
   if(autoId||prior?.roomId!==roomId||prior.state!=='delivered'||this.store.jobs(roomId).some(job=>job.state==='waiting'))throw new KTeamError('recovery_unavailable',409);
   const replyId=text(input.unexecutedReplyId,'message_id'),receipt=prior.results?.find((result:any)=>result.messageId===replyId);if(!receipt)throw new KTeamError('recovery_unavailable',409);
   const actual=(await this.upstream.conversationMessage(roomId,replyId)).message as any;
   if(actual.sender?.logicalAgentId!==receipt.botId||actual.sourceRef?.kind!=='aimp_reply'||actual.sourceRef?.taskRef!==receipt.taskRef||!unexecutedModelToolOutput(String(actual.text??'')))throw new KTeamError('recovery_unavailable',409);
   unexecutedReply={messageId:replyId,botId:receipt.botId,taskRef:receipt.taskRef};
   // Local recovery evidence only. The old delivery and canonical artifact stay immutable.
   prior={...prior,state:'blocked',results:prior.results.filter((result:any)=>result!==receipt),failure:{code:'model_response_protocol_invalid',phase:'delivery',botId:receipt.botId,model:receipt.model,at:new Date().toISOString(),evidence:'captured'}};
  }
  if (!prior || prior.roomId !== roomId || !interrupted(prior)) throw new KTeamError('recovery_unavailable', 409);
  if(prior.artifactPeerReview)throw new KTeamError('artifact_peer_restart_required',409);
  const stagedFence=prior.stagedDelivery?this.store.operation('staged-interrupt:'+jobId):undefined;
  const operationId = 'work-recovery:' + jobId, existing = this.store.operation(operationId);
  if (existing) return {ok: true, jobId: existing.jobId, reused: true};
  const current=(jobs:any[])=>latestWork(jobs,confirmation?this.store:undefined)?.id===jobId;
  const initial=this.store.jobs(roomId);
  if (!selected&&!current(initial)) throw new KTeamError('recovery_superseded', 409);
  if (this.store.workPaused() || this.store.settings(roomId)?.paused) throw new KTeamError('team_paused', 409);
  if (selected?this.store.hasActiveWork(roomId):initial.some(active)) throw new KTeamError('recovery_in_progress', 409);
  const tasks = (await this.upstream.aimp(roomId, 'tasks')).tasks as any[];
  const concurrent = this.store.operation(operationId);
  if (concurrent) return {ok: true, jobId: concurrent.jobId, reused: true};
  if(unexecutedReply){const task=tasks.find(task=>task.taskRef===unexecutedReply.taskRef);if(!task||!['delivered','accepted'].includes(task.state)||task.artifactVerification?.verified!==true)throw new KTeamError('recovery_waiting_stop',409);}
  else if (!(selected||timeout?this.describe(roomId,tasks,this.store.jobs(roomId),discussion?prior:this.store.job(jobId)):this.view(roomId,tasks))?.canContinue)
   throw new KTeamError('recovery_waiting_stop', 409);
  if(discussion){
   const task=tasks.find(t=>t.taskRef===discussion.taskRef);
   if(!['halted','expired','cancelled','declined'].includes(task?.state))throw new KTeamError('recovery_waiting_stop',409);
   await verifiedDiscussion(this.upstream,roomId,discussion);
  }
  const members = await this.upstream.membership(roomId);
  const delivered = new Set((prior.results ?? []).map((result: any) => result.botId));
  const botIds = [...new Set<string>([prior.activeBotId, ...(prior.members ?? []), ...(routineWork(prior)?[prior.routine.botId]:[])].filter((id): id is string => !!id && !delivered.has(id)))];
  for (const botId of botIds) {
   if (!this.store.binding(botId) || !(members.members as any[]).some(member => member.status === 'active' && member.subject?.logicalAgentId === botId)) throw new KTeamError('recovery_member_changed', 409);
   if (!await this.reconcileCheckpointFence(roomId,botId)) throw new KTeamError('native_stop_unconfirmed', 409);
  }
  await verifyRecoveryEffects(this.upstream,this.store,prior,tasks);
  // Scheduled runs have an owner receipt rather than a Room message.
  const routine=routineWork(prior)?await new Routines(this.upstream,this.store).recoverySource(prior):undefined;
  if(!routine)await this.upstream.conversationMessage(roomId, prior.originId);
  await this.coordinator.guardConversation(roomId);
  assertCurrent();
  return this.store.transaction(() => {
   if(autoId&&(this.store.operation(autoId)||this.store.jobs(roomId).some(job=>job.state==='waiting')))throw new KTeamError('recovery_in_progress',409);
   const old = this.store.operation(operationId);
   if (old) return {ok: true, jobId: old.jobId, reused: true};
   if(timeout&&JSON.stringify(timeoutReview(this.store,this.store.job(jobId)))!==JSON.stringify(timeout))throw new KTeamError('recovery_unavailable',409);
   if(confirmation&&(expiredConfirmation(this.store,this.store.job(jobId))?.witness!==confirmation.witness||
      this.store.hasActiveWork(roomId)))throw new KTeamError('recovery_unavailable',409);
   if(prior.stagedDelivery&&this.store.operation('staged-interrupt:'+jobId)?.revision!==stagedFence?.revision)throw new KTeamError('recovery_in_progress',409);
   const jobs=this.store.jobs(roomId);
   if ((!selected&&!current(jobs)) || jobs.some(active)) throw new KTeamError('recovery_in_progress', 409);
   if (this.store.workPaused() || this.store.settings(roomId)?.paused) throw new KTeamError('team_paused', 409);
   if(routine)new Routines(this.upstream,this.store).assertJob({...prior,trigger:'recovery',routine});
   if(unresolvedLocalExecution(this.store,this.store.job(jobId)))throw new KTeamError('recovery_waiting_stop',409);
   if(autoId)reserveAutomaticRecovery(this.store,prior);
   const nextId = 'job-recovery-' + digest(jobId).slice(0, 32);
   if(autoId)this.store.saveOperation({id:autoId,sourceJobId:jobId,status:'queued'},0);
   this.store.saveOperation({id: operationId, jobId: nextId, sourceJobId: jobId, requestId, status: 'queued'}, 0);
   this.store.enqueueFollowup({id: nextId, roomId, originId: prior.originId, trigger: 'recovery', memorySource:prior.memorySource, ...(prior.stagedDelivery?{stagedPriorJobId:prior.id,stagedDelivery:true}:{}), ...(prior.groupPlanPending||prior.routingRepair?.fallback==='discussion'?{groupPlanPending:true}:{}), ...(prior.groupPlan&&prior.routingRepair?.fallback!=='discussion'?{groupPlan:structuredClone(prior.groupPlan)}:{}), ...(prior.groupResponse?{groupResponse:structuredClone(prior.groupResponse)}:{}), ...(routine?{routine}:{}), recoveryOf: jobId, recoveryAutomatic:!!autoId, recoveryBotIds: botIds,
    recoveryContext: {sourceJobId: jobId,unexecutedReply,...(timeout?{reviewTimeoutDelivery:true}:reviewTask||discussion?{memberApprovalExpired:true}:{}),
     ...(discussion?{reviewDiscussion:true}:{}),reviewGroupStages:prior.groupPlan?.mode==='work'&&!!(prior.recoveryContext?.reviewGroupStages||prior.task||prior.currentHandoffId||prior.groupPlan.stageOperations?.some(Boolean)||this.store.operationsWithPrefix('work-handoff:').some(op=>op.jobId===prior.id))},
    recoveryBindings: Object.fromEntries(botIds.map(id => [id, this.store.binding(id)]))});
   for(const queued of this.store.jobs(roomId).filter(job=>dependent(job)&&job.afterJobId===prior.id)){queued.afterJobId=nextId;this.store.save(queued);}
   return {ok: true, jobId: nextId, reused: false};
  });
 }
}
