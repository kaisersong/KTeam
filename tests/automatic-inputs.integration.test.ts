import {ComposerAttachments} from '../src/service/composer-attachments.js';import {ConversationService} from '../src/service/conversation.js';
import {attachmentMessageView} from '../src/protocol/message-attachments.js';
import {randomUUID} from 'node:crypto';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {saveCallBudgets} from '../src/service/call-budgets.js';
import {unlimitedCallBudgets} from '../src/protocol/call-budgets.js';
import {calendarWindow} from '../src/runtime/calendar.js';
import {chargeWork,rootBudgetView,verifiedAssistantRecovery} from '../src/service/root-budget.js';
import {WorkRecovery} from '../src/service/work-recovery.js';
import {test} from 'node:test';import assert from 'node:assert/strict';
import {realUpstreams} from './helpers/real-upstreams.js';import {TeamStore} from '../src/service/team-store.js';import {TeamCoordinator} from '../src/service/coordination.js';import {WorkInputs} from '../src/service/work-inputs.js';import {AutomaticInputs,type InputDecision} from '../src/service/automatic-inputs.js';import {CollaborationService,LOCAL_HUMAN} from '../src/service/collaboration.js';import {intentHash} from '../src/protocol/aimp.js';import {KTeamError} from '../src/errors.js';
const gate=()=>{let resolve!:()=>void;return {promise:new Promise<void>(r=>resolve=r),resolve:()=>resolve()};};
async function fixture(decide:InputDecision){const f=await realUpstreams(),store=new TeamStore(f.root),coordinator=new TeamCoordinator(f.upstream,store,1,{catalog:async()=>({defaultModelId:'fixture'}),identity:async()=>({model:'fixture',fingerprint:'fixture'})}),a=await coordinator.bootstrap({requestSource:'user'}),b=await coordinator.createMember({name:'隔离另一成员',modelId:'fixture',requestId:'other'},{requestSource:'user'}),inputs=new WorkInputs(f.upstream,store,coordinator),automatic=new AutomaticInputs(f.upstream,store,coordinator,inputs,decide),collaboration=new CollaborationService(f.upstream);
 const send=async(letter:string,text:string,roomId=a.roomId)=>{const envelope={aimp:'1.0',id:'msg_'+letter.repeat(32),room_id:roomId,thread_id:'thread-'+roomId,from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:text};const result=await collaboration.send(envelope,e=>store.prepareSubmission(e.id,roomId,intentHash(e),e));return {id:envelope.id,messageId:String(result.messageId),roomId};};
 const original=await send('1','整理这份合成销售表。');store.completeSubmission(original.id,original.messageId);const job=store.claim();job.state='running';job.activeBotId=a.botId;store.save(job);const context=inputs.context(job,a.botId,new AbortController().signal,()=>coordinator.guardConversation(a.roomId).then(()=>{}));await context.ready();
 return {...f,store,coordinator,inputs,automatic,a,b,job,context,send,async close(){await automatic.close();store.close();await f.close();}};
}
const formerWorkCap=128,formerDayCap=1000;
function exhaustedAutomaticCalls(store:TeamStore,db:DatabaseSync){
 const limits=unlimitedCallBudgets();
 for(const scope of ['background','delegation'] as const){
  limits[scope].daily=formerDayCap;
  const key=calendarWindow().today+'/budget:'+scope;
  db.prepare('INSERT INTO team_call_budgets VALUES(?,?)').run(key,formerDayCap);
 }
 saveCallBudgets(store,{expectedRevision:0,limits});
}
test('a foreground assistant request and its verified continuations meter past both defaults without draining other work',async()=>{
 const f=await fixture(async()=>null),{store,job}=f,team=store.settings(job.roomId)!;
 const db=new DatabaseSync(join(f.root,'team-extensions.sqlite'));
 try{
  exhaustedAutomaticCalls(store,db);
  const day=calendarWindow().today,background=day+':'+job.roomId,interactive=day+'/assistant:'+job.roomId;
  const count=(key:string)=>db.prepare('SELECT calls FROM team_call_budgets WHERE day=?').get(key)?.calls;
  db.prepare('INSERT INTO team_call_budgets VALUES(?,?)').run(background,formerDayCap);
  db.prepare('INSERT INTO team_call_budgets VALUES(?,?)').run(interactive,formerDayCap);
  const recover=(prior:any,automatic:boolean)=>{
   const id='job-recovery-'+randomUUID();
   store.saveOperation({id:'work-recovery:'+prior.id,sourceJobId:prior.id,jobId:id,status:'queued'},0);
   store.enqueueFollowup({id,roomId:job.roomId,originId:job.originId,trigger:'recovery',recoveryOf:prior.id,
    recoveryAutomatic:automatic,recoveryContext:{sourceJobId:prior.id}});
   return store.job(id);
  };
  for(let i=0;i<17;i++)store.reserveCall(job,team);
  const first=recover(job,true);
  for(let i=0;i<111;i++)store.reserveCall(first,team);
  const next=recover(first,false);
  assert.equal(verifiedAssistantRecovery(store,team,first),true);
  assert.equal(verifiedAssistantRecovery(store,team,next),true);
  assert.equal(verifiedAssistantRecovery(store,team,{...next,originId:'unverified'}),false);
  const w={phase:'reserved',version:1,attemptId:randomUUID(),logicalCallId:randomUUID(),adapter:'test',kind:'chat'};
  for(let i=0;i<3;i++)store.reserveCall(next,team,true,w);
  assert.equal(next.calls,1);
  assert.equal(rootBudgetView(store,job)?.pending,1);
  store.observeRequest(next,{...w,phase:'responded',status:200});
  assert.throws(()=>store.reserveCall(first,team,true,w),/request_witness_changed/);
  for(let i=0;i<formerWorkCap;i++)store.reserveCall(next,team);
  const ledger=store.state<any>('root-work-budget:'+job.id);
  store.setState('root-work-budget:'+job.id,{...ledger,tools:formerWorkCap*8});
  store.transaction(()=>chargeWork(store,next,team,'tool'));
  const view=rootBudgetView(store,next)!;
  assert.equal(view.calls,129+formerWorkCap);
  assert.equal(view.tools,formerWorkCap*8+1);
  assert.equal(view.pending,0);
  assert.equal(view.metered,true);
  assert.equal(view.limit,undefined);
  assert.equal(count(interactive),formerDayCap+view.calls);
  assert.equal(count(background),formerDayCap);
  assert.throws(()=>store.reserveCall({calls:0,roomId:team.roomId},team,false),
   (e:any)=>e.code==='team_budget_exhausted'&&e.details.causeCode==='background_day_call_limit');
  const forged={...next,id:'not-verified',calls:0};
  store.enqueueFollowup(forged);
  assert.equal(verifiedAssistantRecovery(store,team,forged),false);
  assert.throws(()=>store.reserveCall(forged,team),/team_budget_exhausted/);
  assert.throws(()=>store.reserveCall({...next,task:{terms:{deadline:'2001-01-01'}}},team),/execution_deadline_expired/);
  store.save({...next,state:'stopped',stopCause:'manual'});
  assert.throws(()=>store.reserveCall(next,team),/team_paused/);
  assert.equal(rootBudgetView(store,first)?.calls,view.calls);
  const limited=store.configure({...team,maxRuns:2},team.revision);
  assert.equal(verifiedAssistantRecovery(store,team,first),false);
  assert.equal(verifiedAssistantRecovery(store,limited,first),true);
  assert.throws(()=>store.reserveCall(job,limited),/team_budget_exhausted/);
  assert.equal(count(interactive),formerDayCap+view.calls);
 }finally{db.close();await f.close();}
});
test('a new assistant input bypasses only a confirmed legacy budget stop and never retries the original work',async()=>{
 for(const unknown of [false,true]){
  let decisions=0;
  const f=await fixture(async input=>{decisions++;input.onRequest();return 'queue_0';});
  try{
   const {store,job}=f,team=store.settings(job.roomId)!;
   f.context.close(true);
   const w={phase:'reserved',version:1,attemptId:randomUUID(),logicalCallId:randomUUID(),adapter:'test',kind:'chat'};
   store.reserveCall(job,team,true,w);
   store.observeRequest(job,{...w,phase:unknown?'unknown':'responded'});
   store.save({...job,state:'blocked',failure:{code:'team_budget_exhausted'},stopCause:'budget'});
   const message=await f.send('c','请核对已完成的部分，不要重复执行。');
   for(let i=0;i<2;i++){await f.automatic.accept(message.roomId,message.id,message.messageId);await f.automatic.settle();}
   assert.equal(decisions,unknown?1:0);
   assert.equal(store.job('job-'+message.messageId).afterJobId,unknown?job.id:undefined);
   assert.equal(store.job(job.id).state,'blocked');
   assert.equal(store.job(job.id).calls,1);
   assert.equal(store.jobs(job.roomId).length,2);
  }finally{await f.close();}
 }
});
test('assistant classification has its own metering while unverified, background and explicitly limited sends remain bounded',async()=>{
 const f=await fixture(async input=>{input.onRequest();return 'new';});
 const db=new DatabaseSync(join(f.root,'team-extensions.sqlite'));
 try{
  const {store,job}=f,team=store.settings(job.roomId)!;
  exhaustedAutomaticCalls(store,db);
  db.prepare('INSERT INTO team_call_budgets VALUES(?,?)').run(calendarWindow().today+':'+job.roomId,formerDayCap);
  const message=await f.send('b','独立处理新的事项。');
  await f.automatic.accept(message.roomId,message.id,message.messageId);await f.automatic.settle();
  assert.equal(store.job('job-'+message.messageId).afterJobId,undefined);
  assert.throws(()=>store.reserveInputCall({calls:0,id:'message-handling:'+message.id,roomId:job.roomId,originId:message.messageId},team),/work_input_target_changed/);
  for(const row of [{originId:'fabricated',id:'job-fabricated'},{originId:job.originId,id:'routine',trigger:'routine'},
    {originId:job.originId,id:'peer',trigger:'peer',peer:{rootJobId:job.id}}]){
   store.enqueueFollowup({...row,roomId:job.roomId});
   assert.throws(()=>store.reserveCall(store.job(row.id),team),/team_budget_exhausted/);
   assert.equal(rootBudgetView(store,store.job(row.id)),undefined);
  }
  const limited=store.configure({...team,dailyCalls:1},team.revision);
  assert.throws(()=>store.reserveCall(job,limited),/team_budget_exhausted/);
  assert.equal(store.job(job.id).calls,0);
 }finally{db.close();await f.close();}
});
test('ordinary user correction is decided once, enters the original boundary and never sends another transcript message',async()=>{let calls=0;const f=await fixture(async input=>{calls++;await input.guard();assert.equal(input.facts.message.text,'补充：只分析华东。');assert.ok(input.choices.some(c=>c.id==='append_0'));return 'append_0';});try{const m=await f.send('a','补充：只分析华东。');await f.automatic.accept(m.roomId,m.id,m.messageId);await f.automatic.settle();assert.equal(f.inputs.receipts(m.roomId)[0]!.status,'waiting_boundary');const offered=JSON.parse(f.context.take()!);assert.equal(offered.instructions[0].text,'补充：只分析华东。');f.context.checkpoint([{role:'user',content:JSON.stringify(offered)}]);await f.automatic.accept(m.roomId,m.id,m.messageId);await f.automatic.settle();assert.equal(calls,1);assert.equal(f.store.jobs().length,1);assert.equal((await f.upstream.messages(m.roomId,0,100)).messages.length,3);const op=f.store.operation('message-handling:'+m.id);assert.equal(op.status,'applied');assert.ok(!JSON.stringify(op).includes('整理这份合成销售表'));}finally{await f.close();}});
test('assistant chooses independent work or a dependent followup without user mode fields',async()=>{for(const chosen of ['new','queue_0']){const f=await fixture(async()=>chosen);try{const m=await f.send('b',chosen==='new'?'另外介绍一下月球。':'这件完成后再生成清单。');await f.automatic.accept(m.roomId,m.id,m.messageId);await f.automatic.settle();const next=f.store.jobs().find(job=>job.originId===m.messageId);assert.ok(next);assert.equal(next.afterJobId,chosen==='new'?undefined:f.job.id);assert.equal(f.context.take(),undefined);assert.equal((await f.upstream.messages(m.roomId,0,100)).messages.length,3);}finally{await f.close();}}});
test('late classification falls back to the original dependent queue',async()=>{const started=gate(),finish=gate(),f=await fixture(async()=>{started.resolve();await finish.promise;return 'append_0';});try{const m=await f.send('c','修正上一项要求。');await f.automatic.accept(m.roomId,m.id,m.messageId);await started.promise;f.context.close(true);f.job.state='delivered';f.store.save(f.job);finish.resolve();await f.automatic.settle();const receipt=f.inputs.receipts(m.roomId)[0]!;assert.equal(receipt.status,'queued');assert.equal(f.store.job(receipt.queuedJobId).afterJobId,f.job.id);assert.equal(f.context.take(),undefined);}finally{finish.resolve();await f.close();}});
test('changed membership and a foreign source cannot inject input or create work',async()=>{const started=gate(),finish=gate(),f=await fixture(async()=>{started.resolve();await finish.promise;return 'append_0';});try{const foreign=await f.send('d','另一会话的私有要求。',f.b.roomId);await assert.rejects(f.automatic.accept(f.a.roomId,foreign.id,foreign.messageId));const m=await f.send('e','补充原任务。');await f.automatic.accept(m.roomId,m.id,m.messageId);await started.promise;const owner={sessionId:'automatic-input-test',issuedAt:new Date().toISOString(),requestSource:'user',actor:{kind:'user',userId:'user.local',displayName:'You'}};assert.equal(f.broker.room.updateRoomMembers({roomId:f.a.roomId,addUserIds:['observer']},owner).ok,true);finish.resolve();await f.automatic.settle();assert.equal(f.store.operation('message-handling:'+m.id).status,'needs_review');assert.equal(f.store.jobs().length,1);assert.equal(f.context.take(),undefined);}finally{finish.resolve();await f.close();}});
test('restart during semantic choice never repeats the model request or replays the unknown original work',async()=>{let calls=0;const started=gate(),f=await fixture(async input=>{calls++;started.resolve();await new Promise<void>((_,reject)=>input.signal.addEventListener('abort',()=>reject(Error('aborted')),{once:true}));return 'append_0';});try{const m=await f.send('f','补充当前任务。');await f.automatic.accept(m.roomId,m.id,m.messageId);await started.promise;await f.automatic.close();f.context.close(false);f.store.recover();const restarted=new AutomaticInputs(f.upstream,f.store,f.coordinator,new WorkInputs(f.upstream,f.store,f.coordinator),async()=>{throw Error('must not repeat classification');});await restarted.recover();await restarted.settle();assert.equal(calls,1);assert.equal(f.store.operation('message-handling:'+m.id).chosen,'queue_0');assert.equal(f.store.claim(),null);assert.equal((await f.upstream.messages(m.roomId,0,100)).messages.length,3);await restarted.close();}finally{await f.close();}});
test('unavailable model keeps the message queued; an idle conversation requires no decision call',async()=>{const f=await fixture(async()=>{throw new KTeamError('model_unavailable',503);});try{const m=await f.send('7','接着处理这项补充。');await f.automatic.accept(m.roomId,m.id,m.messageId);await f.automatic.settle();assert.equal(f.inputs.receipts(m.roomId)[0]!.status,'queued');f.job.state='delivered';f.store.save(f.job);const child=f.store.jobs().find(job=>job.originId===m.messageId);child.state='delivered';f.store.save(child);const next=await f.send('8','全新的问题。');await f.automatic.accept(next.roomId,next.id,next.messageId);assert.ok(f.store.jobs().some(job=>job.originId===next.messageId));assert.equal(f.store.operation('message-handling:'+next.id),null);}finally{await f.close();}});

