import {test} from 'node:test';
import assert from 'node:assert/strict';
import {resolve} from 'node:path';
import {randomBytes} from 'node:crypto';
import {realUpstreams} from './helpers/real-upstreams.js';
import {TeamStore} from '../src/service/team-store.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {PeerExchanges} from '../src/service/peer-exchanges.js';
import {PrivateConversations} from '../src/service/private-conversations.js';
import {TeamAssistant} from '../src/service/assistant.js';
import {TeamAutomation} from '../src/service/automation.js';
import {CollaborationService,LOCAL_HUMAN,agentAddress} from '../src/service/collaboration.js';
import {KTeamError} from '../src/errors.js';
const user={requestSource:'user'},models={catalog:async()=>({defaultModelId:'fixture'}),identity:async()=>({model:'fixture-model',fingerprint:'frozen'})};
const id=()=>'msg_'+randomBytes(16).toString('hex');
async function setup(){process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');const f=await realUpstreams(),store=new TeamStore(f.root),coordinator=new TeamCoordinator(f.upstream,store,1,models);const master=await coordinator.bootstrap(user),a=await coordinator.createMember({name:'开发',modelId:'fixture',requestId:id()},user),b=await coordinator.createMember({name:'CTO',modelId:'fixture',requestId:id()},user),group=await coordinator.createGroup({title:'产品团队',memberAgentIds:[a.bot.id,b.bot.id,master.botId],requestId:id()},user);return {...f,store,coordinator,master,a,b,roomId:group.room.roomId,async close(){store.close();await f.close();}};}
async function admission(f:any,botId:string,jobId='source-job',roomId=f.master.roomId){
 const origin=(await f.upstream.sendMessage(roomId,{text:'查看KTeam源码并与团队协作',kind:'text',threadId:'source',responsePolicy:'none',contextScope:{kind:'room_only'},idempotencyKey:id()})).message;
 let task=(await f.upstream.aimp(roomId,'event',{id:id(),threadId:'source',act:'request',body:'查看源码',payload:{kind:'task.request@1',must_understand:true,description:'查看KTeam源码',deadline:new Date(Date.now()+3600000).toISOString(),expires:new Date(Date.now()+300000).toISOString(),budget:'none',acceptance:{predicates:['artifact_hash']},assignee:agentAddress(botId),reviewer:LOCAL_HUMAN}})).task;
 task=(await f.upstream.aimp(roomId,'agent-event',{logicalAgentId:botId,id:id(),threadId:task.threadId,taskRef:task.taskRef,act:'accept',body:'accept',targetEvent:{id:task.headId,hash:task.headHash},payload:{kind:'task.accept@1',must_understand:true,terms_hash:task.termsHash,caveats:[]}})).task;
 task=(await f.upstream.aimp(roomId,'begin-execution',{logicalAgentId:botId,taskRef:task.taskRef,requestId:'source-run-'+jobId,expectedRevision:task.revision,bindingRevision:1,hostFence:1})).task;
 const grant={logicalAgentId:botId,taskRef:task.taskRef,epoch:task.epoch,bindingRevision:1,hostFence:1};
 f.store.enqueue(jobId,roomId,origin.messageId);const job=f.store.claim();job.state='running';job.activeBotId=botId;f.store.save(job);
 return {roomId,botId,originId:origin.messageId,jobId,admission:grant,signal:AbortSignal.timeout(15000),assertCurrent:async()=>{await f.upstream.aimp(roomId,'execution-check',grant);}};
}

test('Master contacts a Bot outside its room with real sender, execution and reply; no source history or membership expansion',async()=>{
 const f=await setup();let automation:TeamAutomation|undefined,calls=0;
 const chats=new PrivateConversations(f.upstream,f.store,f.coordinator,()=>{void automation!.tick();});
 try{
  automation=new TeamAutomation(f.upstream,f.store,1,async input=>{await input.onRequest?.();calls++;const prompt=JSON.parse(input.prompt);assert.deepEqual(prompt.sourceConversation.history,[]);assert.equal(prompt.sourceConversation.shared,undefined);assert.doesNotMatch(input.prompt,/PRIVATE_SOURCE_SECRET/);return {text:'已独立核实转交事项',model:'fixture-model',fingerprint:'frozen',usage:{inputTokens:1,outputTokens:1}};},f.coordinator);
  await f.upstream.sendMessage(f.master.roomId,{text:'PRIVATE_SOURCE_SECRET',kind:'text',threadId:'private',responsePolicy:'none',contextScope:{kind:'room_only'},idempotencyKey:id()});
  const assistant=new TeamAssistant(f.upstream,f.store);const awareness=await assistant.snapshot(f.master.botId,f.master.roomId);assert.ok(awareness.bots.some(bot=>bot.id===f.b.bot.id&&bot.name==='CTO'));await assistant.close();
  const scope=await admission(f,f.master.botId),before=(await f.upstream.membership(f.b.roomId)).members;
  assert.ok(chats.tools(scope).some(t=>t.definition.name==='send_group_message'));
  const input={botId:f.b.bot.id,message:'请核实这条明确转交事项',wait:true};
  const response=JSON.parse(await chats.contact(scope,input));assert.equal(response.completed,true);assert.equal(calls,1);assert.match(response.text,/独立核实/);
  const rows=(await f.upstream.messages(response.roomId,0,100)).messages,relay=rows.find((m:any)=>m.sourceRef?.kind==='assistant_relay');assert.equal(relay.sender.logicalAgentId,f.master.botId);assert.equal(relay.sourceRef.verifiedExecution,false);assert.equal(relay.sourceRef.originRoomId,f.master.roomId);
  assert.deepEqual((await f.upstream.membership(f.b.roomId)).members,before);
  const again=JSON.parse(await chats.contact(scope,input));assert.equal(again.messageId,response.messageId);assert.equal(calls,1);assert.equal((await f.upstream.messages(response.roomId,0,100)).messages.length,2);
  const ordinary={...scope,botId:f.a.bot.id};assert.equal(chats.tools(ordinary).some(t=>t.definition.name==='send_group_message'),true);await assert.rejects(chats.contact(ordinary,{botId:f.b.bot.id,message:'forbidden'}),/bot_private_scope_denied/);
 }finally{chats.close();await automation?.close();await f.close();}
});
test('Master sends only to a joined group; paused and revoked targets fail before publication',async()=>{
 const f=await setup();let automation:TeamAutomation|undefined;
 const chats=new PrivateConversations(f.upstream,f.store,f.coordinator,()=>{});
 try{
  automation=new TeamAutomation(f.upstream,f.store,1,async input=>{await input.onRequest?.();return {text:'收到群消息',model:'fixture-model',fingerprint:'frozen',usage:{inputTokens:1,outputTokens:1}};},f.coordinator);
  const scope=await admission(f,f.master.botId),tool=chats.tools(scope).find(t=>t.definition.name==='send_group_message')!;
  const receipt=JSON.parse(await tool.execute({roomId:f.roomId,message:'@开发 请检查本条群消息'},id()));assert.equal(receipt.sent,true);await automation.tick();assert.equal(f.store.job(receipt.jobId).state,'delivered',JSON.stringify(f.store.job(receipt.jobId)));
  assert.equal((await f.upstream.membership(f.roomId)).members.some((m:any)=>m.subject?.logicalAgentId===f.master.botId),true);
  const unmanaged=(await f.upstream.createTeam({title:'其他群',memberAgentIds:[],clientRequestKey:id()})).room.roomId;
  await assert.rejects(tool.execute({roomId:unmanaged,message:'跨群明确通知'},id()),/bot_not_group_member/);
  assert.equal((await f.upstream.messages(unmanaged,0,100)).messages.length,0);
  f.store.pause(f.roomId);await assert.rejects(tool.execute({roomId:f.roomId,message:'MUST_NOT_PUBLISH'},id()),/bot_private_target_paused/);assert.doesNotMatch(JSON.stringify((await f.upstream.messages(f.roomId,0,100)).messages),/MUST_NOT_PUBLISH/);
  await assert.rejects(tool.execute({roomId:f.b.roomId,message:'not a group'},id()),/bot_not_group_member|assistant_team_forbidden/);
  const snapshot=await f.upstream.membership(f.b.roomId);assert.equal(f.broker.room.archiveRoom({roomId:f.b.roomId,expectedRoomRevision:snapshot.room.revision},{sessionId:'fixture',requestSource:'user',actor:{kind:'user',userId:'user.local'},issuedAt:new Date().toISOString()}).ok,true);
  await assert.rejects(chats.contact(scope,{botId:f.b.bot.id,message:'MUST_NOT_PUBLISH'}));
 }finally{chats.close();await automation?.close();await f.close();}
});
test('lost Master relay receipt is reconciled from the real transcript without sending twice; forged sender and stale admission denied',async()=>{
 const f=await setup(),chats=new PrivateConversations(f.upstream,f.store,f.coordinator,()=>{});
 try{
  const scope=await admission(f,f.master.botId),send=f.upstream.sendOwnerAgentRelay.bind(f.upstream);let sends=0;
  f.upstream.sendOwnerAgentRelay=async(...args:any[])=>{sends++;await send(...args);throw new KTeamError('upstream_operation_unknown',503);};
  const input={botId:f.b.bot.id,message:'只允许真实投递一次',wait:false};await assert.rejects(chats.contact(scope,input),/upstream_operation_unknown/);
  const receipt=JSON.parse(await chats.contact(scope,input));assert.equal(receipt.sent,true);assert.equal(sends,1);assert.equal((await f.upstream.messages(receipt.roomId,0,100)).messages.length,1);
  const room=await f.upstream.membership(f.roomId),body={logicalAgentId:f.master.botId,sourceRoomId:f.master.roomId,admission:scope.admission,text:'MUST_NOT_PUBLISH',idempotencyKey:id(),expectedRoomRevision:room.room.revision};
  await assert.rejects(send(f.roomId,{...body,logicalAgentId:f.a.bot.id}));await assert.rejects(send(f.roomId,{...body,admission:{...scope.admission,epoch:999}}));await assert.rejects(send(f.roomId,{...body,requestSource:'user'}));
  assert.doesNotMatch(JSON.stringify((await f.upstream.messages(f.roomId,0,100)).messages),/MUST_NOT_PUBLISH/);
 }finally{chats.close();await f.close();}
});

test('Master group work uses reserved collaboration capacity, and pausing its source fences further delivery',async()=>{
 const f=await setup(),chats=new PrivateConversations(f.upstream,f.store,f.coordinator,()=>{});
 try{
  const scope=await admission(f,f.master.botId),tool=chats.tools(scope).find(t=>t.definition.name==='send_group_message')!;
  const receipt=JSON.parse(await tool.execute({roomId:f.roomId,message:'明确的群通知'},id()));
  const claimed=f.store.claim([],true);assert.equal(claimed.id,receipt.jobId);
  f.store.pause(f.master.roomId);await assert.rejects(chats.sourceContext(claimed),/assistant_scope_required/);await assert.rejects(tool.execute({roomId:f.roomId,message:'MUST_NOT_PUBLISH'},id()),/assistant_scope_required/);
  assert.doesNotMatch(JSON.stringify((await f.upstream.messages(f.roomId,0,100)).messages),/MUST_NOT_PUBLISH/);
 }finally{chats.close();await f.close();}
});

test('the actual Master automation turn exposes cross-room tools and waits for a separately executed Bot reply',async()=>{
 const f=await setup();let automation:TeamAutomation|undefined,masterCalls=0,targetCalls=0;
 try{
  automation=new TeamAutomation(f.upstream,f.store,1,async input=>{
   await input.onRequest?.();const prompt=JSON.parse(input.prompt);
   if(prompt.team.roomId===f.master.roomId){masterCalls++;assert.match(input.system,/Master Bot/);assert.ok(input.tools!.some(t=>t.definition.name==='send_group_message'));const contact=input.tools!.find(t=>t.definition.name==='contact_bot')!;const reply=JSON.parse(await contact.execute({botId:f.b.bot.id,message:'请独立核实本条指派',wait:true},id()));assert.equal(reply.completed,true);assert.equal(reply.text,'独立核实完成');return {text:'CTO 已返回独立核实结果',model:'fixture-model',fingerprint:'frozen',usage:{inputTokens:1,outputTokens:1}};}
   targetCalls++;return {text:'独立核实完成',model:'fixture-model',fingerprint:'frozen',usage:{inputTokens:1,outputTokens:1}};
  },f.coordinator);
  const origin=(await f.upstream.sendMessage(f.master.roomId,{text:'请让CTO核实本条事项',kind:'text',threadId:'master',responsePolicy:'none',contextScope:{kind:'room_only'},idempotencyKey:id()})).message;
  f.store.enqueue('actual-master-turn',f.master.roomId,origin.messageId);await automation.tick();assert.equal(f.store.job('actual-master-turn').state,'delivered',JSON.stringify(f.store.job('actual-master-turn')));assert.equal(masterCalls,1);assert.equal(targetCalls,1);assert.match(JSON.stringify((await f.upstream.messages(f.master.roomId,0,100)).messages),/CTO 已返回独立核实结果/);
 }finally{await automation?.close();await f.close();}
});

test('a direct Bot resolves an owned peer by name, delivers with its own identity and posts only to joined groups',async()=>{
 const f=await setup();let automation:TeamAutomation|undefined;
 const chats=new PrivateConversations(f.upstream,f.store,f.coordinator,()=>{void automation?.tick();});
 try{
  automation=new TeamAutomation(f.upstream,f.store,1,async input=>{await input.onRequest?.();return {text:'收到交接',model:'fixture-model',fingerprint:'frozen',usage:{inputTokens:1,outputTokens:1}};},f.coordinator);
  const scope=await admission(f,f.a.bot.id,'analyst-direct',f.a.roomId),reader=new PeerExchanges(f.upstream,f.store);
  const workerId='unrelated-project-agent';
  await f.upstream.createBot({id:workerId,name:'CTO · KTeam 另一个项目',runtimeType:'xiaok',runtimeSource:'desktop-agent-runtime',provisioning:{operationId:'conversation-project:test:1',roleKey:'worker-1'}});
  f.store.bind({...f.store.binding(f.b.bot.id)!,botId:workerId});
  await assert.rejects(chats.contact(scope,{botId:workerId,message:'不可投递'}),/agent_not_found/);
  const recipient=await chats.contact(scope,{botId:'CTO',message:'请核对摘要',wait:true});
  const receipt=JSON.parse(recipient);assert.equal(receipt.completed,true);assert.equal(receipt.fromBotId,f.b.bot.id);
  const rows=(await f.upstream.messages(receipt.roomId,0,100)).messages;
  assert.equal(rows[0].sender.logicalAgentId,f.a.bot.id);assert.equal(rows[1].sender.logicalAgentId,f.b.bot.id);
  assert.equal((await f.upstream.membership(f.a.roomId)).members.some((m:any)=>m.subject?.logicalAgentId===f.b.bot.id),false);
  assert.equal((await reader.list(scope.roomId,{originIds:[scope.originId]})).exchanges[0]?.sentTo?.botId,f.b.bot.id);
  const group=chats.tools(scope).find(t=>t.definition.name==='send_group_message')!;
  const sent=JSON.parse(await group.execute({roomId:'产品团队',message:'已核对摘要'},{}));assert.equal(sent.roomId,f.roomId);
  const again=JSON.parse(await group.execute({roomId:f.roomId,message:'已核对摘要'},{}));assert.equal(again.messageId,sent.messageId);
  const target=(await f.upstream.conversationMessage(f.roomId,sent.messageId)).message;assert.equal(target.sender.logicalAgentId,f.a.bot.id);
  const forbidden=(await f.coordinator.createGroup({title:'另一组',memberAgentIds:[f.b.bot.id],requestId:id()},user)).room.roomId;
  for(const roomId of [forbidden,'另一组'])await assert.rejects(group.execute({roomId,message:'不可投递'},{}),/bot_not_group_member/);
  assert.equal((await f.upstream.messages(forbidden,0,100)).messages.length,0);
  const removed=f.broker.room.updateRoomMembers({roomId:f.roomId,removeAgentIds:[f.a.bot.id]},{sessionId:'fixture',requestSource:'user',actor:{kind:'user',userId:'user.local'},issuedAt:new Date().toISOString()});
  assert.equal(removed.ok,true);await assert.rejects(group.execute({roomId:f.roomId,message:'退出后的消息'},{}),/bot_not_group_member/);
  assert.ok(!(await f.upstream.messages(f.roomId,0,100)).messages.some((m:any)=>m.text==='退出后的消息'));
  await f.coordinator.createMember({name:'CTO · KTeam 第二位',modelId:'fixture',requestId:id()},user);
  await assert.rejects(chats.contact(scope,{botId:'CTO',message:'不能猜收件人'}),/bot_name_ambiguous/);
  assert.equal((await f.upstream.messages(receipt.roomId,0,100)).messages.length,2);
  const collab=new CollaborationService(f.upstream,f.store),selected=agentAddress(f.b.bot.id);
  const envelope={aimp:'1.0',id:id(),room_id:f.a.roomId,thread_id:'qa',from:LOCAL_HUMAN,to:[],mentions:[selected],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:'把摘要发给 @CTO'};
  const mention=await collab.send(envelope);
  assert.deepEqual((await f.upstream.conversationMessage(f.a.roomId,String(mention.messageId))).message.sourceRef.envelope.mentions,[selected]);
  await assert.rejects(collab.send({...envelope,id:id(),room_id:forbidden,mentions:[agentAddress(f.a.bot.id)]}),/recipient_not_member/);
 }finally{chats.close();await automation?.close();await f.close();}
});
