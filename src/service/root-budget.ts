import {allowance,full,settlement,sourceScope} from './host-decisions.js';
import {KTeamError} from '../errors.js';
import type {BudgetScope,CallBudgetPolicy} from '../protocol/call-budgets.js';
import {budgetExceeded,callBudgetPolicy} from './call-budgets.js';
import type {TeamSettings,TeamStore} from './team-store.js';

type Ledger={rootId:string;limit?:number;calls:number;delegatedCalls?:number;groupRelayCalls?:number;tools:number;final:number;inReview:number;
 inputTokens:number;outputTokens:number;unknown:number;pending:number;deadline?:number;revision:number};
const key=(id:string)=>'root-work-budget:'+id;
const parent=(j:any)=>j.peer?.rootJobId??j.masterRelay?.rootJobId??j.groupResponse?.sourceJobId??
 j.recoveryContext?.sourceJobId??j.groupInput?.sourceJobId;
function ancestry(store:TeamStore,job:any){
 const chain=[job],seen=new Set<string>();
 let root=job;
 while(parent(root)){
  if(seen.has(root.id)||seen.size>=32)throw new KTeamError('root_work_invalid',409);
  seen.add(root.id);const source=store.job(parent(root));
  if(!source)throw new KTeamError('root_work_missing',409);
  chain.push(source);root=source;
 }
 const owner=chain.find(work=>work.recoveryContext?.sourceJobId)??root;
 return {root,owner,chain};
}
// Only a user continuation with a distinct contract may outlive the original
// deadline. Its siblings still use the original deadline and share all charges.
function continuationDeadline(store:TeamStore,owner:any){
 if(owner.trigger!=='recovery'||owner.recoveryAutomatic!==false||!owner.recoveryOf||
    owner.recoveryOf!==owner.recoveryContext?.sourceJobId||!owner.task?.taskRef)return;
 const deadline=Date.parse(owner.task.terms?.deadline);
 if(!Number.isFinite(deadline))return;
 const receipt=store.operation('work-recovery:'+owner.recoveryOf);
 if(receipt?.jobId!==owner.id||receipt.sourceJobId!==owner.recoveryOf)return;
 const prior=store.job(owner.recoveryOf);
 if(!prior||prior.roomId!==owner.roomId||prior.originId!==owner.originId||prior.task?.taskRef===owner.task.taskRef)return;
 const key='recovery-deadline:'+owner.id,previous=store.state<number>(key);
 return {key,previous,at:Math.min(previous??Infinity,deadline)};
}
function assistantLineage(store:TeamStore,work:ReturnType<typeof ancestry>,team:TeamSettings){
 const {root,chain}=work;
 if(team.kind!=='assistant'||root.roomId!==team.roomId||root.id!=='job-'+root.originId||root.trigger||
    root.groupPlan||root.routine||root.codexDispatch||root.peer||root.masterRelay||root.groupResponse||root.groupInput)return false;
 for(const current of chain.slice(0,-1)){
  if(current.trigger!=='recovery'||current.peer||current.groupResponse||current.routine||current.masterRelay||current.groupInput||
     current.roomId!==root.roomId||current.originId!==root.originId||
     current.recoveryOf!==current.recoveryContext?.sourceJobId||!current.recoveryOf||parent(current)!==current.recoveryOf)return false;
  const receipt=store.operation('work-recovery:'+current.recoveryOf);
  if(receipt?.jobId!==current.id||receipt.sourceJobId!==current.recoveryOf)return false;
 }
 return true;
}
// Check persisted receipts independently of the numeric limits. A custom cap
// must not force an authenticated settings query back to a shell command.
export function verifiedAssistantRecovery(store:TeamStore,team:TeamSettings,job:any){
 if(team.kind!=='assistant'||job.trigger!=='recovery'||team.roomId!==job.roomId)return false;
 const saved=store.job(job.id);
 if(saved?.trigger!=='recovery'||saved.originId!==job.originId||saved.roomId!==job.roomId||
    saved.recoveryOf!==job.recoveryOf||!store.hasAssistantMessage(team,saved.originId))return false;
 return assistantLineage(store,ancestry(store,saved),team);
}
// Derive both scopes from the persisted lineage. An automatic task can run in a
// group and a delegate can run in another room without losing the source cap.
function budgetFor(store:TeamStore,work:ReturnType<typeof ancestry>,team:TeamSettings,policy:CallBudgetPolicy){
 const {root,chain}=work;
 const delegated=chain.some(j=>j.peer||j.masterRelay||j.codexDispatch||j.trigger==='peer'||j.trigger==='assistant-relay')||team.kind==='peer';
 const assistant=team.kind==='assistant'&&assistantLineage(store,work,team)&&store.hasAssistantMessage(team,root.originId);
 const interactive=assistant&&team.maxRuns===undefined&&team.dailyCalls===undefined;
 const source=sourceScope(!!root.routine||['routine','followup','assistant-notice'].includes(root.trigger),
  team.kind==='group'||!!root.groupPlan,delegated,assistant,team.kind==='direct');
 const scopes:BudgetScope[]=source?[source]:[];
 if(delegated)scopes.push('delegation');
 // An explicitly restricted room keeps its contract when another category
 // changes. The retired factory pair has already been removed by the store.
 const legacy=team.maxRuns,configured=source?policy.limits[source].perTask:null;
 const {limit,final}=allowance(legacy,configured,root.groupPlan?.mode==='work'&&!!root.groupPlan.stages?.length);
 return {scopes,source,delegated,interactive,limit,legacy,final};
}
export function rootBudgetView(store:TeamStore,job:any){
 const work=ancestry(store,store.job(job.id)??job),{root}=work,entry=store.state<Ledger>(key(root.id));
 if(!entry)return;
 const {rootId:_,...view}=entry;
 const renewed=continuationDeadline(store,work.owner);
 const settings=store.settings(root.roomId);
 const current=settings&&budgetFor(store,work,settings,callBudgetPolicy(store));
 const limit=current?.limit,final=current?.final??0,held=Math.max(0,final-entry.inReview);
 return {...view,...(renewed?{deadline:renewed.at}:{}),held,final,metered:!!current?.interactive,limit,
  available:limit===undefined?undefined:Math.max(0,limit-entry.calls-held)};
}
// A timed-out routing request may have one discussion reply. It shares the
// original ledger, but cannot use this exception to run tools or resume work.
function timeoutReply(chain:any[],team:TeamSettings){
 const [reply,route,source]=chain;
 return chain.length===3&&team.kind==='group'&&team.mode==='auto'&&!team.quiet&&
  chain.every(row=>row.roomId===team.roomId&&row.originId===source.originId)&&
  reply.trigger==='group-response'&&reply.groupResponse?.routingTimeoutFollowup===true&&
  reply.groupResponse.mode==='discussion'&&reply.groupResponse.sourceJobId===route.id&&
  route.trigger==='group-discussion'&&route.state==='noop'&&!route.stopCause&&
  route.groupInput?.reason==='routing_timeout'&&route.groupInput.sourceJobId===source.id&&
  !source.trigger&&source.groupPlanPending&&source.state==='blocked'&&source.stopCause==='timeout'&&
  source.failure?.phase==='routing'&&source.failure.code==='execution_timeout'&&source.failure.evidence==='captured'&&
  !source.stopResultUnknown&&!source.task&&!source.harness&&!source.executionScope&&!source.toolTrace?.length;
}