for(const route of ['new','queue_0','recover-append'] as const){
 test('an image in a busy assistant conversation keeps its own visual input and one message on '+route,async()=>{
  const decisions:string[][]=[];
  const f=await fixture(async input=>{decisions.push(input.choices.map(choice=>choice.id));return route;});
  try{
   const roomId=f.a.roomId,id='msg_'+'9'.repeat(32),conversations=new ConversationService(f.root,f.upstream,f.store);
   const composer=new ComposerAttachments(f.root,f.upstream,f.store,conversations,async()=>{},(room,key,message)=>f.automatic.accept(room,key,message));
   const {default:sharp}=await import('sharp');
   const png=await sharp({create:{width:32,height:32,channels:3,background:'green'}}).png().toBuffer();
   const upload=await composer.stage({roomId,id:'upload_'+'a'.repeat(32),name:'选取区域.png',data:png.toString('base64')});
   if(route==='recover-append')f.store.setState('all-work-paused',true);
   const {messageId}=await composer.send({roomId,id,text:'图里是什么颜色？',uploadIds:[upload.upload!.id]});
   if(route==='recover-append'){
    // A previous host persisted its choice before offering the input to the live task.
    const op=f.store.operation('message-handling:'+id);
    f.store.saveOperation({...op,status:'decided',chosen:'append_0'},op.revision);
    f.store.setState('all-work-paused',false);
    await f.automatic.recover();
   }
   await f.automatic.settle();
   await f.automatic.accept(roomId,id,messageId);
   await f.automatic.settle();
   assert.deepEqual(decisions,route==='recover-append'?[]:[['new','queue_0']]);
   assert.equal(f.context.take(),undefined);
   const job=f.store.job('job-'+messageId);
   assert.equal(job.originId,messageId);
   assert.equal(job.afterJobId,route==='new'?undefined:f.job.id);
   assert.equal(f.store.jobs(roomId).length,2);
   assert.equal((await f.upstream.messages(roomId,0,100)).messages.length,3);
   const payload=attachmentMessageView((await f.upstream.conversationMessage(roomId,job.originId)).message);
   assert.ok(payload);
   const turn=await conversations.attachmentInputs(roomId,payload,true,async()=>{await f.coordinator.guardConversation(roomId);});
   assert.equal(turn.images.length,1);
   assert.equal(turn.materials[0]?.access,'image_input');
  }finally{await f.close();}
 });
}
test('three ordinary corrections respect the existing two-input boundary limit, retaining the third in the queue',async()=>{const f=await fixture(async()=> 'append_0');try{for(const letter of ['a','b','c']){const m=await f.send(letter,'修正区域 '+letter);await f.automatic.accept(m.roomId,m.id,m.messageId);await f.automatic.settle();}const receipts=f.inputs.receipts(f.a.roomId);assert.equal(receipts.filter(op=>op.status==='waiting_boundary').length,2);assert.equal(receipts.filter(op=>op.status==='queued').length,1);assert.equal(JSON.parse(f.context.take()!).instructions.length,2);assert.equal((await f.upstream.messages(f.a.roomId,0,100)).messages.length,5);assert.equal(f.store.jobs().length,2);}finally{await f.close();}});
test('classification of a repeated in-flight send is shared and consumes one decision',async()=>{let calls=0;const started=gate(),finish=gate(),f=await fixture(async()=>{calls++;started.resolve();await finish.promise;return 'append_0';});try{const m=await f.send('b','补充第二条约束。');await Promise.all(Array.from({length:4},()=>f.automatic.accept(m.roomId,m.id,m.messageId)));await started.promise;finish.resolve();await f.automatic.settle();assert.equal(calls,1);assert.equal(f.inputs.receipts(m.roomId).length,1);assert.equal(f.store.jobs().length,1);}finally{finish.resolve();await f.close();}});
test('attachments use the same automatic path with registered Room materials and one original message',async()=>{const f=await fixture(async()=> 'append_0');try{const conversations=new ConversationService(f.root,f.upstream,f.store),attachments=new ComposerAttachments(f.root,f.upstream,f.store,conversations,async()=>{},(room,id,message)=>f.automatic.accept(room,id,message)),upload=await attachments.stage({roomId:f.a.roomId,id:'upload_'+('a'.repeat(32)),name:'补充资料.txt',data:Buffer.from('SYNTHETIC_ONLY').toString('base64')});await attachments.send({roomId:f.a.roomId,id:'msg_'+('9'.repeat(32)),text:'把这份补充资料也纳入原分析。',uploadIds:[upload.upload!.id]});await f.automatic.settle();const offered=JSON.parse(f.context.take()!);assert.match(offered.instructions[0].text,/补充资料/);assert.equal(f.inputs.receipts(f.a.roomId)[0]!.status,'staged');assert.equal(f.store.jobs().length,1);assert.equal((await f.upstream.messages(f.a.roomId,0,100)).messages.length,3);assert.equal(((await conversations.data(f.a.roomId)).library as any[]).length,1);}finally{await f.close();}});
test('polling receipts while automatic input validates its runtime boundary never queues a duplicate job',async()=>{const f=await fixture(async()=> 'append_0'),entered=gate(),resume=gate();try{let checks=0;const context=f.inputs.context(f.job,f.a.botId,new AbortController().signal,async()=>{if(++checks>1){entered.resolve();await resume.promise;}await f.coordinator.guardConversation(f.a.roomId);});await context.ready();const m=await f.send('6','补充：保留原始单位。');f.store.completeSubmission(m.id,m.messageId,false);const applying=f.inputs.acceptPublished({...m,jobId:f.job.id,mode:'append'});await entered.promise;assert.equal((await f.inputs.view(m.roomId)).items[0]!.status,'preparing');assert.equal(f.store.jobs().length,1);resume.resolve();await applying;assert.equal(f.inputs.receipts(m.roomId)[0]!.status,'waiting_boundary');assert.equal(f.store.jobs().length,1);assert.match(context.take()!,/保留原始单位/);}finally{resume.resolve();await f.close();}});

