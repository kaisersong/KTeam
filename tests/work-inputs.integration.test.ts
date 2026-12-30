import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {realUpstreams} from './helpers/real-upstreams.js';
import {TeamStore} from '../src/service/team-store.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {WorkInputs} from '../src/service/work-inputs.js';
import {CollaborationService,LOCAL_HUMAN} from '../src/service/collaboration.js';
import {initConfig} from '../src/service/config.js';
import {TeamAutomation} from '../src/service/automation.js';
import {KTeamError} from '../src/errors.js';
async function fixture(){const f=await realUpstreams(),root=join(f.root,'host');initConfig(root,{version:1,brokerUrl:f.upstream.options.brokerUrl,kswarmUrl:f.upstream.options.kswarmUrl});const store=new TeamStore(root),coordinator=new TeamCoordinator(f.upstream,store,1,{catalog:async()=>({defaultModelId:'fixture'}),identity:async()=>({model:'fixture',fingerprint:'fixture'})});try{const a=await coordinator.createMember({name:'补充员',modelId:'fixture',requestId:'input-a'},{requestSource:'user'}),b=await coordinator.createMember({name:'另一成员',modelId:'fixture',requestId:'input-b'},{requestSource:'user'}),sent=await new CollaborationService(f.upstream).send({aimp:'1.0',id:'msg_11111111111111111111111111111111',room_id:a.roomId,thread_id:'fixture',from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:'核对当前合成资料。'});store.enqueue('input-original',a.roomId,String(sent.messageId));const job=store.claim();job.state='running';job.activeBotId=a.bot.id;store.save(job);const inputs=new WorkInputs(f.upstream,store,coordinator);return {...f,store,coordinator,a,b,job,inputs,async close(){store.close();await f.close();}};}catch(error){store.close();await f.close();throw error;}}
const message=(f:any,letter='a',extra={})=>({roomId:f.a.roomId,jobId:f.job.id,id:'msg_'+letter.repeat(32),text:'补充合成要求 '+letter,mode:'append',...extra});
test('restart recovery visits every pending receipt beyond the presentation page without replaying any work',async()=>{const f=await fixture();try{for(let n=0;n<125;n++)f.store.saveOperation({id:'work-input:recovery-'+String(n).padStart(3,'0'),roomId:f.a.roomId,jobId:'prior-'+n,status:n%2?'injected':'staged',createdAt:Date.now()},0);await f.inputs.recover();assert.equal(f.store.workInputRecoveryPage().length,0);for(let n=0;n<125;n++)assert.equal(f.store.operation('work-input:recovery-'+String(n).padStart(3,'0')).status,'needs_review');assert.equal(f.store.jobs(f.a.roomId).length,1);assert.equal((await f.upstream.messages(f.a.roomId,0,100)).messages.length,2);}finally{await f.close();}});
test('unsupported input is an original queued job that waits for its source work; an explicit independent action never replays the original',async()=>{const f=await fixture();try{assert.equal(f.inputs.capability(f.job).supported,false);const result=await f.inputs.submit(message(f)),op=result.receipt;assert.equal(op.status,'queued');assert.equal(f.store.claim(),null);let queued=f.store.job(op.queuedJobId);assert.equal(queued.afterJobId,f.job.id);assert.equal(queued.originId,result.messageId);f.job.state='unknown';f.store.save(f.job);assert.equal(f.store.claim(),null);await assert.rejects(f.inputs.release({roomId:f.b.roomId,id:op.id,expectedRevision:op.revision}),/work_input_not_found/);await f.inputs.release({roomId:f.a.roomId,id:op.id,expectedRevision:op.revision});assert.equal((await f.inputs.release({roomId:f.a.roomId,id:op.id,expectedRevision:op.revision})).reused,true);queued=f.store.claim();assert.equal(queued.id,op.queuedJobId);assert.equal(f.store.job(f.job.id).state,'unknown');assert.equal(f.store.jobs(f.a.roomId).length,2);assert.equal((await f.inputs.submit(message(f))).reused,true);assert.equal(f.store.jobs(f.a.roomId).length,2);}finally{await f.close();}});
test('a normal queued correction becomes eligible only when the original queue owner records delivered or noop',async()=>{const f=await fixture();try{const accepted=await f.inputs.submit(message(f));assert.equal(f.store.claim(),null);f.job.state='delivered';f.store.save(f.job);assert.equal(f.store.claim().id,accepted.receipt.queuedJobId);}finally{await f.close();}});
test('lost transcript delivery receipt is reconciled by a read and never resubmitted or duplicated',async()=>{const f=await fixture();let automation:TeamAutomation|undefined;try{const original=f.upstream.sendMessage.bind(f.upstream);let sends=0;f.upstream.sendMessage=async(...args:any[])=>{sends++;await original(...args);throw new KTeamError('upstream_operation_unknown',503);};await assert.rejects(f.inputs.submit(message(f)),/upstream_operation_unknown/);assert.equal(f.store.pendingSubmissions().length,1);assert.equal(f.store.jobs(f.a.roomId).length,1);await assert.rejects(f.inputs.submit(message(f)),/work_input_delivery_unknown/);assert.equal(sends,1);automation=new TeamAutomation(f.upstream,f.store,1,undefined,f.coordinator);await automation.reconcileSubmissions();await f.inputs.recover();const view=await f.inputs.view(f.a.roomId);assert.equal(view.items[0]!.status,'queued');assert.equal(f.store.jobs(f.a.roomId).length,2);assert.equal(sends,1);assert.equal((await f.upstream.messages(f.a.roomId,0,100)).messages.filter((item:any)=>item.sender.kind==='user').length,2);}finally{await automation?.close();await f.close();}});
test('taken input without its original runtime checkpoint stays review-only across restart, with no queue or model replay',async()=>{const f=await fixture();try{const context=f.inputs.context(f.job,f.a.bot.id,new AbortController().signal,async()=>{await f.coordinator.guardConversation(f.a.roomId);});await context.ready();const cap=f.inputs.capability(f.job),accepted=await f.inputs.submit(message(f,'a',{token:cap.token}));assert.equal(accepted.receipt.status,'waiting_boundary');assert.match(context.take()!,/补充合成要求/);assert.equal(f.store.operation(accepted.receipt.id).status,'staged');const recovered=new WorkInputs(f.upstream,f.store,f.coordinator);await recovered.recover();assert.equal((await recovered.view(f.a.roomId)).items[0]!.status,'needs_review');assert.equal(f.store.jobs(f.a.roomId).length,1);assert.equal((await recovered.submit(message(f,'a',{token:cap.token}))).reused,true);await assert.rejects(recovered.release({roomId:f.a.roomId,id:accepted.receipt.id,expectedRevision:1}),/work_input_changed/);assert.equal(f.store.jobs(f.a.roomId).length,1);}finally{await f.close();}});
test('invalid, foreign, stale and conflicting identities have no transcript effect; ordinary submission IDs cannot be repurposed',async()=>{const f=await fixture();try{const before=(await f.upstream.messages(f.a.roomId,0,100)).messages.length;for(const value of [{...message(f),path:'/anywhere'},message(f,'a',{jobId:'other'}),message(f,'a',{roomId:f.b.roomId}),message(f,'a',{id:'invalid'}),message(f,'a',{mode:'inject-now'})])await assert.rejects(f.inputs.submit(value));assert.equal((await f.upstream.messages(f.a.roomId,0,100)).messages.length,before);f.store.prepareSubmission(message(f).id,f.a.roomId,'normal',{});await assert.rejects(f.inputs.submit(message(f)),/work_input_id_conflict/);const accepted=await f.inputs.submit(message(f,'b'));await assert.rejects(f.inputs.submit(message(f,'b',{text:'changed'})),/work_input_id_conflict/);assert.equal(accepted.receipt.status,'queued');assert.equal((await f.upstream.messages(f.a.roomId,0,100)).messages.length,before+1);}finally{await f.close();}});
test('active input limits and visibility cannot be bypassed by more than one page of historical receipts',async()=>{const f=await fixture();try{const context=f.inputs.context(f.job,f.a.bot.id,new AbortController().signal,async()=>{});await context.ready();const cap=f.inputs.capability(f.job);for(const letter of ['a','b'])await f.inputs.submit(message(f,letter,{token:cap.token}));for(let n=0;n<120;n++)f.store.saveOperation({id:'work-input:history-'+n,roomId:f.a.roomId,jobId:'old-'+n,status:'completed',createdAt:Date.now()+n},0);await assert.rejects(f.inputs.submit(message(f,'c',{token:cap.token})),/work_input_limit/);assert.equal(f.inputs.receipts(f.a.roomId).filter(op=>op.status==='waiting_boundary').length,2);assert.equal((await f.upstream.messages(f.a.roomId,0,100)).messages.filter((item:any)=>item.sender.kind==='user').length,3);}finally{await f.close();}});
test('quoted corrections preserve the original Room message reference and bound quoted context without accepting a foreign quote',async()=>{const f=await fixture();try{const context=f.inputs.context(f.job,f.a.bot.id,new AbortController().signal,async()=>{});await context.ready();const cap=f.inputs.capability(f.job),foreign=await new CollaborationService(f.upstream).send({aimp:'1.0',id:'msg_22222222222222222222222222222222',room_id:f.b.roomId,thread_id:'quote',from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:'仅属于另一个会话的合成原文。'});await assert.rejects(f.inputs.submit(message(f,'a',{token:cap.token,replyToMessageId:String(foreign.messageId)})));assert.equal(f.store.workInputCount(f.a.roomId,f.job.id),0);const accepted=await f.inputs.submit(message(f,'b',{token:cap.token,replyToMessageId:f.job.originId})),source=(await f.upstream.conversationMessage(f.a.roomId,accepted.messageId!)).message;assert.equal(source.replyToMessageId,f.job.originId);const injected=JSON.parse(context.take()!);assert.equal(injected.instructions[0].quoted.messageId,f.job.originId);assert.match(injected.instructions[0].quoted.text,/合成资料/);}finally{await f.close();}});