// Caller holds the same immediate transaction as the durable request witness.
export function chargeWork(store:TeamStore,job:any,team:TeamSettings,kind:'call'|'tool',pending=false,policy=callBudgetPolicy(store)){
 const persisted=store.job(job.id);
 if(!persisted||persisted.roomId!==job.roomId||persisted.roomId!==team.roomId||parent(persisted)!==parent(job))
  throw new KTeamError('root_work_invalid',409);
 const work=ancestry(store,persisted),{root,owner}=work,settings=store.settings(root.roomId);
 if(!settings)throw new KTeamError('root_work_missing',409);
 const entry:Ledger=store.state<Ledger>(key(root.id))??{rootId:root.id,calls:root.calls??0,tools:0,final:0,
  inReview:0,inputTokens:0,outputTokens:0,unknown:0,pending:0,revision:0};
 const deadline=(work:any)=>Date.parse(work.task?.terms?.deadline);
 const earliest=(values:number[])=>Math.min(...values.filter(Number.isFinite));
 let limitAt=earliest([entry.deadline??Infinity,deadline(root)]);
 if(Number.isFinite(limitAt))entry.deadline=limitAt;
 const renewed=continuationDeadline(store,owner);
 if(renewed)limitAt=renewed.at;
 if(Date.now()>=earliest([limitAt,deadline(owner),deadline(persisted),deadline(job)]))throw new KTeamError('execution_deadline_expired',409);
 const replyOnly=kind==='call'&&owner===root&&timeoutReply(work.chain,settings);
 if(store.workPaused()||settings.paused||[job,persisted,...(replyOnly?[]:[owner])].some(w=>w.stopCause||['stopped','cancelled','stopping'].includes(w.state)))
  throw new KTeamError('team_paused',409);
 const budget=budgetFor(store,work,settings,policy);
 // Limits are live settings, not a low-water mark retained by an old receipt.
 entry.limit=budget.limit;
 entry.final=budget.final;
 if(budget.interactive&&(team.roomId!==settings.roomId||team.revision!==settings.revision||
    team.maxRuns!==settings.maxRuns||team.dailyCalls!==settings.dailyCalls))throw new KTeamError('work_input_target_changed',409);
 const plan=root.groupPlan;
 const reviewing=(root.id===job.id&&plan?.mode==='work'&&plan.stages?.length&&
   plan.stages.every((_:unknown,i:number)=>{
    const ref=plan.stageOperations?.[i],op=ref&&store.operation(ref);
    return op?.jobId===root.id&&op.status==='returned'&&op.results?.length>0&&op.results.every((r:any)=>r.state==='delivered');
   }))||persisted.groupResponse?.researchClosure===true;
 if(kind==='call'){
  if(full(entry.calls,entry.limit,!!reviewing,entry.final,entry.inReview)){
   if(budget.source&&policy.limits[budget.source].perTask===entry.limit&&entry.calls>=entry.limit)budgetExceeded(budget.source,'task');
   throw new KTeamError('team_budget_exhausted',409,{causeCode:'work_call_limit'});
  }
  if(budget.delegated){
   const delegated=entry.delegatedCalls??0,cap=policy.limits.delegation.perTask;
   if(cap!==null&&delegated>=cap)budgetExceeded('delegation','task');
   entry.delegatedCalls=delegated+1;
  }
  // Group work received from a direct conversation or a routine still uses the
  // group's allowance. Only charge this subset when the root did not already do so.
  if(persisted.trigger==='assistant-relay'&&budget.source!=='group'&&store.settings(persisted.roomId)?.kind==='group'){
   const reviews=entry.groupRelayCalls??0,cap=policy.limits.group.perTask;
   if(cap!==null&&reviews>=cap)budgetExceeded('group','task');
   entry.groupRelayCalls=reviews+1;
   budget.scopes.push('group');
  }
  entry.calls++;if(reviewing)entry.inReview++;if(pending)entry.pending++;
 }else{
  if(budget.legacy!==undefined&&entry.tools>=budget.legacy*8)throw new KTeamError('team_budget_exhausted',409,{causeCode:'work_tool_limit'});
  entry.tools++;
 }
 if(renewed&&renewed.at!==renewed.previous)store.setState(renewed.key,renewed.at);
 entry.revision++;store.setState(key(root.id),entry);return {rootId:root.id,interactive:budget.interactive,scopes:budget.scopes};
}
export function settleWork(store:TeamStore,id:string,prior:string,phase:string){
 const entry=store.state<Ledger>(key(id));const change=settlement(prior,phase);
 if(!entry||!change)return;
 entry.pending=Math.max(0,entry.pending-change.pending);
 entry.unknown=Math.max(0,entry.unknown+change.unknown);
 entry.revision++;store.setState(key(id),entry);
}
export function noteUsage(store:TeamStore,job:any,usage:any){
 if(!usage)return;
 store.transaction(()=>{
  const {root}=ancestry(store,job),entry=store.state<Ledger>(key(root.id));if(!entry)return;
  for(const dim of ['inputTokens','outputTokens'] as const)
   if(Number.isSafeInteger(usage[dim])&&usage[dim]>=0)entry[dim]+=usage[dim];
  entry.revision++;store.setState(key(root.id),entry);
 });
}