test('a steered or queued group followup also creates one independent discussion without duplicating execution',async()=>{
 for(const chosen of ['append_0','queue_0','new']){const f=await fixture(async()=>chosen);try{
  const roomId=(await f.coordinator.createGroup({title:'Synthetic group followup',memberAgentIds:[f.a.botId,f.b.bot.id],requestId:'group-followup'},{requestSource:'user'})).room.roomId;
  const first=await f.send('2','Work on the original fixture.',roomId);f.store.completeSubmission(first.id,first.messageId);const parent=f.store.claim();parent.state='running';parent.activeBotId=f.a.botId;f.store.save(parent);const context=f.inputs.context(parent,f.a.botId,new AbortController().signal,()=>f.coordinator.guardConversation(roomId).then(()=>{}));await context.ready();f.store.stateOnce('team-role-policy:'+roomId,{status:'ready',coordinatorBotId:f.a.botId,revision:1});
  const followup=await f.send('3','What do the other members think about this issue?',roomId);await f.automatic.accept(roomId,followup.id,followup.messageId);await f.automatic.settle();await f.automatic.accept(roomId,followup.id,followup.messageId);await f.automatic.settle();
  const conversations=f.store.jobs(roomId).filter(job=>job.trigger==='group-discussion');assert.equal(conversations.length,chosen==='new'?0:1);if(chosen!=='new'){assert.equal(conversations[0].originId,followup.messageId);assert.equal(conversations[0].groupInput.sourceJobId,parent.id);assert.equal(conversations[0].afterJobId,undefined);}assert.equal(f.store.job(parent.id).state,'running');
  const execution=f.store.jobs(roomId).filter(job=>job.id!==parent.id&&job.trigger!=='group-discussion');assert.equal(execution.length,chosen==='append_0'?0:1);if(chosen==='new')assert.equal(execution[0].groupPlanPending,true);else if(chosen==='queue_0')assert.equal(execution[0].afterJobId,parent.id);else assert.match(context.take()!,/other members/);assert.equal((await f.upstream.messages(roomId,0,100)).messages.length,2);
 }finally{await f.close();}}
});