test('recovery and successful handoff continuations accept repeated steering after each durable boundary',async()=>{
 const f=await fixture();try{
  f.job.trigger='recovery';f.job.handoffVersion=8;f.job.handoffResume={readonly:false};f.store.save(f.job);
  const context=f.inputs.context(f.job,f.a.bot.id,new AbortController().signal,async()=>{await f.coordinator.guardConversation(f.a.roomId);});await context.ready();assert.equal(f.inputs.capability(f.job).supported,true);
  const messages:any[]=[];for(const letter of ['a','b','c','d']){const cap=f.inputs.capability(f.job),sent=await f.inputs.submit(message(f,letter,{token:cap.token}));assert.equal(sent.receipt.status,'waiting_boundary');const offered=context.take();assert(offered);messages.push({role:'user',content:offered});context.checkpoint(messages);assert.equal(f.store.workInputCount(f.a.roomId,f.job.id),0);}
  context.close(true);assert.equal(f.store.jobs(f.a.roomId).length,1);assert.equal(f.inputs.receipts(f.a.roomId).filter(op=>op.status==='injected').length,4);
 }finally{await f.close();}
});

test('resumed ports recheck earlier inputs, including receipts outside the latest page',async()=>{
 const f=await fixture();
 try{
  const open=()=>f.inputs.context(f.job,f.a.bot.id,new AbortController().signal,async()=>{});
  const first=open();await first.ready();
  const cap=f.inputs.capability(f.job);
  const {receipt}=await f.inputs.submit(message(f,'a',{token:cap.token}));
  first.checkpoint([{role:'user',content:first.take()}]);first.close(true);
  const op=f.store.operation(receipt.id);
  assert.equal(op.status,'injected');
  for(let i=0;i<101;i++)f.store.saveOperation({id:'work-input:archive-'+i,roomId:f.a.roomId,jobId:f.job.id,
   botId:f.a.bot.id,status:'completed',createdAt:op.createdAt+i+1},0);
  const resumed=open();await resumed.ready();await resumed.validate();
  const changed=f.store.saveOperation({...op,bodyHash:'mismatch'},op.revision);
  await assert.rejects(resumed.validate(),/work_input_source_changed/);
  f.store.saveOperation(op,changed.revision);
  f.inputs.delivered(f.job,f.b.bot.id,'wrong-bot','wrong-task');
  assert.equal(f.store.operation(op.id).status,'injected');
  f.inputs.delivered(f.job,f.a.bot.id,'same-bot','same-task');
  assert.equal(f.store.operation(op.id).resultMessageId,'same-bot');
  resumed.close(true);
 }finally{await f.close();}
});

test('an abort without a matching handoff cannot retain or replay a checkpointed correction',async()=>{
 const f=await fixture();
 try{
  const controller=new AbortController();
  const port=f.inputs.context(f.job,f.a.bot.id,controller.signal,async()=>{});
  await port.ready();
  const cap=f.inputs.capability(f.job);
  const {receipt}=await f.inputs.submit(message(f,'b',{token:cap.token}));
  port.checkpoint([{role:'user',content:port.take()}]);
  controller.abort(new KTeamError('work_waiting_for_members',409));port.close(false);
  f.store.save({...f.job,state:'stopped'});
  await f.inputs.recover();
  const op=f.store.operation(receipt.id);
  assert.equal(op.status,'needs_review');
  assert.equal(op.reason,'work_failed_after_injection');
  assert.equal(f.store.job('job-'+op.messageId),null);
 }finally{await f.close();}
});
