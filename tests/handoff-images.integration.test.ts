import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {join,resolve} from 'node:path';
import {existsSync,mkdirSync,readdirSync,writeFileSync,readFileSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {backup,DatabaseSync} from 'node:sqlite';
import {realUpstreams} from './helpers/real-upstreams.js';
import {sharedRuntime,modelIdentity} from '../src/runtime/native.js';
import {withInsightOwner} from '../src/runtime/insight-scope.js';
import {submittedFrom} from '../src/service/insights/transitions.js';
import {WorkRecovery} from '../src/service/work-recovery.js';
import {AgentLinks} from '../src/service/agent-links.js';
import {TeamRoles} from '../src/service/team-roles.js';
import {ConversationUpdates} from '../src/service/conversation-updates.js';
import {queueGroupDiscussion} from '../src/service/group-conversation.js';
import {currentRecoveryJob,mobileRecoveryNotice} from '../src/protocol/work-recovery-view.js';
import {TeamStore} from '../src/service/team-store.js';
import {ConversationService} from '../src/service/conversation.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {ToolApprovals} from '../src/service/tool-approvals.js';
import {toolLifecycle} from '../src/service/tool-lifecycle.js';
import {TeamAutomation} from '../src/service/automation.js';
import {saveBotProfile} from '../src/service/bot-profile.js';
import {CollaborationService,LOCAL_HUMAN} from '../src/service/collaboration.js';
import {encodeAttachmentMessage,type MessageAttachment} from '../src/protocol/message-attachments.js';

test('group handoff projects only current verified images to the assigned member for this turn',async()=>{
 const previous={KTEAM_RUNTIME_ENTRY:process.env.KTEAM_RUNTIME_ENTRY,KTEAM_MODEL_CONFIG_DIR:process.env.KTEAM_MODEL_CONFIG_DIR,KTEAM_DISABLE_GLOBAL_PLUGINS:process.env.KTEAM_DISABLE_GLOBAL_PLUGINS};
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
 const f=await realUpstreams(),configRoot=join(f.root,'config'),hostRoot=join(f.root,'host');
 mkdirSync(configRoot);mkdirSync(hostRoot);process.env.KTEAM_MODEL_CONFIG_DIR=configRoot;process.env.KTEAM_DISABLE_GLOBAL_PLUGINS='1';
 const store=new TeamStore(hostRoot),approvals=new ToolApprovals(store),conversations=new ConversationService(hostRoot,f.upstream,store);
 const forbidden=join(f.root,'expired-action.txt');
 const requests:any[]=[],errors:string[]=[],targets:string[]=[];
 let automation:TeamAutomation|undefined,release!:()=>void;
 let steer:(()=>Promise<void>)|undefined;
 const paused=new Promise<void>(resolve=>{release=resolve;});
 const provider=createServer(async(req,res)=>{try{
  let raw='';for await(const chunk of req)raw+=chunk;
  const body=JSON.parse(raw),content=body.messages.filter((m:any)=>m.role==='user').at(-1)?.content;
  const text=typeof content==='string'?content:content?.find((b:any)=>b.type==='text')?.text;
  let prompt;try{prompt=JSON.parse(text);}catch{}
  const images=body.messages.flatMap((m:any)=>Array.isArray(m.content)?m.content.filter((b:any)=>b.type==='image_url').map((b:any)=>b.image_url.url):[]);
  const tools=body.tools?.map((t:any)=>t.function.name)??[];
  requests.push({model:body.model,prompt,images,tools});
  if(prompt?.sourceConversation)await paused;
  const original=prompt?.currentMessage&&!prompt.sourceConversation&&!prompt.handoff&&!prompt.recovery;
  const inject=original&&steer;
  if(inject){steer=undefined;await inject();}
  const steered=prompt?.kind==='current_user_work_instructions'&&text.includes('STEER_HANDOFF');
  const delegate=!inject&&(original||steered)&&tools.includes('delegate_work');
  const write=body.model==='vision'&&prompt?.sourceConversation?.userMessage?.text.includes('等待测试审批')&&tools.includes('write');
  if(delegate&&prompt.currentMessage?.includes('原图被替换')){
   const {fileId}=JSON.parse(prompt.currentMessage).attachments[0];
   const current=await conversations.file(prompt.team.roomId,fileId);
   writeFileSync(current.path,Buffer.alloc(current.body.length));
  }
  const args={requests:targets.map(botId=>({botId,message:'核对当前资料。'})),doneWhen:'两位成员返回核对结果。'};
  const delta=write?{role:'assistant',tool_calls:[{index:0,id:'wait-write',type:'function',function:{name:'write',arguments:JSON.stringify({file_path:forbidden,content:'must never run'})}}]}:delegate?{role:'assistant',tool_calls:[{index:0,id:'handoff-call-'+requests.length,type:'function',function:{name:'delegate_work',arguments:JSON.stringify(args)}}]}:
   {role:'assistant',content:prompt?.sourceConversation?'已核对可见资料。':prompt?.recovery?'核对后确认当前原图为绿色，无需查找本机文件。':'已汇总各成员的核对结果。'};
  res.writeHead(200,{'content-type':'text/event-stream'});
  for(const choice of [{delta,finish_reason:null},{delta:{},finish_reason:delegate||write?'tool_calls':'stop'}])
   res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:body.model,choices:[{index:0,...choice}]})+'\n\n');
  res.end('data: [DONE]\n\n');
 }catch(error){errors.push(String(error));res.writeHead(500);res.end();}});
 await new Promise<void>(resolve=>provider.listen(0,'127.0.0.1',resolve));
 const stats=store.startInsights();
 return withInsightOwner(stats,async()=>{
 try{
  stats.change({...stats.read('all'),action:'enable',confirmed:true});
  const core=await sharedRuntime(),config=await core.loadConfig();
  config.providers.fixture={protocol:'openai_legacy',apiKey:'fixture-key',baseUrl:'http://127.0.0.1:'+(provider.address() as any).port+'/v1'};
  const models=['leader','vision','text'];
  for(const model of models)config.models[model]={provider:'fixture',model,capabilities:model==='text'?['tools']:['image_in','tools']};
  config.defaultModelId='leader';writeFileSync(join(configRoot,'config.json'),JSON.stringify(config));
  const coordinator=new TeamCoordinator(f.upstream,store,1,{catalog:async()=>({defaultModelId:'leader'}),identity:modelIdentity});
  const members:string[]=[];
  for(const [i,name] of ['负责人','看图员','文本员'].entries()){
   const {bot}=await coordinator.createMember({name,modelId:models[i]!,requestId:'member-'+i},{requestSource:'user'});
   const workspace=join(f.root,'workspace-'+bot.id);mkdirSync(workspace);
   await saveBotProfile(f.upstream,store,{botId:bot.id,expectedRevision:0,description:'验收',instructions:'只处理合成资料。',participation:'auto',workspace,followup:false});
   members.push(bot.id);
  }
  targets.push(...members.slice(1));
  const roomId=(await coordinator.createGroup({title:'交接验证',memberAgentIds:members,requestId:'image-team'},{requestSource:'user'})).room.roomId;
  const {default:sharp}=await import('sharp');
  const png=await sharp({create:{width:24,height:22,channels:3,background:'#54ca78'}}).png().toBuffer();
  const reference=({fileId,name,extension,hostId,bytes,sha256}:MessageAttachment)=>({fileId,name,extension,hostId,bytes,sha256});
  const photo=(await conversations.importFile(roomId,{name:'photo.png',data:png.toString('base64')})).file as MessageAttachment;
  const note=(await conversations.importFile(roomId,{name:'note.txt',data:Buffer.from('合成文档').toString('base64')})).file as MessageAttachment;
  for(const mismatch of [{name:'other.png'},{hostId:'other-host'},{extension:'jpeg'}]){
   const changed=await conversations.attachmentInputs(roomId,{kind:'kteam_message_with_attachments',version:1,text:'',
    attachments:[{...reference(photo),...mismatch}]},true,async()=>{});
   assert.deepEqual(changed.images,[]);assert.equal(changed.limited,true);
  }
  const send=async(id:string,body:string,confirmed=false)=>{
   const envelope={aimp:'1.0',id:'msg_'+randomBytes(16).toString('hex'),room_id:roomId,thread_id:id,from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body} as const;
   if(confirmed)store.prepareSubmission(envelope.id,roomId,id,envelope);
   const origin=await new CollaborationService(f.upstream).send(envelope);
   if(confirmed)submittedFrom(envelope.id,false,()=>store.completeSubmission(envelope.id,String(origin.messageId)));
   else store.enqueue(id,roomId,String(origin.messageId));
   const jobId=confirmed?'job-'+origin.messageId:id;
   await automation!.tick();
   const parent=store.job(jobId);
   assert.equal(parent.state,'waiting',JSON.stringify([parent.reason,requests.map(r=>[r.model,r.images.length,!!r.prompt,r.tools.includes('delegate_work')]),errors]));
   return jobId;
  };
  automation=new TeamAutomation(f.upstream,store,1,undefined,coordinator,undefined,conversations,approvals);
  const complete=async(id:string)=>{
   const until=Date.now()+90000;
   const children=()=>store.jobs().filter(j=>j.peer?.sourceJobId===id);
   while(children().some(j=>!['delivered','blocked','unknown','stopped'].includes(j.state))&&Date.now()<until)await new Promise(r=>setTimeout(r,30));
   assert.deepEqual(children().map(j=>j.state),['delivered','delivered'],JSON.stringify(children().map(j=>[j.state,j.reason,j.failure])));
   await automation!.tick();await automation!.tick();
   assert.equal(store.job(id).state,'delivered',store.job(id).reason);
   assert.equal(approvals.list().length,0);assert.deepEqual(errors,[]);
  };
  await send('first',encodeAttachmentMessage('@负责人 请委派两位成员核对当前资料并汇总。',[reference(photo),reference(note)]));
  const peer=store.jobs().find(j=>j.peer?.toBotId===targets[0]);
  const chats=automation.privateChats!;
  await assert.rejects(chats.sourceTurn(peer,targets[1]),/bot_private_scope_denied/);
  await assert.rejects(chats.sourceTurn({...peer,originId:'different-message'},targets[0]),/bot_private_scope_denied/);
  assert.equal('handoffImages' in (await chats.sourceTurn({...peer,peer:{...peer.peer,consultation:true}},targets[0]))!,false);
  release();await complete('first');
  const vision=requests.filter(r=>r.model==='vision'),text=requests.filter(r=>r.model==='text');
  assert.equal(vision.length,1);assert.equal(text.length,1);
  assert.equal(vision[0].images.length,1);
  assert.deepEqual(Buffer.from(vision[0].images[0].split(',')[1],'base64'),png);
  assert.deepEqual(vision[0].prompt.submittedAttachments.map((item:any)=>item.fileId),[photo.fileId]);
  assert.deepEqual(text[0].images,[]);assert.deepEqual(text[0].tools,[]);
  assert.equal(text[0].prompt.submittedAttachments[0].reason,'model_has_no_vision');
  await assert.rejects(chats.sourceTurn(peer,targets[0]),/bot_private_scope_denied|handoff_scope_changed/);
  assert.equal((await conversations.data(peer.roomId)).library.length,0);
  const files=readdirSync(join(hostRoot,'harness'),{recursive:true,encoding:'utf8'}).filter(name=>name.endsWith('.json')&&name.includes('sessions'));
  assert.ok(files.length);
  const privateFiles=files.filter(name=>readFileSync(join(hostRoot,'harness',name),'utf8').includes('sourceConversation'));
  assert.ok(privateFiles.length);
  for(const name of privateFiles)assert.equal(readFileSync(join(hostRoot,'harness',name),'utf8').includes(png.toString('base64')),false);
  // A deliberate pause for members must preserve an already checkpointed correction.
  const envelopeId='msg_'+randomBytes(16).toString('hex'),inputId='work-input:'+envelopeId;
  steer=async()=>{
   const cap=automation!.inputs!.capability(store.job('next'));
   const {receipt}=await automation!.inputs!.submit({id:envelopeId,roomId,jobId:'next',token:cap.token,
    mode:'append',text:'请两位成员分别核对 STEER_HANDOFF。'});
   assert.equal(receipt.status,'waiting_boundary');
  };
  await send('next','@负责人 再委派两位成员核对这段纯文字。');
  const correction=()=>store.operation(inputId);
  assert.equal(correction().status,'injected',correction().reason);
  await automation.inputs!.recover();
  assert.equal(correction().status,'injected');
  await complete('next');
  assert.equal(correction().status,'completed');
  assert.equal(correction().resultMessageId,store.job('next').results[0].messageId);
  assert.equal(store.job('job-'+correction().messageId),null);
  const delivered=correction(),legacy={...delivered,status:'needs_review',previousStatus:'injected',
   reason:'work_failed_after_injection',resultMessageId:undefined,completedAt:undefined,taskRef:undefined};
  store.saveOperation({...legacy,bodyHash:'changed'},correction().revision);
  await automation.inputs!.recover();
  assert.equal(correction().status,'needs_review');
  store.saveOperation(legacy,correction().revision);
  await automation.inputs!.recover();
  const reconciled=correction();
  assert.equal(reconciled.status,'completed');
  assert.equal(reconciled.resultMessageId,delivered.resultMessageId);
  assert.equal(reconciled.taskRef,delivered.taskRef);
  await automation.inputs!.recover();
  assert.deepEqual(correction(),reconciled);
  assert.equal(store.job('job-'+correction().messageId),null);
  assert.deepEqual(requests.filter(r=>r.model==='vision').map(r=>r.images.length),[1,0]);

  // Expire a real parked tool approval without executing or replaying it.
  targets.pop();
  const prior=stats.read('all');
  assert.equal(prior.usage.requests,requests.length);
  assert.equal(prior.work.length,0);
  const timeoutId=await send('timeout',encodeAttachmentMessage('@负责人 委派核对资料，等待测试审批。',[reference(photo)]),true);
  const child=()=>store.jobs().find(j=>j.peer?.sourceJobId===timeoutId);
  const until=Date.now()+90000;
  while(child()?.state!=='waiting'&&Date.now()<until)await new Promise(r=>setTimeout(r,30));
  assert.equal(child()?.state,'waiting',JSON.stringify([child()?.reason,requests.at(-1)?.model,requests.at(-1)?.tools]));
  const wait=store.operation(child().currentHandoffId);
  const approval=store.operation(wait.approvalId);
  assert.equal(approval.status,'pending');assert.equal(approval.durable,true);
  const day=24*60*60_000;
  assert.ok(approval.expiresAt-approval.createdAt>=day-60_000,'a person can return to a member confirmation the following day');
  assert.ok(approval.expiresAt<=Date.parse(store.job(timeoutId).task.terms.deadline));
  store.saveOperation({...approval,expiresAt:Date.now()-1},approval.revision);
  store.saveOperation({...wait,deadline:Date.now()-1},wait.revision);
  await automation.tick();await automation.tick();
  const root=store.job(timeoutId);
  assert.equal(root.state,'delivered',JSON.stringify([root.reason,child()?.state,child()?.reason]));
  assert.equal(root.needsReview,true);
  const tasks=(await f.upstream.aimp(roomId,'tasks')).tasks as any[];
  const recovery=new WorkRecovery(f.upstream,store,coordinator);
  const views=(source:TeamStore,read:ConversationService,work:WorkRecovery)=>new ConversationUpdates(
   f.upstream,source,read,automation!,coordinator,approvals,new AgentLinks(f.upstream,source,coordinator),
   work,new TeamRoles(f.upstream,source),'test-epoch');
  const updates=views(store,conversations,recovery);
  const detail=async(source=updates)=>(await source.detail({roomId,jobId:root.id,part:'summary'}) as any).job;
  await recovery.wakeSafe();await recovery.wakeSafe();
  assert.equal(store.operation(approval.id).status,'cancelled');
  assert.equal(approvals.recent(undefined,5,true).find(row=>row.id===approval.id)?.status,'expired');
  assert.equal(store.operation('work-recovery:'+timeoutId),null);
  const waiting=stats.read('all');
  assert.equal(waiting.activities.group,prior.activities.group+1);
  assert.equal(waiting.work.length,1);
  assert.equal(waiting.work[0]?.unverified,1);
  assert.equal(waiting.work[0]?.success,0);
  assert.equal(recovery.view(roomId,tasks)?.memberApprovalExpired,true);
  assert.equal(recovery.view(roomId,[])?.canContinue,false);
  assert.equal(recovery.view(roomId,tasks)?.canContinue,true);
  // A progress inquiry owns a discussion and a separate answer, not a new execution.
  const question=await new CollaborationService(f.upstream).send({aimp:'1.0',id:'msg_'+randomBytes(16).toString('hex'),room_id:roomId,
   thread_id:'timeout',from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:'进展怎样？'});
  store.enqueue('progress',roomId,String(question.messageId));
  queueGroupDiscussion(store,store.job('progress'),{mode:'discussion',members:[members[0]!],reason:'汇报进展',stages:[]});
  await automation.tick();
  const discussion=store.job('progress');
  assert.equal(store.jobs(roomId).find(j=>j.groupResponse?.sourceJobId==='progress')?.state,'delivered');
  await recovery.wakeSafe();
  assert.equal(store.operation('work-recovery:'+timeoutId),null);
  const view=recovery.view(roomId,tasks),jobs=store.workPage(roomId).jobs;
  assert.equal(view?.jobId,root.id);
  assert.equal(view?.canContinue,true);
  assert.equal(currentRecoveryJob(roomId,jobs,view)?.id,root.id);
  assert.equal(mobileRecoveryNotice(roomId,{jobs,recovery:view})?.id,root.id);
  store.save({...discussion,groupPlan:{...discussion.groupPlan,mode:'research'}});
  assert.equal(recovery.view(roomId,tasks),null);
  await assert.rejects(recovery.continue(roomId,{jobId:root.id,requestId:'later-research'}),/recovery_superseded/);
  const witness=(await detail()).expiredApproval;
  const listed=async(source=updates)=>(await source.records({roomId})).jobs.find((row:any)=>row.id===root.id) as any;
  assert.equal((await listed()).approvalExpired,true);
  assert.equal((await listed()).expiredApproval,undefined,'the list never carries the continuation witness');
  assert.equal(witness,recovery.expiredApproval(root));
  assert.match(witness??'',/^[a-f0-9]{64}$/);
  // Waking after both deadlines is an alternative history. Do not erase an
  // already delivered result in the timeline used to validate corrections.
  const stage=store.operation(root.currentHandoffId);
  const alternateRoot=join(f.root,'late-wake');
  mkdirSync(alternateRoot);
  const db=new DatabaseSync(join(hostRoot,'team-extensions.sqlite'),{readOnly:true});
  try{await backup(db,join(alternateRoot,'team-extensions.sqlite'));}finally{db.close();}
  const alternate=new TeamStore(alternateRoot);
  try{
   const late=views(alternate,new ConversationService(alternateRoot,f.upstream,alternate),new WorkRecovery(f.upstream,alternate,coordinator));
   const failed=alternate.saveOperation({...stage,status:'failed',reason:'handoff_wait_expired'},stage.revision);
   const blocked={...root,state:'blocked',needsReview:undefined,reason:'handoff_wait_expired',task:{taskRef:stage.taskRef},results:[],handoffResume:undefined};
   alternate.save(blocked);
   assert.match((await detail(late)).expiredApproval??'',/^[a-f0-9]{64}$/);
   assert.equal((await listed(late)).approvalExpired,true);
   alternate.save({...blocked,reason:'handoff_result_unknown'});
   assert.equal((await detail(late)).expiredApproval,undefined);
   alternate.saveOperation(stage,failed.revision);
   const interruptedOwner={...blocked,reason:'model_connection_failed',handoffResume:root.handoffResume};
   alternate.save(interruptedOwner);
   assert.match((await detail(late)).expiredApproval??'',/^[a-f0-9]{64}$/);
   assert.equal((await listed(late)).approvalExpired,true);
   alternate.save({...interruptedOwner,stopResultUnknown:true});
   assert.equal((await detail(late)).expiredApproval,undefined);
   alternate.save({...interruptedOwner,state:'stopped',reason:'team_stopped'});
   assert.equal((await detail(late)).expiredApproval,undefined);
   alternate.save({...interruptedOwner,task:{taskRef:'foreign'}});
   assert.equal((await detail(late)).expiredApproval,undefined);
  }finally{alternate.close();}
  // Any intervening revision invalidates the original continuation witness.
  const failed=store.saveOperation({...stage,status:'failed',reason:'handoff_wait_expired'},stage.revision);
  store.saveOperation(stage,failed.revision);
  const restoredWitness=(await detail()).expiredApproval;
  assert.notEqual(restoredWitness,witness);
  const resume={jobId:root.id,requestId:'selected',expiredApproval:restoredWitness};
  await assert.rejects(recovery.continue(roomId,{...resume,expiredApproval:'bad'}),/recovery_unavailable/);
  await assert.rejects(recovery.continue(child().roomId,resume),/recovery_unavailable/);
  await assert.rejects(recovery.continue(roomId,resume,'automatic'),/recovery_unavailable/);
  store.save({...discussion,state:'waiting'});
  await assert.rejects(recovery.continue(roomId,resume),/recovery_in_progress/);
  store.save(discussion);
  const cancelled=store.operation(approval.id);
  const different=store.saveOperation({...cancelled,jobId:'unrelated'},cancelled.revision);
  assert.equal((await detail()).expiredApproval,undefined);
  await assert.rejects(recovery.continue(roomId,resume),/recovery_unavailable/);
  assert.equal(recovery.view(roomId,tasks),null);
  await assert.rejects(recovery.continue(roomId,{jobId:root.id,requestId:'wrong-approval'}),/recovery_unavailable/);
  store.saveOperation(cancelled,different.revision);
  await assert.rejects(recovery.continue(roomId,resume),/recovery_unavailable/);
  await assert.rejects(recovery.continue(roomId,{jobId:root.id,requestId:'auto'},'auto-timeout'),/recovery_unavailable/);
  await assert.rejects(approvals.decide({id:approval.id,expectedHash:approval.hash,decision:'allow_once'}));
  const beforeResume=stats.read('all');
  assert.equal(beforeResume.state,'running');
  assert.equal(beforeResume.usage.requests,requests.length);
  assert.deepEqual(beforeResume.work,waiting.work);
  const freshWitness=(await detail()).expiredApproval;
  const resumed=await Promise.all(['one','two'].map((requestId,index)=>recovery.continue(roomId,{jobId:root.id,requestId,...(index?{expiredApproval:freshWitness}:{})})));
  const next=resumed[0]!.jobId;
  assert.equal(resumed[1]!.jobId,next);
  assert.deepEqual(store.job(next).recoveryBotIds,[members[0]]);
  await automation.tick();
  assert.equal(store.job(next).state,'delivered',JSON.stringify([store.job(next).reason,store.job(next).failure]));
  const reviews=requests.filter(r=>r.prompt?.recovery?.memberApprovalExpired);
  assert.equal(reviews.length,1,JSON.stringify(requests.map(r=>[r.model,r.prompt?.recovery?.sourceState,!!r.prompt,r.images.length])));
  assert.equal(reviews[0].images.length>=1,true);
  assert.equal(recovery.view(roomId,tasks),null);
  assert.equal((await detail()).continued?.id,next);
  assert.equal((await detail()).expiredApproval,undefined);
  assert.equal((await listed()).continued.id,next);
  assert.equal((await listed()).approvalExpired,undefined);
  assert.equal(store.operation(approval.id).status,'cancelled');
  assert.deepEqual(store.job(root.id).results,root.results);
  assert.equal(approvals.list().length,0);assert.equal(existsSync(forbidden),false);
  const finished=stats.read('all');
  assert.equal(finished.state,'running');
  assert.equal(finished.usage.requests,requests.length);
  // A separate memory summary may run alongside the single owner review.
  const count=(view:typeof finished,purpose:'dialog'|'memory')=>view.purposes.find(p=>p.purpose===purpose)!.requests;
  const extra=finished.usage.requests-beforeResume.usage.requests;
  assert.equal(count(finished,'dialog')-count(beforeResume,'dialog'),1);
  assert.equal(count(finished,'memory')-count(beforeResume,'memory'),extra-1);
  assert.equal(finished.activities.group,waiting.activities.group);
  assert.equal(finished.work.length,1);
  assert.equal(finished.work[0]?.unverified,0);
  assert.equal(finished.work[0]?.success,1);
  assert.doesNotMatch(JSON.stringify(finished),/photo\.png|等待测试审批|data:image/);

  // Some older turns have a discussion reply before the owner can summarize
  // an expired handoff. Only an explicit work selection may reopen that turn.
  const oldId=await send('legacy',encodeAttachmentMessage('@负责人 委派核对，等待测试审批。',[reference(photo)]),true);
  const oldChild=()=>store.jobs().find(j=>j.peer?.sourceJobId===oldId);
  const waitUntil=Date.now()+90000;
  while(oldChild()?.state!=='waiting'&&Date.now()<waitUntil)await new Promise(r=>setTimeout(r,30));
  assert.equal(oldChild()?.state,'waiting');
  const oldOwner=store.job(oldId);
  store.enqueueFollowup({id:'earlier-discussion',trigger:'group-discussion',roomId,originId:oldOwner.originId});
  queueGroupDiscussion(store,store.job('earlier-discussion'),{mode:'discussion',members:[members[0]!],reason:'进展',stages:[]});
  await automation.tick();
  const existing=store.jobs(roomId).find(j=>j.groupResponse?.sourceJobId==='earlier-discussion');
  assert.equal(existing?.state,'delivered',JSON.stringify([existing?.state,existing?.reason]));
  const oldWait=store.operation(oldChild().currentHandoffId),oldCard=store.operation(oldWait.approvalId);
  store.saveOperation({...oldCard,expiresAt:Date.now()-1},oldCard.revision);
  store.saveOperation({...oldWait,deadline:Date.now()-1},oldWait.revision);
  // The owner can inspect the expired card before the next wait scan.
  const observed=toolLifecycle(store,{id:oldCard.id}).record;
  assert.equal(observed.status,'expired');
  assert.equal(store.operation(oldCard.id).reason,'expired');
  await automation.tick();await automation.tick();
  assert.deepEqual(toolLifecycle(store,{id:oldCard.id}).record,observed);
  const suppressed=store.job(oldId);
  assert.equal(suppressed.state,'noop',JSON.stringify([suppressed.state,suppressed.reason]));
  assert.equal(suppressed.reason,'duplicate_answer');
  store.save({...suppressed,needsReview:undefined,groupPlan:{mode:'work',ownerId:members[0],members:[members[0]],stages:[],discussionQueued:true}});
  const oldDetail=async()=>(await updates.detail({roomId,jobId:oldId,part:'summary'}) as any).job;
  assert.equal(recovery.view(roomId,(await f.upstream.aimp(roomId,'tasks')).tasks),null);
  const oldSelection=(await oldDetail()).expiredApproval;
  assert.match(oldSelection??'',/^[a-f0-9]{64}$/);
  const frozen=store.operation(oldCard.id);
  const mismatch=store.saveOperation({...frozen,cancelledAt:frozen.expiresAt-1},frozen.revision);
  assert.equal((await oldDetail()).expiredApproval,undefined);
  store.saveOperation(frozen,mismatch.revision);
  await assert.rejects(recovery.continue(roomId,{jobId:oldId,requestId:'implicit'}),/recovery_unavailable/);
  const oldRequest={jobId:oldId,requestId:'explicit',expiredApproval:(await oldDetail()).expiredApproval};
  assert.notEqual(oldRequest.expiredApproval,oldSelection);
  const message=f.upstream.conversationMessage.bind(f.upstream);
  f.upstream.conversationMessage=async(room:string,id:string)=>{
   const result=await message(room,id);
   if(id===existing.results[0].messageId)result.message={...result.message,text:'altered'};
   return result;
  };
  try{await assert.rejects(recovery.continue(roomId,oldRequest),/recovery_unavailable/);}
  finally{f.upstream.conversationMessage=message;}
  assert.equal(store.operation('work-recovery:'+oldId),null);
  const beforeExplicit=stats.read('all');
  assert.deepEqual(beforeExplicit.work,finished.work);
  assert.equal(beforeExplicit.usage.requests,requests.length);
  const {jobId:continued}=await recovery.continue(roomId,oldRequest);
  await automation.tick();
  assert.equal(store.job(continued).state,'delivered',JSON.stringify([store.job(continued).reason,store.job(continued).failure]));
  assert.equal((await oldDetail()).continued?.id,continued);
  assert.equal((await oldDetail()).expiredApproval,undefined);
  assert.deepEqual(store.job(existing.id).results,existing.results);
  assert.equal(store.operation(oldCard.id).status,'cancelled');
  assert.equal(existsSync(forbidden),false);
  const afterExplicit=stats.read('all');
  assert.equal(afterExplicit.state,'running');
  assert.equal(afterExplicit.usage.requests,requests.length);
  assert.equal(afterExplicit.activities.group,beforeExplicit.activities.group);
  // The earlier reply and the manual continuation belong to one goal.
  // A delivered owner's answer alone cannot prove acceptance of missing stages.
  assert.equal(store.job(continued).recoveryContext.reviewDiscussion,true);
  assert.deepEqual(store.job(continued).groupPlan.stages,[]);
  assert.equal(afterExplicit.work.length,1);
  assert.deepEqual({...afterExplicit.work[0]},{...finished.work[0],unverified:1});
  assert.doesNotMatch(JSON.stringify(afterExplicit),/photo\.png|等待测试审批|data:image|expiredApproval/);

  await send('changed',encodeAttachmentMessage('@负责人 委派后原图被替换。',[reference(photo)]));
  const cutoff=Date.now()+90000;
  while(!store.jobs().some(j=>j.peer?.sourceJobId==='changed'&&j.state==='delivered')&&Date.now()<cutoff)
   await new Promise(r=>setTimeout(r,30));
  const unavailable=requests.filter(r=>r.model==='vision').at(-1);
  assert.equal(unavailable.prompt.submittedAttachments[0].reason,'verified_file_unavailable');
  assert.deepEqual(unavailable.images,[]);assert.deepEqual(unavailable.tools,[]);
  await automation.tick();assert.equal(store.job('changed').state,'delivered');
  assert.deepEqual(errors,[]);assert.equal(approvals.list().length,0);
 }finally{
  release();approvals.close();await automation?.close();provider.closeAllConnections();await new Promise<void>(resolve=>provider.close(()=>resolve()));
  store.close();for(const [key,value]of Object.entries(previous))if(value===undefined)delete process.env[key];else process.env[key]=value;
  await f.close();
 }
 });
});