test('a failed proactive notice never becomes the source target of the next real user message',async()=>{
 let calls=0;const f=await fixture(async()=>{calls++;throw Error('classification should not run');});try{
  f.context.close(true);f.job.state='delivered';f.store.save(f.job);
  f.store.enqueueFollowup({id:'failed-notice',roomId:f.a.roomId,originId:'assistant-notice:not-a-room-message',trigger:'assistant-notice'});const notice=f.store.job('failed-notice');notice.state='blocked';notice.reason='model_quota_exhausted';notice.activeBotId=f.a.botId;f.store.save(notice);
  const message=await f.send('c','已经更换模型了');await f.automatic.accept(message.roomId,message.id,message.messageId);await f.automatic.settle();assert.equal(f.store.job('job-'+message.messageId).state,'queued');assert.equal(calls,0);assert.equal(f.automatic.receipts(message.roomId).length,0);assert.equal(f.store.job('failed-notice').state,'blocked');
 }finally{await f.close();}
});

test('restart repairs only the latest unexecuted authenticated message stranded by a synthetic notice, exactly once',async()=>{
 const f=await fixture(async()=>null);try{
  f.context.close(true);f.job.state='delivered';f.store.save(f.job);f.store.enqueueFollowup({id:'synthetic',roomId:f.a.roomId,originId:'assistant-notice:synthetic',trigger:'assistant-notice'});const notice=f.store.job('synthetic');notice.state='blocked';f.store.save(notice);
  const older=await f.send('d','旧消息'),latest=await f.send('e','已经更换模型了');const {createHash}=await import('node:crypto');
  for(const message of [older,latest])f.store.completeSubmission(message.id,message.messageId,false,{id:'message-handling:'+message.id,roomId:message.roomId,envelopeId:message.id,messageId:message.messageId,bodyHash:createHash('sha256').update(JSON.stringify(message===latest?'已经更换模型了':'旧消息')).digest('hex'),targets:[{jobId:'synthetic'}],status:'needs_review',reason:'room_scope_mismatch'});
  await f.automatic.recover();await f.automatic.recover();assert.ok(f.store.job('job-'+latest.messageId),JSON.stringify(f.store.operation('message-handling:'+latest.id)));assert.equal(f.store.job('job-'+latest.messageId).state,'queued');assert.equal(f.store.job('job-'+older.messageId),null);assert.equal(f.store.jobs().filter(j=>j.originId===latest.messageId).length,1);assert.equal(f.store.operation('message-handling:'+latest.id).previousReason,'room_scope_mismatch');
 }finally{await f.close();}
});

