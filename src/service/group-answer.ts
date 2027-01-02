import {createHash} from 'node:crypto';
import {KTeamError} from '../errors.js';
import {blockReason} from '../protocol/block-codes.js';
import type {TeamStore} from './team-store.js';
import type {readRecoveryContext} from './work-recovery.js';

const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
const normalize=(value:string)=>value.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\p{Cf}\s]/gu,'');
const answerKey=(roomId:string,originId:string)=>'group-answer:'+hash(JSON.stringify([roomId,originId]));
// References need a concrete target. A version, score or standalone number is not a source.
// Bound the path components and start only at a segment boundary, even for adversarial long lines.
const source=/https?:\/\/[^\s<>"',;，。；、！？）)\]]{1,2048}(?![^\s<>"',;，。；、！？）)\]])|(?<![\w./-])\/?(?:[\w.-]{1,128}\/){0,24}[\w.-]{1,128}\.[a-z][a-z\d]{0,11}(?::\d{1,9}(?:-\d{1,9})?|#L\d{1,9}(?:-L?\d{1,9})?)\b|(?:PR|issue|工单|任务)\s*#\s*\d{1,12}\b|\b(?=[\da-f]{7,40}\b)(?=[\da-f]*[a-f])(?=[\da-f]*\d)[\da-f]+\b/gi;
const acknowledgement=/^(?:是的|好的?|收到|明白了?|谢谢(?:大家|你)?|多谢|确认|同意|赞同|没问题|辛苦了|了解|ok(?:ay)?|thanks?|agreed|noted)+$/i;

// Compare references and explicit findings, not role labels or arbitrary changes to prose.
// Store only bounded fingerprints. The room transcript remains with the message owner.
function fingerprints(text:string){
 const evidence=new Set<string>(),findings=new Set<string>();
 const prose=text.normalize('NFKC').slice(0,64000).replace(source,raw=>{
  const ref=raw.replace(/[.,;!]+$/,'');
  if(evidence.size>=64)return ' ';
  if(/^https?:/i.test(ref)){
   // URL canonicalizes the scheme, hostname and default port, preserving path and query case.
   try{
    const url=new URL(ref);
    if(/^https?:\/\/[^/\\]/i.test(ref)&&!url.username&&!url.password&&url.hostname&&
       !url.hostname.startsWith('.')&&!url.hostname.includes('..'))evidence.add(hash(url.href));
   }catch{/* Invalid links do not count as citations. */}
  }else evidence.add(hash(ref.replace(/#L(\d+)(?:-L?(\d+))?$/i,(_,first,last)=>':'+first+(last?'-'+last:'')).replace(/\s/g,'').toLowerCase()));
  return ' ';
 });
 for(const part of prose.split(/[\n。！？!?;；,，]/)){
  if(findings.size>=32)break;
  const sentence=normalize(part).replace(/(?:谢谢(?:大家)?|多谢|辛苦了|thanks?)$/,'');
  const line=sentence.replace(/^(?:差异补充|我的|我|个人|补充|最终|本次|结论是?|判断是?|认为|确认)+/,'');
  if(!/[a-z\p{Script=Han}]/u.test(line)||acknowledgement.test(line)||
     /^(?:无异议|没意见|同上|无补充|没有补充|与(?:主答|上面|前述)(?:相同|一致)|(?:完全)?(?:同意|赞同|认同))/.test(line))continue;
  const verdict=/(?:未通过|不通过|失败|(?:不可|不能|不宜|暂不|暂缓|禁止|不建议)(?:上线|发布|合并)|驳回|rejected|failed|blocked)/.test(line)?'negative':
   /(?:通过|成功|可以发布|可发布|可以上线|建议上线|建议发布|passed|approved)/.test(line)?'positive':undefined;
  if(verdict)findings.add(hash(verdict));
  else {
   const decision=line.replace(/^(?:建议|应该|应当|需要|必须|推荐|应先|recommend|should|must)/,'');
   if(decision.length>1&&(decision!==line||/^(?:我的|最终|本次|我)?(?:结论|判断|认为|主张|观点|conclusion)/.test(sentence)||
      /^(?:不应|不建议|采用|选择|风险是|原因是|根因是)/.test(line)))findings.add(hash(decision));
  }
 }
 const body=normalize(prose).replace(/^(?:差异补充|补充说明|主答)+/,'');
 const refs=[...evidence].sort();
 return {body:hash(JSON.stringify([body,refs])),evidence:refs,findings:[...findings],empty:!refs.length&&(!body||acknowledgement.test(body))};
}

type Fingerprints=ReturnType<typeof fingerprints>;
type Claim={jobId:string;botId:string;taskRef:string;content:Fingerprints;messageId?:string;correctedMessageId?:string;continuedMessageId?:string};
type ClaimRecord={id:string;revision:number;primary?:Claim;supplement?:Claim;discussion?:Claim[]};
type Answer={role:'primary'|'supplement';primaryBotId:string;basis?:'evidence'|'conclusion'};
type Denial='not_primary_answer'|'duplicate_answer';
type Recovery=Awaited<ReturnType<typeof readRecoveryContext>>;

// A legacy owner could be silenced after a parallel discussion answered first.
// Only the exact, completed discussion claims can be set aside for a user-selected review.
export function priorDiscussion(store:TeamStore,job:any){
 if(job?.trigger==='recovery'&&job.state==='noop'&&job.reason==='duplicate_answer'&&job.delivery==='suppressed'&&!job.results?.length)
  return timeoutReplies(store,job);
 if(job?.state!=='noop'||job.reason!=='duplicate_answer'||job.delivery!=='suppressed'||job.results?.length||
    job.trigger||job.groupResponse||job.groupInput||job.groupPlan?.mode!=='work'||job.groupPlan.ownerId!==job.activeBotId)return;
 const record:ClaimRecord=store.operation(answerKey(job.roomId,job.originId));
 if(!record?.primary||record.discussion)return;
 const claims=[record.primary,...(record.supplement?[record.supplement]:[])];
 const references=[];
 for(const {jobId,botId,taskRef,messageId} of claims){
  if(!jobId||!botId||!taskRef||!messageId)return;
  const reply=store.job(jobId),response=reply?.groupResponse;
  const source=response?.sourceJobId&&store.job(response.sourceJobId);
  const result=reply?.results?.[0];
  if(reply?.state!=='delivered'||reply.trigger!=='group-response'||reply.roomId!==job.roomId||reply.originId!==job.originId||
     response?.mode!=='discussion'||response.botId!==botId||response.planningBlocked||reply.activeBotId!==botId||
     source?.trigger!=='group-discussion'||source.groupPlan?.mode!=='discussion'||source.roomId!==job.roomId||
     source.originId!==job.originId||reply.results?.length!==1||result?.botId!==botId||result.taskRef!==taskRef||
     result.messageId!==messageId)return;
  references.push({jobId,botId,taskRef,messageId});
 }
 if(!store.groupAnswerAlreadySent(job.roomId,job.originId,undefined,false,references.map(r=>r.jobId)))return references;
}

// A routing acknowledgement and an optional progress supplement belong to the
// same origin. Neither is the work owner's final delivery.
function timeoutReplies(store:TeamStore,job:any){
 if(job.trigger!=='recovery'||job.groupPlan?.mode!=='work'||job.activeBotId!==job.groupPlan.ownerId||
    job.groupResponse||job.groupInput||!job.recoveryOf)return;
 const record:ClaimRecord=store.operation(answerKey(job.roomId,job.originId));
 if(!record?.primary||record.discussion)return;
 let root=job;
 const visited=new Set<string>();
 while(root.trigger==='recovery'){
  if(!root.recoveryOf||visited.has(root.id)||store.operation('work-recovery:'+root.recoveryOf)?.jobId!==root.id)return;
  visited.add(root.id);
  root=store.job(root.recoveryOf);
  if(!root||root.roomId!==job.roomId||root.originId!==job.originId||root.state!=='blocked'||
     !['execution_timeout','model_request_timeout'].includes(root.reason)||root.failure?.phase!=='routing'||
     root.results?.length||root.task||root.stopResultUnknown)return;
 }
 if(root.trigger)return;
 const refs=[];
 for(const claim of [record.primary,...(record.supplement?[record.supplement]:[])]){
  const {jobId,botId,taskRef,messageId}=claim;
  const reply=store.job(jobId),r=reply?.groupResponse,result=reply?.results?.[0];
  if(!messageId||!taskRef||!botId||reply?.state!=='delivered'||reply.trigger!=='group-response'||
     reply.roomId!==job.roomId||reply.originId!==job.originId||reply.activeBotId!==botId||r?.botId!==botId||
     reply.results?.length!==1||result.botId!==botId||result.taskRef!==taskRef||result.messageId!==messageId)return;
  const source=store.job(r.sourceJobId);
  if(claim===record.primary){
   if(!r.routingTimeoutFollowup||r.mode!=='discussion'||source?.trigger!=='group-discussion'||
      source.roomId!==job.roomId||source.originId!==job.originId||source.groupInput?.reason!=='routing_timeout'||
      ![root.id,...visited].includes(source.groupInput.sourceJobId))return;
  }else if(r.sourceJobId!==job.id||r.mode!=='work')return;
  refs.push({jobId,botId,taskRef,messageId});
 }
 if(!store.groupAnswerAlreadySent(job.roomId,job.originId,undefined,false,refs.map(r=>r.jobId)))return refs;
}

function reserve(store:TeamStore,id:string,job:any,botId:string,text:string,closure:boolean,recovery?:Recovery){
 const content=fingerprints(text);
 return store.transaction(():{denied:Denial}|{answer:Answer;record:ClaimRecord;previous:ClaimRecord}=>{
  const current=store.job(job.id),reply=current?.groupResponse;
  const parent=reply?store.job(reply.sourceJobId):current;
  if(!parent||parent.roomId!==job.roomId||parent.originId!==job.originId||
     current.roomId!==job.roomId||current.originId!==job.originId||current.state!=='running'||
     current.activeBotId!==botId||current.task?.taskRef!==job.task?.taskRef||!current.task?.taskRef||
     (reply&&(reply.botId!==botId||(!closure&&!parent.groupPlan?.members?.includes(botId))||
      ['blocked','unknown','stopped','stopping','cancelled'].includes(parent.state))))
   throw new KTeamError('group_response_scope_changed',409);
  const record:ClaimRecord=store.operation(id)??{id,revision:0};
  if(parent.recoveryContext?.reviewDiscussion){
   const prior=parent.recoveryOf&&store.job(parent.recoveryOf);
   const refs=priorDiscussion(store,prior),verified=recovery?.completedReplies;
   if(reply||parent.trigger!=='recovery'||parent.recoveryAutomatic!==false||prior?.roomId!==job.roomId||
      prior.originId!==job.originId||prior.activeBotId!==botId||parent.groupPlan?.ownerId!==botId||
      store.operation('work-recovery:'+prior.id)?.jobId!==parent.id||!refs||!verified||refs.length!==verified.length||
      (!recovery?.memberApprovalExpired&&!recovery?.reviewTimeoutDelivery)||recovery?.limited||recovery.sourceJobId!==prior.id||content.empty||
      refs.some((ref,i)=>verified[i]?.messageId!==ref.messageId||verified[i]?.taskRef!==ref.taskRef||verified[i]?.botId!==ref.botId))
    return {denied:'duplicate_answer'};
   const discussion=[record.primary!,...(record.supplement?[record.supplement]:[])];
   if(discussion.some(claim=>claim.content.body===content.body))return {denied:'duplicate_answer'};
   const primary={jobId:job.id,botId,taskRef:job.task.taskRef,content};
   return {answer:{role:'primary',primaryBotId:botId},previous:record,
    record:store.saveOperation({id,discussion,primary},record.revision)};
  }
  if(!reply&&record.primary&&!content.empty&&timeoutReplies(store,parent)){
   const discussion=[record.primary,...(record.supplement?[record.supplement]:[])];
   if(discussion.some(claim=>claim.content.body===content.body))return {denied:'duplicate_answer'};
   const primary={jobId:job.id,botId,taskRef:job.task.taskRef,content};
   return {answer:{role:'primary',primaryBotId:botId},previous:record,
    record:store.saveOperation({id,discussion,primary},record.revision)};
  }
  // Only the verified artifact from an explicitly requested repair can be superseded.
  // Matching text or a model's own assertion does not grant a new publication.
  const marker=recovery?.unexecutedReply;
  const repair=marker&&!recovery?.limited&&recovery?.completedReplies?.length===0&&
   parent.trigger==='recovery'&&parent.recoveryOf===recovery.sourceJobId&&marker.botId===botId&&
   !record.supplement&&(!record.primary||(record.primary.messageId===marker.messageId&&
    record.primary.botId===botId&&record.primary.taskRef===marker.taskRef&&record.primary.jobId===parent.recoveryOf));
  // An explicit continuation can replace a blocked summary once. The owner,
  // original delivery and recovery link must agree; a duplicate is still denied.
  const previous=recovery?.completedReplies?.[0];
  const continuation=previous&&recovery?.memberApprovalExpired&&!recovery.limited&&recovery.completedReplies?.length===1&&
   !reply&&parent.recoveryContext?.memberApprovalExpired===true&&!parent.recoveryAutomatic&&
   parent.trigger==='recovery'&&parent.recoveryOf===recovery.sourceJobId&&
   store.operation('work-recovery:'+parent.recoveryOf)?.jobId===parent.id&&previous.botId===botId&&
   !content.empty&&!record.supplement&&(!record.primary||(record.primary.jobId===parent.recoveryOf&&
    record.primary.messageId===previous.messageId&&record.primary.botId===botId&&
    record.primary.taskRef===previous.taskRef&&record.primary.content.body!==content.body));
  const primary=repair||continuation?undefined:record.primary;
  let answer:Answer={role:'primary',primaryBotId:botId};
  if(!primary){
   // The actual work owner must close the turn with the execution receipts.
   if(parent.groupPlan?.mode==='work'&&(reply||parent.groupPlan.ownerId!==botId))return {denied:'not_primary_answer'};
   if(store.groupAnswerAlreadySent(job.roomId,job.originId,repair||continuation?parent.recoveryOf:undefined,
      !!continuation,continuation?record.discussion?.map(claim=>claim.jobId):undefined))return {denied:'duplicate_answer'};
   if(reply&&content.empty)return {denied:'not_primary_answer'};
  }else{
   if(!primary.messageId||primary.botId===botId||record.supplement||content.body===primary.content.body)
    return {denied:'duplicate_answer'};
   const evidence=content.evidence.some(ref=>!primary.content.evidence.includes(ref));
   // Coordinator closure still needs a new citation or a different finding.
   const conclusion=content.findings.some(finding=>!primary.content.findings.includes(finding));
   if(content.empty||(!evidence&&!conclusion))return {denied:'not_primary_answer'};
   answer={role:'supplement',primaryBotId:primary.botId,basis:evidence?'evidence':'conclusion'};
  }
  const claim:Claim={jobId:job.id,botId,taskRef:job.task.taskRef,content,...(repair?{correctedMessageId:marker.messageId}:{}),
    ...(continuation?{continuedMessageId:previous.messageId}:{})};
  return {answer,previous:record,record:store.saveOperation({...record,[answer.role]:claim},record.revision)};
 });
}

// Serialize publication only. Peers still plan, read and prepare independent responses in parallel.
// The durable claim precedes chat. An unknown result cannot automatically become a second send.
const pending=new WeakMap<TeamStore,Map<string,Promise<void>>>();
export async function publishGroupAnswer<T extends Record<string,unknown>>(
 store:TeamStore,job:any,botId:string,text:string,closure:boolean,
 recheck:()=>Promise<void>,publish:(body:string)=>Promise<T>,recovery?:Recovery,
):Promise<{denied:Denial}|{sent:T;answer:Answer}>{
 const id=answerKey(job.roomId,job.originId);
 const queue=pending.get(store)??new Map<string,Promise<void>>();pending.set(store,queue);
 const prior=queue.get(id);
 let done!:()=>void;
 const turn=new Promise<void>(resolve=>{done=resolve;});queue.set(id,turn);
 try{
  if(prior){await prior;await recheck();}
  const claim=reserve(store,id,job,botId,text,closure,recovery);
  if('denied' in claim)return {denied:blockReason(claim.denied).code};
  const {answer,record}=claim;
  let sent:T;
  try{sent=await publish(answer.role==='supplement'?'【差异补充】'+text:text);}
  catch(error){
   if(error instanceof KTeamError&&error.status>=400&&error.status<500&&error.code!=='upstream_operation_unknown')
    store.saveOperation(claim.previous,record.revision);
   throw error;
  }
  const message=sent.message as any;
  if(!message?.messageId||message.roomId!==job.roomId||message.sender?.logicalAgentId!==botId||
     message.sourceRef?.kind!=='aimp_reply'||message.sourceRef.taskRef!==job.task.taskRef)
   throw new KTeamError('upstream_operation_unknown',502);
  store.saveOperation({...record,[answer.role]:{...record[answer.role],messageId:message.messageId}},record.revision);
  return {sent,answer};
 }finally{done();if(queue.get(id)===turn)queue.delete(id);}
}
