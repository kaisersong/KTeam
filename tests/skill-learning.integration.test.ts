import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join,resolve} from 'node:path';
import {mkdirSync,existsSync,readFileSync,writeFileSync,statSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {realUpstreams} from './helpers/real-upstreams.js';
import {TeamStore} from '../src/service/team-store.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {TeamAutomation} from '../src/service/automation.js';
import {saveBotProfile} from '../src/service/bot-profile.js';
import {WorkNotifications,saveNotificationPreferences} from '../src/service/work-notifications.js';
import {Routines} from '../src/service/routines.js';
import {SkillLearning} from '../src/service/skill-learning.js';
import {BotCapabilities} from '../src/service/bot-capabilities.js';
import {CollaborationService,LOCAL_HUMAN} from '../src/service/collaboration.js';
import {skillBindingRoot,sharedLearningRoot} from '../src/runtime/skill-library.js';
import {initConfig} from '../src/service/config.js';
import {startHost} from '../src/service/server.js';
import {hostRequest} from '../src/service/client.js';
import {createDesktopAPI,dispatchDesktop} from '../desktop/semantic-api.js';
const models={catalog:async()=>({defaultModelId:'fixture'}),identity:async()=>({model:'fixture',fingerprint:'fixture'})},method={name:'review-method',description:'合成资料核对方法',body:'先核对原始来源，再列出缺口与待确认项。以实际证据判断交付。'};
async function setup(hold=false,scheduled=false,interactive=false){const f=await realUpstreams(),root=join(f.root,'host'),config=join(f.root,'config'),workspace=join(f.root,'workspace'),previous=process.env.KTEAM_MODEL_CONFIG_DIR;mkdirSync(root,{mode:0o700});mkdirSync(config);mkdirSync(workspace);process.env.KTEAM_MODEL_CONFIG_DIR=config;process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');const store=new TeamStore(root),coordinator=new TeamCoordinator(f.upstream,store,1,models);let automation:TeamAutomation|undefined,release!:()=>void;const gate=new Promise<void>(resolve=>release=resolve);try{const a=await coordinator.createMember({name:'方法员',modelId:'fixture',requestId:'learning-a'},{requestSource:'user'}),b=await coordinator.createMember({name:'另一成员',modelId:'fixture',requestId:'learning-b'},{requestSource:'user'});await saveBotProfile(f.upstream,store,{botId:a.bot.id,expectedRevision:0,description:'核对合成资料',instructions:'使用虚构内容',workspace,participation:'auto',followup:false});if(interactive)await new BotCapabilities(f.upstream,store).validateCommand(a.roomId,'/复盘 查找重复催办');const origin=await new CollaborationService(f.upstream).send({aimp:'1.0',id:'msg_99999999999999999999999999999999',room_id:a.roomId,thread_id:'learning',from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:interactive?'/复盘 查找重复催办':'请核对合成材料并提出可复用的方法候选。'});let jobId='learning-root',originId=String(origin.messageId),reviewGroup:string|undefined;
if(scheduled||interactive){
 reviewGroup=(await coordinator.createGroup({title:'合成协作群',memberAgentIds:[b.bot.id],requestId:'learning-review-group'},{requestSource:'user'})).room.roomId;
 for(const [index,roomId] of [b.roomId,reviewGroup].entries()){
  await new CollaborationService(f.upstream).send({aimp:'1.0',id:'msg_'+String(index+1).repeat(32),room_id:roomId,thread_id:'learning-review',from:LOCAL_HUMAN,to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body:'合成记录：重复催办，缺少接收回执。'});
 }
}
if(scheduled){
 const now=Date.now(),at=now+1000;
 let clock=now;
 const routines=new Routines(f.upstream,store,()=>clock);
 const reviewInput={roomId:a.roomId,botId:a.bot.id,expectedRevision:0,requestId:'learning-routine',conversationReview:true,name:'日常复盘',prompt:'用合成记录提出一个方法候选',schedule:{kind:'once',at},timeZone:'Asia/Shanghai',maxRuns:1,enabled:true,overlap:'skip'};
 await assert.rejects(routines.save({...reviewInput,roomId:reviewGroup,botId:b.bot.id}),/routine_review_private_required/);
 await routines.save(reviewInput);
 clock=at;
 await routines.wake();
 const [job]=store.jobs(a.roomId);
 jobId=job.id;
 originId=job.originId;
}else store.enqueue(jobId,a.roomId,originId);let proposal:any,calls=0;automation=new TeamAutomation(f.upstream,store,1,async input=>{await input.onRequest?.();calls++;
if(scheduled||interactive){
 const {evidence,request}=JSON.parse(input.prompt);
 if(interactive)assert.equal(request,'查找重复催办');
 assert.ok(evidence.rooms.some((room:any)=>room.id===b.roomId&&room.messages.some((message:any)=>message.text.includes('重复催办'))));
 assert.equal(evidence.roomCounts.scanned,evidence.rooms.length);
 assert.equal(evidence.roomCounts.withMessages,2);
 assert.equal(evidence.messageCounts.included,2);
 assert.equal(evidence.messageCounts.truncated,0);
 assert.equal(evidence.rooms.find((room:any)=>room.id===b.roomId).runtimeSnapshot.runtimeKind,'xiaok-hosted');
 assert.equal(evidence.rooms.find((room:any)=>room.id===b.roomId).runtimeSnapshot.enabledRoutineCount,0);
 assert.ok(evidence.rooms.some((room:any)=>room.id===reviewGroup&&room.messages.some((message:any)=>message.text.includes('接收回执'))));
 assert.deepEqual(input.tools?.map(tool=>tool.definition.name),['propose_skill','read_skill_candidates']);
}
const tool=input.tools?.find(tool=>tool.definition.name==='propose_skill');assert.ok(tool);const receipt=await tool.execute(method,{});
assert.equal(typeof receipt,'string');
proposal=JSON.parse(receipt);
assert.equal(proposal.status,'proposed');
const retry=JSON.parse(await tool.execute(method,{}));
assert.equal(retry.reused,true);
assert.equal(retry.candidateId,proposal.candidateId);
const revised=JSON.parse(await tool.execute({...method,body:'工具重试改写了正文。'},{}));
assert.equal(revised.existingDraftKept,true);
assert.equal(revised.candidateId,proposal.candidateId);
const lookup=input.tools?.find(tool=>tool.definition.name==='read_skill_candidates');
assert.ok(lookup);
const read=JSON.parse(await lookup.execute({names:[method.name]},{}));
assert.equal(read.candidates[0].status,'proposed');
assert.equal(read.candidates[0].body,method.body);
assert.equal(read.candidates[0].canSave,false);
assert.deepEqual(read.installed,[]);
assert.ok(Number.isFinite(Date.parse(read.observedAt)));
if(hold)await gate;return {text:'合成材料已核对，方法候选已提出，等待本人审阅。',model:'fixture',fingerprint:'fixture',usage:{inputTokens:10,outputTokens:5}};},coordinator);const running=automation.tick(),until=Date.now()+10000;while(!proposal&&Date.now()<until)await new Promise(r=>setTimeout(r,10));assert.ok(proposal);if(!hold)await running;const source={botId:a.bot.id,roomId:a.roomId,jobId,originId},learning=new SkillLearning(f.upstream,store),scope={root,botId:a.bot.id,roomId:a.roomId};return {...f,root,store,coordinator,a,b,reviewGroup,source,scope,learning,proposal,running,release,calls:()=>calls,async end(){release();await automation?.close();await running.catch(()=>{});try{store.close();}catch{}if(previous===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=previous;await f.close();}};}catch(error){release();await automation?.close();try{store.close();}catch{}if(previous===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=previous;await f.close();throw error;}}
const saveInput=(f:any,item:any,edit={})=>({botId:f.a.bot.id,roomId:f.a.roomId,id:item.id,expectedRevision:item.revision,expectedSourceVersion:item.source.version,...item.method,...edit});
const undoInput=(f:any,item:any)=>({botId:f.a.bot.id,roomId:f.a.roomId,id:item.id,expectedRevision:item.revision});
test('an actual work method remains a draft until a verified reply; user review installs the original Skill and can undo only that file',async()=>{const f=await setup(true);try{let view=await f.learning.list(f.a.bot.id,f.a.roomId),item=view.items[0]!;assert.equal(item.canSave,false);await assert.rejects(f.learning.save(saveInput(f,item)),/skill_learning_source_pending/);assert.equal(existsSync(join(skillBindingRoot(f.scope),'skills/review-method.md')),false);f.release();await f.running;view=await f.learning.list(f.a.bot.id,f.a.roomId);item=view.items[0]!;assert.equal(item.canSave,true);assert.equal(item.source!.state,'delivered');const input=saveInput(f,item,{name:'reviewed-method',body:'本人审阅后修订：先核对证据，再报告未完成项。'}),saved=await f.learning.save(input),path=join(skillBindingRoot(f.scope),'skills/reviewed-method.md');assert.equal(saved.status,'saved');assert.match(readFileSync(path,'utf8'),/本人审阅后修订/);const capabilities=new BotCapabilities(f.upstream,f.store),skills=await capabilities.view(f.a.bot.id,f.a.roomId);assert.ok(skills.skills.some((skill:any)=>skill.name==='reviewed-method'&&skill.source==='room'));assert.ok(!(await capabilities.view(f.b.bot.id,f.b.roomId)).skills.some((skill:any)=>skill.name==='reviewed-method'));assert.equal((await f.learning.save(input)).reused,true);view=await f.learning.list(f.a.bot.id,f.a.roomId);await f.learning.undo(undoInput(f,view.items[0]));assert.equal(existsSync(path),false);assert.equal((await f.learning.undo(undoInput(f,view.items[0]))).reused,true);assert.equal(f.calls(),1);}finally{await f.end();}});
test('concurrent and lost save receipts never install twice, while source changes and name collisions cannot overwrite files',async()=>{const f=await setup();try{const item=(await f.learning.list(f.a.bot.id,f.a.roomId)).items[0]!,input=saveInput(f,item),results=await Promise.all([f.learning.save(input),f.learning.save(input)]);assert.equal(results.filter(result=>result.reused).length,1);const path=join(skillBindingRoot(f.scope),'skills/review-method.md'),before=statSync(path).mtimeMs;await f.learning.save(input);assert.equal(statSync(path).mtimeMs,before);const another={...method,name:'another-method',body:'核对'.repeat(6000)};await f.learning.propose(f.source,another,async()=>{});let next=(await f.learning.list(f.a.bot.id,f.a.roomId)).items.find(item=>item.method.name===another.name)!;await assert.rejects(f.learning.save(saveInput(f,next,{name:method.name})),/skill_learning_name_exists/);const saveOperation=f.store.saveOperation.bind(f.store);let lose=true;f.store.saveOperation=(value:any,revision:number)=>{if(lose&&value.id===next.id&&value.status==='saved'){lose=false;throw Error('synthetic_lost_receipt');}return saveOperation(value,revision);};await assert.rejects(f.learning.save(saveInput(f,next)),/synthetic_lost_receipt/);assert.equal((await f.learning.save(saveInput(f,next))).reused,true);assert.equal(readFileSync(path,'utf8').includes(method.body),true);const request=f.upstream.aimp.bind(f.upstream);let taskReads=0;f.upstream.aimp=async(room:string,command:string,input?:unknown)=>{if(command==='tasks'&&!input)taskReads++;return request(room,command,input);};await f.learning.list(f.a.bot.id,f.a.roomId);assert.equal(taskReads,1,'one listing shares the original task projection, rather than rereading it for every candidate');}finally{await f.end();}});
test('a changed method file or duplicate origin is preserved; a lost undo receipt is reconciled from real file absence',async()=>{const f=await setup();try{let item=(await f.learning.list(f.a.bot.id,f.a.roomId)).items[0]!;await f.learning.save(saveInput(f,item));item=(await f.learning.list(f.a.bot.id,f.a.roomId)).items[0]!;const path=join(skillBindingRoot(f.scope),'skills/review-method.md'),original=readFileSync(path,'utf8');writeFileSync(path,original+'\n本人新增内容');await assert.rejects(f.learning.undo(undoInput(f,item)),/skill_learning_file_changed/);assert.match(readFileSync(path,'utf8'),/本人新增内容/);writeFileSync(path,original);const duplicate=join(path,'../duplicate.md');writeFileSync(duplicate,original);await assert.rejects(f.learning.undo(undoInput(f,item)),/skill_learning_file_changed/);assert.equal(existsSync(duplicate),true);const {unlinkSync}=await import('node:fs');unlinkSync(duplicate);const saveOperation=f.store.saveOperation.bind(f.store);let lose=true;f.store.saveOperation=(value:any,revision:number)=>{if(lose&&value.id===item.id&&value.status==='undone'){lose=false;throw Error('synthetic_undo_receipt_lost');}return saveOperation(value,revision);};await assert.rejects(f.learning.undo(undoInput(f,item)),/synthetic_undo_receipt_lost/);assert.equal(existsSync(path),false);assert.equal((await f.learning.list(f.a.bot.id,f.a.roomId)).items[0]!.status,'undone');assert.equal((await f.learning.undo(undoInput(f,item))).reused,true);}finally{await f.end();}});
test('an interrupted-install marker is reconciled only from actual file absence; no model, file write or automatic retry occurs',async()=>{const f=await setup();try{const item=(await f.learning.list(f.a.bot.id,f.a.roomId)).items[0]!,op=f.store.operation(item.id),raw='---\nname: '+method.name+'\ndescription: '+JSON.stringify(method.description)+'\n---\n'+method.body+'\n';f.store.saveOperation({...op,status:'applying',action:'save',reviewed:method,fileSha256:createHash('sha256').update(raw).digest('hex')},op.revision);const view=await new SkillLearning(f.upstream,f.store).list(f.a.bot.id,f.a.roomId);assert.equal(view.items[0]!.status,'not_saved');assert.equal(existsSync(join(skillBindingRoot(f.scope),'skills/review-method.md')),false);assert.equal(f.calls(),1);await f.learning.save(saveInput(f,view.items[0]));assert.equal(existsSync(join(skillBindingRoot(f.scope),'skills/review-method.md')),true);}finally{await f.end();}});
test('invalid or forged proposals, stale reviewed sources and another Bot/Room cannot save or dismiss the candidate',async()=>{const f=await setup();try{const item=(await f.learning.list(f.a.bot.id,f.a.roomId)).items[0]!;await assert.rejects(f.learning.save({...saveInput(f,item),path:'/secret'}),/unknown_field/);await assert.rejects(f.learning.save(saveInput(f,item,{name:'../outside'})),/skill_learning_input_invalid/);await assert.rejects(f.learning.dismiss({...undoInput(f,item),botId:f.b.bot.id,roomId:f.b.roomId}),/skill_learning_not_found/);await assert.rejects(f.learning.propose(f.source,{...method,body:'different method'},async()=>{}),/skill_learning_conflict/);await assert.rejects(f.learning.propose(f.source,{...method,name:'unsafe-secret',body:'OPENAI_API_KEY=sk-'+ 'syntheticSecret'.repeat(6)},async()=>{}),/skill_learning_secret/);await f.learning.propose(f.source,{...method,name:'second-method'},async()=>{});await assert.rejects(f.learning.propose(f.source,{...method,name:'third-method'},async()=>{}),/skill_learning_limit/);await saveBotProfile(f.upstream,f.store,{botId:f.a.bot.id,expectedRevision:1,description:'修改职责',instructions:'合成内容',workspace:'',participation:'auto',followup:false});await assert.rejects(f.learning.save(saveInput(f,item)),/skill_learning_source_changed/);assert.equal(existsSync(join(skillBindingRoot(f.scope),'skills/review-method.md')),false);await f.learning.dismiss(undoInput(f,item));assert.equal((await f.learning.list(f.a.bot.id,f.a.roomId)).items.find(row=>row.id===item.id)!.status,'dismissed');}finally{await f.end();}});
test('real host learning controls use the one-argument semantic bridge and deny other authenticated clients and archived Rooms',async()=>{const f=await setup();let host:Awaited<ReturnType<typeof startHost>>|undefined;try{initConfig(f.root,{version:1,brokerUrl:f.upstream.options.brokerUrl,kswarmUrl:f.upstream.options.kswarmUrl});f.store.setState('assistant-proactivity',{enabled:false});host=await startHost({root:f.root,upstream:f.upstream.options});for(const route of ['/v1/skill-learning/save','/v1/skill-learning/undo','/v1/skill-learning/dismiss'])await assert.rejects(hostRequest(f.root,'kteam-companion',route,{requestSource:'user'}),/app_settings_forbidden/);await assert.rejects(hostRequest(f.root,'kteam-companion','/v1/skill-learning?botId='+f.a.bot.id),/app_settings_forbidden/);const api=createDesktopAPI((route,value)=>hostRequest(f.root,'kteam-main',route,value)),view:any=await dispatchDesktop(api,'skillLearning',[{botId:f.a.bot.id,roomId:f.a.roomId}]);assert.equal(view.items[0].canSave,true);assert.equal(f.broker.room.archiveRoom({roomId:f.a.roomId},{sessionId:'archive-learning',requestSource:'user',actor:{kind:'user',userId:'user.local'},issuedAt:new Date().toISOString()}).ok,true);await assert.rejects(f.learning.save(saveInput(f,view.items[0])),/skill_room_denied/);}finally{await host?.close();await f.end();}});

test('scheduled review delivers a skill candidate that only an explicit review saves',async()=>{
 const f=await setup(true,true);
 try{
  const read=async()=>(await f.learning.list(f.a.bot.id,f.a.roomId)).items[0]!;
  const target=join(sharedLearningRoot(f.scope),'skills/review-method.md');
  assert.equal((await read()).canSave,false);
  assert.equal(existsSync(target),false);
  f.release();
  await f.running;
  const item=await read();
  assert.equal(item.canSave,true);
  assert.equal(item.source?.originMessageId,undefined);
  assert.ok(item.source?.resultMessageId);
  assert.equal(existsSync(target),false);
  saveNotificationPreferences(f.store,{expectedRevision:0,enabled:true,completed:true});
  const notifications=new WorkNotifications(f.upstream,f.store,f.coordinator,()=>[],()=>[],job=>new Routines(f.upstream,f.store).guard(job));
  const [notice]= (await notifications.pending()).items;
  assert.ok(notice);
  const claimed=await notifications.claim(notice);
  assert.match(claimed.body!,/新技能候选待审阅/);
  assert.equal((await notifications.locate({id:claimed.id})).navigation.roomId,f.a.roomId);
  assert.equal((await notifications.pending()).items.length,0);
  const routines=new Routines(f.upstream,f.store);
  const [routine]=(await routines.list(f.a.roomId)).items;
  assert.ok(routine);
  await routines.pause({id:routine.id,roomId:f.a.roomId,expectedRevision:routine.revision});
  assert.equal((await read()).canSave,true);
  const input=saveInput(f,item,{destination:'shared'});
  await f.learning.save(input);
  assert.equal((await f.learning.save(input)).reused,true);
  await assert.rejects(f.learning.save({...input,destination:'room'}),/skill_learning_changed/);
  const capabilities=new BotCapabilities(f.upstream,f.store);
  assert.ok((await capabilities.view(f.b.bot.id,f.b.roomId)).skills.some((skill:any)=>skill.name==='review-method'));
  assert.match(readFileSync(target,'utf8'),/先核对原始来源/);
  for(const roomId of [f.b.roomId,f.reviewGroup!]){
   const messages=(await f.upstream.messages(roomId,0,20)).messages as any[];
   assert.ok(messages.every(message=>message.sender.logicalAgentId!==f.a.bot.id));
  }
  await f.learning.undo(undoInput(f,await read()));
  assert.equal(existsSync(target),false);
  assert.ok(!(await capabilities.view(f.b.bot.id,f.b.roomId)).skills.some((skill:any)=>skill.name==='review-method'));
 }finally{await f.end();}
});

test('a custom built-in Bot can run a one-off cross-conversation review from its owner private chat',async()=>{
 const f=await setup(false,false,true);
 try{
  const [item]=(await f.learning.list(f.a.bot.id,f.a.roomId)).items;
  assert.ok(item);
  assert.equal(item.canSave,true);
  assert.equal(item.source?.originMessageId,f.source.originId);
  for(const roomId of [f.b.roomId,f.reviewGroup!]){
   const messages=(await f.upstream.messages(roomId,0,20)).messages as any[];
   assert.ok(messages.every(message=>message.sender.logicalAgentId!==f.a.bot.id));
  }
 }finally{await f.end();}
});