async function staleGroupQueue(f:any){
 const roomId=(await f.coordinator.createGroup({title:'Synthetic stale input queue',memberAgentIds:[f.a.botId,f.b.bot.id],requestId:'stale-input-group'},{requestSource:'user'})).room.roomId;
 f.store.stateOnce('team-role-policy:'+roomId,{status:'ready',coordinatorBotId:f.a.botId,revision:1});
 const old=await f.send('6','Old goal whose result must remain unknown.',roomId);f.store.completeSubmission(old.id,old.messageId,true);const parent=f.store.job('job-'+old.messageId);Object.assign(parent,{state:'unknown',reason:'tool_batch_execution_unknown',createdAt:new Date(Date.now()-60000).toISOString()});f.store.save(parent);
 const prior=await f.send('7','An older dependent followup.',roomId);await f.inputs.acceptPublished({...prior,jobId:parent.id,mode:'queue'});const dependent=f.store.job('job-'+prior.messageId);dependent.createdAt=new Date(Date.now()-40000).toISOString();f.store.save(dependent);
 const next=await f.send('8','A separate, newer goal.',roomId);f.store.completeSubmission(next.id,next.messageId,true);const head=f.store.job('job-'+next.messageId);Object.assign(head,{state:'delivered',createdAt:new Date(Date.now()-20000).toISOString()});f.store.save(head);
 return {roomId,parent,dependent,head};
}
test('a stale dependent queue does not become the owner of a newer request after a separate goal completed',async()=>{
 let decisions=0;const f=await fixture(async()=>{decisions++;return 'queue_0';});try{const q=await staleGroupQueue(f),message=await f.send('4','Continue the newer implementation and perform the tests.',q.roomId);await f.automatic.accept(q.roomId,message.id,message.messageId);await f.automatic.settle();const job=f.store.job('job-'+message.messageId);assert.equal(decisions,0);assert.equal(job.afterJobId,undefined);assert.equal(job.groupPlanPending,true);assert.equal(f.store.job(q.parent.id).state,'unknown');assert.equal(f.store.job(q.dependent.id).afterJobId,q.parent.id);}finally{await f.close();}
});
test('startup reclassifies only an untouched automatic input with verified source after a newer completed goal, without replaying the old unknown work',async()=>{
 const f=await fixture(async()=> 'queue_0');try{const q=await staleGroupQueue(f),message=await f.send('5','Please finish the newer goal yourselves.',q.roomId);await f.inputs.acceptPublished({...message,jobId:q.dependent.id,mode:'queue'});const id='job-'+message.messageId,receipt=f.store.operation('work-input:'+message.id),oldSnapshot=JSON.stringify(f.store.job(q.parent.id));
 const savedHash=receipt.bodyHash;f.store.saveOperation({...receipt,bodyHash:'corrupted'},receipt.revision);await f.automatic.recover();assert.equal(f.store.job(id).afterJobId,q.dependent.id);
 let current=f.store.operation(receipt.id);f.store.saveOperation({...current,bodyHash:savedHash},current.revision);q.head.state='unknown';f.store.save(q.head);await f.automatic.recover();assert.equal(f.store.job(id).afterJobId,q.dependent.id);
 q.head.state='delivered';f.store.save(q.head);await f.automatic.recover();const queued=f.store.job(id);assert.equal(queued.afterJobId,undefined);assert.equal(queued.groupPlanPending,true);assert.equal(JSON.stringify(f.store.job(q.parent.id)),oldSnapshot);const count=f.store.jobs().length;await f.automatic.recover();assert.equal(f.store.jobs().length,count);assert.equal(f.store.claim([f.a.roomId])?.id,id);
 }finally{await f.close();}
});

