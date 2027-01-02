import {createHash,randomUUID} from 'node:crypto';
import {KTeamError,record,fields,text} from '../errors.js';
import type {Upstreams} from '../adapters/upstream.js';
import type {TeamStore} from './team-store.js';
import type {TeamCoordinator} from './coordination.js';
import {defaultNotificationPreferences,notificationQuiet,type NotificationPreferences,type NotificationNavigation} from '../protocol/notification-preferences.js';
import {approvalNotificationPreview,type ApprovalPreview} from '../protocol/tool-approval-summary.js';
import {executionFailure} from '../protocol/execution-failure.js';
import {routingAcknowledgementDelivered} from './group-conversation.js';
import {attentionLevel,type AttentionFact} from './attention-level.js';
import {admitAttention,TYPING_HOLD_MS} from './attention-gate.js';
import {listAttentionInbox} from './attention-inbox.js';
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const booleans=['enabled','completed','blocked','input','sound','showPreview','quiet'] as const;
function validate(value:any){
 if(booleans.some(key=>typeof value[key]!=='boolean')||!value.quietHours||typeof value.quietHours.enabled!=='boolean'||![value.quietHours.start,value.quietHours.end].every(time=>typeof time==='string'&&/^([01]\d|2[0-3]):[0-5]\d$/.test(time))||value.quietHours.start===value.quietHours.end||typeof value.quietHours.timeZone!=='string'||value.quietHours.timeZone.length>128)throw new KTeamError('notification_settings_invalid');
 try{new Intl.DateTimeFormat('en',{timeZone:value.quietHours.timeZone}).format();}catch{throw new KTeamError('notification_settings_invalid');}return value as NotificationPreferences;
}
export function notificationPreferences(store:TeamStore){return validate(store.state('desktop-notification-preferences')??defaultNotificationPreferences());}
export function saveNotificationPreferences(store:TeamStore,value:unknown){const input=record(value);fields(input,['expectedRevision',...booleans,'quietHours']);const current=notificationPreferences(store);if(input.expectedRevision!==current.revision)throw new KTeamError('notification_settings_changed',409);if(input.quietHours!==undefined)fields(record(input.quietHours),['enabled','start','end','timeZone']);const {expectedRevision,...patch}=input,next=validate({...current,...patch,quietHours:{...current.quietHours,...(input.quietHours as any??{})},revision:current.revision+1});store.setState('desktop-notification-preferences',next);return {ok:true,preferences:next};}
interface StoppedApproval {id:string;sourceRoomId:string;botId:string;jobId:string;reason?:string;status:string;cancelledAt?:number}
interface Fact {key:string;kind:'question'|'approval'|'completed'|'blocked'|'activity'|'assistant'|'batch';roomId:string;sourceRoomId:string;botId:string;jobId:string;messageId?:string;taskRef?:string;referenceId?:string;version:string;at:number;expiresAt:number;summary?:string;routingTimeout?:boolean;terminalApproval?:boolean;approval?:ApprovalPreview;attention?:AttentionFact;inboxTitle?:string;inboxBody?:string;accepted?:boolean;peer?:boolean;routine?:boolean;unchanged?:boolean;members?:Fact[]}
/** Delivery metadata over original jobs/questions/messages. No task owner, model, or timer. */
export class WorkNotifications {
 constructor(private upstream:Upstreams,private store:TeamStore,private coordinator:TeamCoordinator,private questions:()=>any[],private approvals:()=>any[],private guardJob:(job:any)=>Promise<void>,private now=Date.now,private stoppedApprovals:()=>StoppedApproval[]=()=>[]){}
 private ledgerId(key:string){return 'desktop-notification:'+hash(key);}
 private facts():Fact[]{
  const facts:Fact[]=[];
  for(const question of this.questions()){const operation=this.store.operation(question.id);if(question.expiresAt<=this.now()||!operation||operation.status!=='pending')continue;facts.push({key:'question:'+question.id,kind:'question',roomId:question.roomId,sourceRoomId:question.sourceRoomId,botId:question.botId,jobId:question.jobId,messageId:question.messageId,referenceId:question.id,version:String(operation.revision),at:operation.createdAt??question.expiresAt-600000,expiresAt:question.expiresAt,summary:question.question});}
  for(const approval of this.approvals()){if(approval.expiresAt<=this.now())continue;facts.push({key:'approval:'+approval.id,kind:'approval',roomId:approval.roomId,sourceRoomId:approval.sourceRoomId,botId:approval.botId,jobId:approval.jobId,referenceId:approval.id,version:approval.hash,at:approval.expiresAt-120000,expiresAt:approval.expiresAt,approval});}
  const stoppedJobs=new Set<string>();
  for(const approval of this.stoppedApprovals()){
   const at=approval.cancelledAt;
   if(at===undefined||!Number.isFinite(at)||at>this.now()+60000||at+86400000<=this.now())continue;
   const job=this.store.job(approval.jobId);
   if(job?.roomId!==approval.sourceRoomId)continue;
   const expired=approval.status==='expired'||approval.reason==='expired';
   const reason=expired?'审批已过期':approval.reason==='runtime_changed_before_execution'?'运行环境已更新，原审批已作废':'原审批已作废';
   const summary=reason+'，该操作未凭这条审批执行。仍需继续时，请回到原会话核对并重新发起。';
   const rootId=job.peer?.rootJobId??job.masterRelay?.rootJobId;
   const work=rootId?this.store.job(rootId):job;
   if(!work||this.store.settings(work.roomId)?.kind==='peer')continue;
   facts.push({key:'stopped-approval:'+approval.id,kind:'blocked',roomId:work.roomId,sourceRoomId:job.roomId,
    botId:approval.botId,jobId:work.id,version:hash([at,approval.status,approval.reason,job.id,work.id]),
    at,expiresAt:at+86400000,summary,terminalApproval:true});
   stoppedJobs.add(work.id);
  }
  for(const job of this.store.jobs()){if(job.trigger==='peer'||job.groupResponse?.researchAgreement||this.store.settings(job.roomId)?.kind==='peer')continue;const at=Date.parse(job.finishedAt??job.failure?.at??job.recoveredAt??'');if(!Number.isFinite(at)||this.now()-at>86400000||at>this.now()+60000)continue;
   const last=job.results?.at(-1);if(job.state==='delivered'&&!job.needsReview&&last)facts.push({key:'completed:'+job.id+':'+last.messageId,kind:'completed',roomId:job.roomId,sourceRoomId:job.roomId,botId:last.botId,jobId:job.id,messageId:last.messageId,taskRef:last.taskRef,version:last.messageId,at,expiresAt:at+86400000,routine:job.trigger==='routine',unchanged:job.routine?.unchanged===true,accepted:job.accepted===true});
   else if(!stoppedJobs.has(job.id)&&(['blocked','unknown'].includes(job.state)||job.needsReview)){const failure=executionFailure(job);
    // A recovery has its own progress and failure notices. Do not prompt again for the old attempt.
    if(failure?.phase==='routing'&&job.reason==='execution_timeout'&&this.store.operation('work-recovery:'+job.id)?.jobId)continue;
    facts.push({key:'blocked:'+job.id,kind:'blocked',roomId:job.roomId,sourceRoomId:job.roomId,botId:job.activeBotId??job.members?.[0]??'',jobId:job.id,version:hash([job.state,job.reason,job.failure?.at]),routingTimeout:failure?.phase==='routing'&&['execution_timeout','model_request_timeout'].includes(failure.code),at,expiresAt:at+86400000,routine:job.trigger==='routine',unchanged:job.routine?.unchanged===true});}
  }
  for(const item of listAttentionInbox(this.now(),this.store.root)){
   facts.push({key:item.key,kind:item.fact.kind==='assistant'?'assistant':'activity',roomId:'',sourceRoomId:'',botId:'',jobId:'',version:item.version,at:item.at,expiresAt:item.expiresAt,summary:item.body,attention:item.fact,inboxTitle:item.title,inboxBody:item.body,accepted:item.fact.accepted,peer:item.fact.peer,routine:item.fact.routine,unchanged:item.fact.unchanged});
  }
  return facts.sort((a,b)=>Number(b.kind==='question'||b.kind==='approval')-Number(a.kind==='question'||a.kind==='approval')||a.at-b.at).slice(0,200);
 }
 private async hydrateFacts(){
  const facts=this.facts(),tasksByRoom=new Map<string,any[]>();
  for(const fact of facts){
   if(fact.kind!=='completed'||!fact.taskRef||fact.accepted)continue;
   try{
    let tasks=tasksByRoom.get(fact.roomId);
    if(!tasks){tasks=((await this.upstream.aimp(fact.roomId,'tasks')).tasks as any[]);tasksByRoom.set(fact.roomId,tasks);}
    const task=tasks.find(item=>item.taskRef===fact.taskRef);
    if(task?.state==='accepted'){
     fact.accepted=true;
     const job=this.store.job(fact.jobId);
     if(job&&job.accepted!==true){job.accepted=true;this.store.save(job);}
    }
   }catch{/* Keep the delivered fact; acceptance is re-read on the next pending/claim. */}
  }
  return facts;
 }
 private batchFact(members:Fact[]):Fact{
  const keys=members.map(item=>item.key+':'+item.version).sort();
  const version=hash(keys);
  return {key:'l2-batch:'+version,kind:'batch',roomId:members[0]?.roomId??'',sourceRoomId:members[0]?.sourceRoomId??'',botId:'',jobId:members[0]?.jobId??'',version,at:Math.min(...members.map(item=>item.at)),expiresAt:Math.min(...members.map(item=>item.expiresAt)),summary:'有 '+members.length+' 项需要你处理',attention:{kind:'blocked',blocked:true},members};
 }
 private attentionOf(fact:Fact):AttentionFact {
  if(fact.attention)return {...fact.attention,accepted:fact.accepted===true||fact.attention.accepted===true,routine:fact.routine===true||fact.attention.routine===true,unchanged:fact.unchanged===true||fact.attention.unchanged===true};
  return {kind:fact.kind==='batch'?'blocked':fact.kind,question:fact.kind==='question',approval:fact.kind==='approval',blocked:fact.kind==='blocked'||fact.kind==='batch',completed:fact.kind==='completed',accepted:fact.accepted===true,peer:fact.peer===true,routine:fact.routine===true,unchanged:fact.unchanged===true};
 }
 private presence(){
  const stored=this.store.state<{typing?:boolean;typingAt?:number;foreground?:boolean;foregroundAt?:number}>('attention-presence')??{};
  const now=this.now();
  return {typing:stored.typing===true&&typeof stored.typingAt==='number'&&now-stored.typingAt<=TYPING_HOLD_MS,foreground:stored.foreground===true&&typeof stored.foregroundAt==='number'&&now-stored.foregroundAt<=TYPING_HOLD_MS};
 }
 private l2WindowStartedAt(facts:Fact[]){
  const pending=facts.filter(fact=>attentionLevel(this.attentionOf(fact))==='L2'&&!this.store.operation(this.ledgerId(fact.key)));
  const current=this.store.state<{startedAt?:number}>('attention-l2-window');
  if(!pending.length){if(current)this.store.setState('attention-l2-window',null);return undefined;}
  if(typeof current?.startedAt==='number')return current.startedAt;
  const startedAt=this.now();this.store.setState('attention-l2-window',{startedAt});return startedAt;
 }
 setPresence(value:unknown){
  const input=record(value);fields(input,['typing','foreground']);
  if(input.typing!==undefined&&typeof input.typing!=='boolean')throw new KTeamError('notification_presence_invalid');
  if(input.foreground!==undefined&&typeof input.foreground!=='boolean')throw new KTeamError('notification_presence_invalid');
  const current=this.store.state<Record<string,unknown>>('attention-presence')??{};
  const next={...current,...(input.typing!==undefined?{typing:input.typing,typingAt:this.now()}:{}),...(input.foreground!==undefined?{foreground:input.foreground,foregroundAt:this.now()}:{})};
  this.store.setState('attention-presence',next);return {ok:true,presence:this.presence()};
 }
 private eligible(fact:Fact,preferences:NotificationPreferences){
  const level=attentionLevel(this.attentionOf(fact));
  if(level==='L0')return false;
  const channel=fact.kind==='completed'||fact.kind==='activity'&&level==='L1'||fact.kind==='assistant'?preferences.completed:fact.kind==='blocked'||fact.kind==='batch'||fact.kind==='activity'&&level==='L2'?preferences.blocked:preferences.input;
  return preferences.enabled&&!notificationQuiet(preferences,this.now())&&(fact.kind==='batch'||channel)&&fact.expiresAt>this.now()&&(!fact.sourceRoomId||!this.store.settings(fact.sourceRoomId)?.quiet)&&(!fact.roomId||!this.store.settings(fact.roomId)?.quiet);
 }
 private inputIsCurrent(fact:Fact,job:any){
  if(job.state==='running'||job.state==='routing')return true;
  if(job.state!=='waiting'||!job.currentHandoffId||!fact.referenceId)return false;
  const handoff=this.store.operation(job.currentHandoffId),input=this.store.operation(fact.referenceId);
  const linkedId=fact.kind==='approval'?handoff?.approvalId:handoff?.questionId;
  return handoff?.jobId===job.id&&handoff.roomId===fact.sourceRoomId&&
   ['parking','parked'].includes(handoff.status)&&linkedId===fact.referenceId&&
   input?.durable===true&&input.status==='pending'&&
   (fact.kind!=='approval'||input.handoffId===handoff.id);
 }
 private async assertFact(fact:Fact,forDelivery=true){
  if(fact.kind==='batch'){
   if(!fact.members?.length)throw new KTeamError('notification_source_changed',409);
   for(const member of fact.members)await this.assertFact(member,forDelivery);
   return {title:'KTeam',message:{text:fact.summary}};
  }
  if(fact.kind==='activity'||fact.kind==='assistant'){
   const current=listAttentionInbox(this.now(),this.store.root).find(item=>item.key===fact.key);
   if(!current||current.version!==fact.version)throw new KTeamError('notification_source_changed',409);
   return {title:fact.inboxTitle??'KTeam',message:{text:fact.inboxBody??fact.summary}};
  }
  const job=this.store.job(fact.jobId),input=fact.kind==='question'||fact.kind==='approval';
  if(!job||input&&!this.inputIsCurrent(fact,job)||
     (forDelivery&&fact.routingTimeout&&routingAcknowledgementDelivered(job,this.store.jobs(fact.roomId))))
   throw new KTeamError('notification_source_changed',409);
  if(!fact.terminalApproval){
   await this.guardJob(job);
   if(fact.sourceRoomId!==fact.roomId)await this.coordinator.guardConversation(fact.sourceRoomId);
  }
  await this.coordinator.guardConversation(fact.roomId);
  const scope=await this.upstream.membership(fact.roomId);
  const source=fact.terminalApproval&&fact.sourceRoomId!==fact.roomId?await this.upstream.membership(fact.sourceRoomId):scope;
  for(const context of [scope,source]){
   if((context.room as any).status!=='active'||!(context.members as any[]).some(member=>member.status==='active'&&member.subject?.kind==='user'&&member.subject.userId==='user.local'))throw new KTeamError('notification_source_changed',409);
  }
  let message:any;if(fact.messageId){message=(await this.upstream.conversationMessage(fact.roomId,fact.messageId)).message;if(message.sender?.logicalAgentId!==fact.botId)throw new KTeamError('notification_source_changed',409);}
  if(fact.taskRef){const task=((await this.upstream.aimp(fact.roomId,'tasks')).tasks as any[]).find(task=>task.taskRef===fact.taskRef);if(!task?.artifactVerification?.verified||!['delivered','accepted'].includes(task.state)||message.sourceRef?.taskRef!==fact.taskRef)throw new KTeamError('notification_source_changed',409);if(task.state==='accepted'){fact.accepted=true;const job=this.store.job(fact.jobId);if(job&&job.accepted!==true){job.accepted=true;this.store.save(job);}}if(forDelivery&&Number.isSafeInteger(message.roomSequence)){
   const readThrough=this.store.state<{readThrough?:number}>('sidebar:'+fact.roomId)?.readThrough??0;
   if(message.roomSequence<=readThrough||this.store.seenWithin(fact.roomId,[message.roomSequence]).length)
    throw new KTeamError('notification_already_read',409);
  }}
  const latest=this.store.job(fact.jobId);
  if(!latest||(input&&!this.inputIsCurrent(fact,latest))||this.facts().find(item=>item.key===fact.key)?.version!==fact.version)
   throw new KTeamError('notification_source_changed',409);
  return {title:String((scope.room as any).title).slice(0,120),message};
 }
 settings(){const receipts=this.store.notificationAttempts().map(row=>({id:row.id,status:row.status==='claimed'&&row.claimedAt+30000<this.now()?'unknown':row.status,recordedStatus:row.status,kind:row.kind,at:row.issuedAt??row.claimedAt}));return {ok:true,preferences:notificationPreferences(this.store),receipts};}
 private async currentFacts(){
  const preferences=notificationPreferences(this.store),facts=await this.hydrateFacts();
  let unavailable=0;
  for(const fact of facts){if(!this.eligible(fact,preferences)||this.store.operation(this.ledgerId(fact.key)))continue;try{await this.assertFact(fact);}catch(error){if(error instanceof KTeamError&&error.code==='notification_already_read'){fact.expiresAt=0;continue;}if(!(error instanceof KTeamError)||![403,404,409].includes(error.status))unavailable++;fact.expiresAt=0;}}
  return {preferences,facts,unavailable};
 }
 async pending(){
  const preferences=notificationPreferences(this.store);if(!preferences.enabled||notificationQuiet(preferences,this.now()))return {ok:true,preferences,items:[],deferred:true};const items:any[]=[];
  const current=await this.currentFacts(),facts=current.facts,unavailable=current.unavailable,presence=this.presence();
  const l2WindowStartedAt=this.l2WindowStartedAt(facts);
  const admitted:Fact[]=[];
  for(const fact of facts){if(!this.eligible(fact,preferences)||this.store.operation(this.ledgerId(fact.key)))continue;const gate=admitAttention(this.attentionOf(fact),{now:this.now(),enabled:preferences.enabled,quiet:notificationQuiet(preferences,this.now()),foreground:presence.foreground,typing:presence.typing,l2WindowStartedAt});if(gate.decision!=='admit')continue;admitted.push(fact);}
  const l2=admitted.filter(fact=>attentionLevel(this.attentionOf(fact))==='L2'),rest=admitted.filter(fact=>attentionLevel(this.attentionOf(fact))!=='L2');
  const visible=l2.length>=2?[this.batchFact(l2),...rest]:admitted;
  for(const fact of visible){if(items.length>=20)break;if(fact.kind==='batch'&&this.store.operation(this.ledgerId(fact.key)))continue;items.push({key:fact.key,version:fact.version,settingsRevision:preferences.revision});}
  return {ok:true,preferences,items,unavailable,deferred:items.length===0&&facts.some(fact=>this.eligible(fact,preferences)&&!this.store.operation(this.ledgerId(fact.key)))};
 }
 async claim(value:unknown){
  const input=record(value);fields(input,['key','version','settingsRevision']);const key=text(input.key,'notification_key',512),id=this.ledgerId(key);if(this.store.operation(id))return {ok:true,claimed:false};
  const preferences=notificationPreferences(this.store);
  const facts=key.startsWith('l2-batch:')?(await this.currentFacts()).facts:await this.hydrateFacts();
  const pendingL2=facts.filter(fact=>this.eligible(fact,preferences)&&!this.store.operation(this.ledgerId(fact.key))&&attentionLevel(this.attentionOf(fact))==='L2');
  const fact=key.startsWith('l2-batch:')?(pendingL2.length>=2?this.batchFact(pendingL2):undefined):facts.find(fact=>fact.key===key);
  if(!fact||fact.version!==input.version||preferences.revision!==input.settingsRevision||!this.eligible(fact,preferences))throw new KTeamError('notification_source_changed',409);
  const scope=await this.assertFact(fact),presence=this.presence(),gate=admitAttention(this.attentionOf(fact),{now:this.now(),enabled:preferences.enabled,quiet:notificationQuiet(preferences,this.now()),foreground:presence.foreground,typing:presence.typing,l2WindowStartedAt:this.l2WindowStartedAt(facts)});
  if(gate.decision!=='admit')throw new KTeamError(gate.reason==='rate_limited'?'notification_rate_limited':'notification_source_changed',gate.reason==='rate_limited'?429:409);
  const token=randomUUID();let claimed=false;this.store.transaction(()=>{if(notificationPreferences(this.store).revision!==preferences.revision)throw new KTeamError('notification_source_changed',409);if(this.store.operation(id))return;if(this.store.notificationAttemptCount(this.now()-60000)>=3)throw new KTeamError('notification_rate_limited',429);this.store.saveOperation({id,key,kind:fact.kind,status:'claimed',token,version:fact.version,claimedAt:this.now(),members:fact.members?.map(item=>item.key)},0);for(const member of fact.members??[]){const memberId=this.ledgerId(member.key);if(!this.store.operation(memberId))this.store.saveOperation({id:memberId,key:member.key,kind:member.kind,status:'claimed',token,version:member.version,claimedAt:this.now(),batchId:id},0);}claimed=true;});if(!claimed)return {ok:true,claimed:false};
  const job=this.store.job(fact.jobId);
  const reviewReady=fact.kind==='completed'&&job?.trigger==='routine'&&
   this.store.learningRecords(fact.botId,fact.roomId).some(item=>item.jobId===job.id&&item.status==='proposed');
  const generic={question:'有一条问题需要你回复',approval:'有一项工具操作需要你批准',completed:fact.accepted?'交付已通过验收':'成员已提交答复，等待你核对',blocked:fact.key.startsWith('stopped-approval:')?'操作审批已失效，请回到原会话核对。':fact.routingTimeout?'成员分派超时，消息已送达，暂未派发执行':'工作有未完成或结果待核对的事项',activity:fact.inboxBody??'会话中有新的工作进展，请打开原会话查看。',assistant:fact.inboxBody??'请打开KTeam查看新的助理建议。',batch:this.batchSummary(fact)};
  const preview=preferences.showPreview
   ? (fact.approval?approvalNotificationPreview(fact.approval):fact.summary??scope.message?.text)
   : undefined;
  return {ok:true,claimed:true,id,token,title:scope.title,body:(fact.kind==='batch'?generic.batch:reviewReady?(preview?'有新技能候选待审阅。'+preview:'例行复盘已交付，有新技能候选待审阅'):preview??generic[fact.kind]).slice(0,180),silent:!preferences.sound};
 }
 test(){const preferences=notificationPreferences(this.store);if(!preferences.enabled||notificationQuiet(preferences,this.now()))throw new KTeamError('notification_quiet',409);if(this.store.notificationAttemptCount(this.now()-60000,'test')>0)throw new KTeamError('notification_rate_limited',429);const key='test:'+randomUUID(),id=this.ledgerId(key),token=randomUUID();this.store.saveOperation({id,key,kind:'test',status:'claimed',token,version:'test',claimedAt:this.now()},0);return {ok:true,claimed:true,id,token,title:'KTeam 通知测试',body:'这是一条测试通知，不涉及工作、批准或消息已读。',silent:!preferences.sound};}
 acknowledge(value:unknown){const input=record(value);fields(input,['id','token','status']);const id=text(input.id,'notification_id'),row=this.store.operation(id);if(!row||!id.startsWith('desktop-notification:')||row.token!==input.token||!['issued','failed','unknown','skipped'].includes(String(input.status)))throw new KTeamError('notification_receipt_changed',409);if(row.status===input.status||input.status==='unknown'&&['issued','failed','skipped'].includes(row.status))return {ok:true,reused:true};this.store.saveOperation({...row,status:input.status,...(input.status==='issued'?{issuedAt:this.now()}:{})},row.revision);return {ok:true};}
 private batchSummary(fact:Fact){
  const labels=(fact.members??[]).map(item=>item.kind==='question'||item.attention?.question?'问题':item.kind==='approval'?'审批':item.accepted?'验收交付':item.kind==='completed'?'完成':'待处理');
  return ('有 '+(fact.members?.length??0)+' 项需要你处理：'+[...new Set(labels)].join('、')).slice(0,180);
 }
 async locate(value:unknown):Promise<{ok:true;navigation:NotificationNavigation}>{const input=record(value);fields(input,['id']);const row=this.store.operation(text(input.id,'notification_id'));if(!row||!row.id.startsWith('desktop-notification:'))throw new KTeamError('notification_source_changed',409);if(row.kind==='test'&&row.claimedAt+86400000>this.now())return {ok:true,navigation:{settings:'notifications'}};if(row.kind==='batch'){const facts=await this.hydrateFacts();const members=(row.members as string[]|undefined)?.map(key=>facts.find(fact=>fact.key===key)).filter(Boolean) as Fact[]|undefined;const first=members?.[0];if(!first)return {ok:true,navigation:{settings:'notifications'}};await this.assertFact(first,false);if(first.kind==='activity'||first.kind==='assistant')return {ok:true,navigation:{settings:'notifications'}};return {ok:true,navigation:{roomId:first.roomId,messageId:first.messageId,jobId:first.jobId,...(first.kind==='question'?{questionId:first.referenceId}:first.kind==='approval'?{approvalId:first.referenceId}:{})}};}const fact=(await this.hydrateFacts()).find(fact=>fact.key===row.key);if(!fact||fact.version!==row.version)throw new KTeamError('notification_source_changed',409);await this.assertFact(fact,false);if(fact.kind==='activity'||fact.kind==='assistant')return {ok:true,navigation:{settings:'notifications'}};return {ok:true,navigation:{roomId:fact.roomId,messageId:fact.messageId,jobId:fact.jobId,...(fact.kind==='question'?{questionId:fact.referenceId}:fact.kind==='approval'?{approvalId:fact.referenceId}:{})}};}
}