async function undecidedFixture(){
 const f=await fixture(async()=>{throw Error('must not repeat the decision');});
 try{
  f.context.close(false);f.job.state='blocked';f.job.reason='handoff_scope_changed';f.store.save(f.job);
  const message=await f.send('2','只读核对本轮结果。'),roomId=message.roomId;
  // A persisted decision timeout predates this host. Only the authenticated send is complete.
  f.store.setState('all-work-paused',true);
  await f.automatic.accept(roomId,message.id,message.messageId);
  const id='message-handling:'+message.id,op=f.store.operation(id);
  const pending=f.store.saveOperation({...op,status:'deciding'},op.revision);
  const receipt=f.store.saveOperation({...pending,status:'needs_review',reason:'message_handling_failed'},pending.revision);
  f.store.setState('all-work-paused',false);
  return {...f,message,receipt,input:{id,roomId,expectedRevision:receipt.revision}};
 }catch(error){await f.close();throw error;}
}

test('a decision failure can release the original assistant message once, without a second send, decision or old job',async()=>{
 const f=await undecidedFixture();
 try{
  const {roomId,id}=f.input;
  await f.automatic.recover();await f.automatic.settle();
  assert.equal(f.store.jobs(roomId).length,1);
  assert.deepEqual(f.automatic.receipts(roomId),[{id,messageId:f.message.messageId,status:'needs_review',canRelease:true,revision:f.receipt.revision}]);
  const results=await Promise.all([f.automatic.release(f.input),f.automatic.release(f.input)]);
  assert.deepEqual(results.map(x=>!!x.reused).sort(),[false,true]);
  assert.equal((await f.automatic.release(f.input)).reused,true);
  await f.automatic.accept(roomId,f.message.id,f.message.messageId);await f.automatic.recover();await f.automatic.settle();
  assert.deepEqual(f.automatic.receipts(roomId),[]);
  assert.equal(f.store.jobs(roomId).length,2);
  assert.equal(f.store.claim()?.originId,f.message.messageId);
  assert.equal(f.store.job(f.job.id).state,'blocked');
  assert.equal(f.store.operation(id).chosen,'new');
  const transcript=(await f.upstream.messages(roomId,0,100)).messages;
  assert.equal(transcript.filter((m:any)=>m.messageId===f.message.messageId).length,1);
  assert.equal(transcript.filter((m:any)=>m.sender.kind==='user').length,2);
 }finally{await f.close();}
});
test('a manual continuation fences independent release until every linked attempt has settled',async()=>{
 const f=await undecidedFixture();
 try{
  const {roomId}=f.input;
  const recovery=new WorkRecovery(f.upstream,f.store,f.coordinator);
  const resume=(jobId:string)=>recovery.continue(roomId,{jobId,requestId:'continue-'+jobId});
  const denied=async()=>{
   assert.equal(f.automatic.receipts(roomId)[0]?.canRelease,undefined);
   await assert.rejects(f.automatic.release(f.input),/work_input_changed/);
   assert.equal(f.store.job('job-'+f.message.messageId),null);
  };
  const first=await resume(f.job.id);
  await denied();
  const current=f.store.claim();
  assert.equal(current.id,first.jobId);
  for(const state of ['running','waiting','unknown']){
   f.store.save({...current,state});await denied();
  }
  f.store.save({...current,state:'blocked'});
  const second=await resume(first.jobId);
  await denied();
  const last=f.store.claim();
  assert.equal(last.id,second.jobId);
  f.store.save({...last,state:'delivered',stopResultUnknown:true});await denied();
  f.store.save({...last,state:'delivered'});
  const receipt=f.automatic.receipts(roomId)[0]!;
  assert.ok(receipt.canRelease&&receipt.priorDelivered);
  assert.equal(f.store.job('job-'+f.message.messageId),null);
  await f.automatic.release(f.input);
  assert.equal(f.store.claim()?.originId,f.message.messageId);
  assert.ok((await f.automatic.release(f.input)).reused);
 }finally{await f.close();}
});

test('a continuation settled during release invalidates the in-flight check, and an unlinked successor is never accepted',async()=>{
 const f=await undecidedFixture();
 try{
  const {roomId}=f.input;
  const releasing=f.automatic.release(f.input);
  // Persist the other action while release is awaiting the authenticated source.
  const jobId='job-recovery-between-reads',sourceJobId=f.job.id;
  f.store.transaction(()=>{
   f.store.saveOperation({id:'work-recovery:'+sourceJobId,jobId,sourceJobId,requestId:'other',status:'queued'},0);
   f.store.enqueueFollowup({id:jobId,roomId,originId:f.job.originId,trigger:'recovery',recoveryOf:sourceJobId,
    recoveryContext:{sourceJobId},recoveryAutomatic:false});
   f.store.save({...f.store.job(jobId),state:'delivered'});
  });
  await assert.rejects(releasing,/work_input_target_changed/);
  assert.equal(f.store.job('job-'+f.message.messageId),null);
  assert.ok(f.automatic.receipts(roomId)[0]?.priorDelivered);
  const job=f.store.job(jobId);
  for(const change of [{recoveryOf:'different'},{originId:'different'},{recoveryContext:{sourceJobId:'different'}}]){
   f.store.save({...job,...change});
   await assert.rejects(f.automatic.release(f.input),/work_input_changed/);
  }
  assert.equal(f.store.job('job-'+f.message.messageId),null);
  assert.equal(f.store.operation(f.input.id).status,'needs_review');
 }finally{await f.close();}
});

test('independent release rejects another room, changed binding, stale revision, pauses, unsettled work and a prior execution',async()=>{
 const f=await undecidedFixture();
 try{
  const {roomId,id}=f.input;
  const release=(extra:Record<string,unknown>={})=>f.automatic.release({...f.input,...extra});
  await assert.rejects(release({roomId:f.b.roomId}),/work_input_not_found/);
  await assert.rejects(release({expectedRevision:1}),/work_input_changed/);
  await assert.rejects(release({text:'替代原消息'}));
  f.store.setState('all-work-paused',true);await assert.rejects(release(),/work_input_changed/);f.store.setState('all-work-paused',false);
  const binding=f.store.binding(f.a.botId)!;
  f.store.bind({...binding,revision:binding.revision+1});
  await assert.rejects(release(),/work_input_changed/);f.store.bind(binding);
  for(const state of ['waiting','unknown','running','held']){
   f.store.save({...f.job,state});await assert.rejects(release(),/work_input_changed/);
  }
  f.store.save({...f.job,stopResultUnknown:true});await assert.rejects(release(),/work_input_changed/);
  f.store.save({...f.job,needsReview:true});await assert.rejects(release(),/work_input_changed/);
  f.store.save(f.job);
  const ledger='root-work-budget:'+f.job.id;
  for(const evidence of [{unknown:1},{pending:1}]){
   f.store.setState(ledger,evidence);await assert.rejects(release(),/work_input_changed/);
  }
  f.store.setState(ledger,null);
  f.store.saveOperation({id:'harness-process:'+f.job.id+':child',state:'running'},0);
  await assert.rejects(release(),/work_input_changed/);
  f.store.saveOperation({id:'harness-process:'+f.job.id+':child',state:'stopped',stopConfirmed:true},1);
  assert.ok(f.automatic.receipts(roomId)[0]?.canRelease);
  f.store.saveOperation({id:'tool-approval:unconfirmed',roomId,jobId:f.job.id,status:'executing'},0);
  await assert.rejects(release(),/work_input_changed/);
  f.store.saveOperation({id:'tool-approval:unconfirmed',roomId,jobId:f.job.id,status:'completed'},1);
  assert.ok(f.automatic.receipts(roomId)[0]?.canRelease);
  assert.equal(f.store.jobs(roomId).length,1);
  f.store.enqueue('noncanonical-prior-execution',roomId,f.message.messageId);
  await assert.rejects(release(),/work_input_changed/);
  assert.equal(f.store.operation(id).status,'needs_review');
  assert.equal(f.store.job('job-'+f.message.messageId),null);
 }finally{await f.close();}
});
test('failed classification never reactivates an edited, already decided or superseded source',async()=>{
 const f=await undecidedFixture();
 try{
  const update=(changes:Record<string,unknown>)=>{
   const op=f.store.saveOperation({...f.receipt,...changes},f.input.expectedRevision);
   f.input.expectedRevision=op.revision;
  };
  for(const change of [{bodyHash:'changed'},{sequence:0},{roomRevision:-1},{settingsRevision:-1},{chosen:'append_0'},{reason:'work_input_target_changed'}]){
   update(change);await assert.rejects(f.automatic.release(f.input));
  }
  update({});
  await f.send('3','先不要处理。');
  await assert.rejects(f.automatic.release(f.input),/work_input_changed/);
  assert.equal(f.store.jobs(f.input.roomId).length,1);
  assert.equal(f.store.operation(f.input.id).status,'needs_review');
 }finally{await f.close();}
});

async function stalledGroupInput(confirmedTimeout=false){
 const f=await fixture(async()=>{throw Error('unexpected classification');});
 try{
  const roomId=(await f.coordinator.createGroup({title:'Synthetic routing timeout',memberAgentIds:[f.a.botId,f.b.bot.id],requestId:'timeout-group'},{requestSource:'user'})).room.roomId;
  f.store.stateOnce('team-role-policy:'+roomId,{status:'ready',coordinatorBotId:f.a.botId,revision:1});
  const prior=await f.send('6','核对合成样例。',roomId);
  f.store.completeSubmission(prior.id,prior.messageId,true);
  const root=f.store.job('job-'+prior.messageId);
  Object.assign(root,{state:'blocked',groupPlanPending:true,reason:'execution_timeout',failure:{phase:'routing',code:'execution_timeout',evidence:'captured'}});
  f.store.save(root);
  const base={roomId,originId:prior.messageId};
  f.store.enqueueFollowup({...base,id:'route',trigger:'group-discussion',groupInput:{sourceJobId:root.id,reason:'routing_timeout'}});
  f.store.save({...f.store.job('route'),state:'noop'});
  f.store.enqueueFollowup({...base,id:'reply',trigger:'group-response',groupResponse:{botId:f.a.botId,sourceJobId:'route',routingTimeoutFollowup:true}});
  f.store.save({...f.store.job('reply'),state:'blocked',reason:'team_paused',calls:0});
  const message=await f.send('7','继续核对。',roomId);
  if(confirmedTimeout){
   f.store.save({...root,stopCause:'timeout'});
   await f.automatic.accept(roomId,message.id,message.messageId);
   return {...f,root,message,input:{roomId,id:'message-handling:'+message.id,expectedRevision:0}};
  }
  f.store.setState('all-work-paused',true);
  await f.automatic.accept(roomId,message.id,message.messageId);
  const id='message-handling:'+message.id,op=f.store.operation(id);
  const receipt=f.store.saveOperation({...op,status:'needs_review',reason:'message_handling_failed'},op.revision);
  f.store.setState('all-work-paused',false);
  return {...f,root,message,input:{roomId,id,expectedRevision:receipt.revision}};
 }catch(error){await f.close();throw error;}
}
test('group routing timeout permits one explicit release of the untouched message with normal planning',async()=>{
 const f=await stalledGroupInput();
 try{
  const {roomId}=f.input;
  await f.automatic.recover();
  assert.equal(f.automatic.receipts(roomId)[0]?.canRelease,true);
  await assert.rejects(f.automatic.release({...f.input,roomId:f.a.roomId}),/work_input_not_found/);
  await assert.rejects(f.automatic.release({...f.input,expectedRevision:0}),/work_input_changed/);
  const results=await Promise.all([f.automatic.release(f.input),f.automatic.release(f.input)]);
  assert.deepEqual(results.map(x=>!!x.reused).sort(),[false,true]);
  await f.automatic.accept(roomId,f.message.id,f.message.messageId);
  const jobs=f.store.jobsByOrigin(roomId,f.message.messageId);
  assert.equal(jobs.length,1);assert.equal(jobs[0].state,'queued');assert.equal(jobs[0].groupPlanPending,true);
  assert.equal(f.store.job(f.root.id).state,'blocked');assert.equal(f.store.job('reply').calls,0);
  assert.deepEqual(f.automatic.receipts(roomId),[]);
 }finally{await f.close();}
});
test('group release fences outstanding replies, unknown effects and recovery',async()=>{
 const f=await stalledGroupInput();
 try{
  const {roomId}=f.input,reply=f.store.job('reply');
  for(const change of [{state:'running'},{groupResponse:{...reply.groupResponse,sourceJobId:'foreign'}},{stopResultUnknown:true},{calls:1},{toolTrace:[{type:'tool_started'}]},{state:'delivered'}]){
   f.store.save({...reply,...change});
   await assert.rejects(f.automatic.release(f.input),/work_input_changed/);
  }
  f.store.save(reply);
  f.store.save({...reply,task:{taskRef:'missing-task'}});
  await assert.rejects(f.automatic.release(f.input),/recovery_waiting_stop/);
  f.store.save(reply);
  f.store.enqueueFollowup({id:'another',roomId,originId:f.root.originId,trigger:'recovery',recoveryOf:f.root.id});
  await assert.rejects(f.automatic.release(f.input),/work_input_changed/);
  assert.equal(f.store.job('job-'+f.message.messageId),null);
 }finally{await f.close();}
});
test('group membership changes invalidate a pending release',async()=>{
 const f=await stalledGroupInput();
 try{
  const {roomId}=f.input;
  const owner={sessionId:'automatic-input-test',issuedAt:new Date().toISOString(),requestSource:'user',actor:{kind:'user',userId:'user.local',displayName:'You'}};
  assert.equal(f.broker.room.updateRoomMembers({roomId,addUserIds:['observer']},owner).ok,true);
  await assert.rejects(f.automatic.release(f.input),/work_input_target_changed/);
  assert.equal(f.store.job('job-'+f.message.messageId),null);
 }finally{await f.close();}
});

test('a new group request after a settled routing timeout starts once without reviving the timed out work',async()=>{
 const f=await stalledGroupInput(true);
 try{
  const {roomId}=f.input;
  await f.automatic.accept(roomId,f.message.id,f.message.messageId);
  const jobs=f.store.jobsByOrigin(roomId,f.message.messageId);
  assert.equal(jobs.length,1);
  assert.equal(jobs[0].groupPlanPending,true);
  assert.equal(jobs[0].afterJobId,undefined);
  assert.equal(f.store.job(f.root.id).state,'blocked');
  assert.equal(f.store.job('reply').calls,0);
 }finally{await f.close();}
});

test('untouched group routing timeout retries planning once and only before a dispatch',async()=>{
 const f=await fixture(async()=>null);
 try{
  const {store,coordinator}=f,recovery=new WorkRecovery(f.upstream,store,coordinator);
  const roomId=(await coordinator.createGroup({title:'Routing retry',memberAgentIds:[f.a.botId,f.b.bot.id],requestId:'routing-retry'},{requestSource:'user'})).room.roomId;
  store.stateOnce('team-role-policy:'+roomId,{status:'ready',coordinatorBotId:f.a.botId,revision:1});
  const original=await f.send('6','Review the sample.',roomId);
  store.completeSubmission(original.id,original.messageId,true);
  const root={...store.job('job-'+original.messageId),state:'blocked',groupPlanPending:true,reason:'execution_timeout',stopCause:'timeout',failure:{phase:'routing',code:'execution_timeout',evidence:'captured'}};
  const attempts=()=>store.jobsByOrigin(roomId,original.messageId).filter(j=>j.trigger==='recovery');
  for(const change of [{stopCause:'manual'},{partialText:'draft'},{toolTrace:[{type:'tool_started'}]},{stopResultUnknown:true},{stagedDelivery:true},{failure:{...root.failure,phase:'model'}}]){
   store.save({...root,...change});await recovery.wakeSafe();assert.equal(attempts().length,0);
  }
  store.save(root);await recovery.wakeSafe();await recovery.wakeSafe();
  assert.equal(attempts().length,1);
  const retry=attempts()[0];assert.equal(retry.recoveryAutomatic,true);assert.equal(retry.groupPlanPending,true);assert.equal(retry.recoveryOf,root.id);
  store.save({...retry,state:'blocked',reason:root.reason,stopCause:root.stopCause,failure:root.failure});
  await recovery.wakeSafe();assert.equal(attempts().length,1);
 }finally{await f.close();}
});
