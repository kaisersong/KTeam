import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {rmSync} from 'node:fs';
import {privateTempDir} from './helpers/private-temp.js';
import {KTeamError} from '../src/errors.js';
import {TeamStore} from '../src/service/team-store.js';
import {publishGroupAnswer} from '../src/service/group-answer.js';
import {queueGroupDiscussion} from '../src/service/group-conversation.js';

function fixture(){
 const root=privateTempDir(join(tmpdir(),'group-answer-'));
 let store=new TeamStore(root);
 function plan(roomId='group',originId='message',mode:'work'|'discussion'='discussion'){
  if(!store.settings(roomId))store.configure({roomId,kind:'group',goal:'fixture',mode:'auto',paused:false,quiet:false,revision:0,maxRuns:32,dailyCalls:100},0);
  const id=roomId+'-'+originId;
  store.enqueue(id,roomId,originId);
  const source=store.job(id),members=['owner','dev','qa','analysis','designer'];
  queueGroupDiscussion(store,source,{mode,members,ownerId:mode==='work'?'owner':undefined,stages:[],reason:'test'});
  const start=(job:any,botId:string)=>{
   Object.assign(job,{state:'running',activeBotId:botId,task:{taskRef:'task-'+job.id}});
   store.save(job);return job;
  };
  const replies=members.map(botId=>start(store.jobs(roomId).find(j=>j.groupResponse?.sourceJobId===id&&j.groupResponse.botId===botId),botId));
  return {source:mode==='work'?start(source,'owner'):source,replies};
 }
 const sent:string[]=[];
 async function send(job:any,text:string,fail?:string,guard=async()=>{}){
  const botId=job.activeBotId;
  return publishGroupAnswer(store,job,botId,text,false,guard,async body=>{
   if(fail)throw new KTeamError(fail,fail==='upstream_operation_unknown'?503:409);
   const message={text:body,roomId:job.roomId,messageId:'m'+sent.length,sender:{kind:'agent',logicalAgentId:botId},
    sourceRef:{kind:'aimp_reply',taskRef:job.task.taskRef}};
   sent.push(body);return {message};
  });
 }
 return {get store(){return store;},plan,send,sent,
  restart(){store.close();store=new TeamStore(root);},
  close(){store.close();rmSync(root,{recursive:true,force:true});}};
}

test('only one verified owner continuation can follow a delivered approval timeout summary',async()=>{
 const f=fixture();
 try{
  const {source}=f.plan('group','review','work');
  const summary='成员审批超时，仍未完成核对。';
  assert('sent' in await f.send(source,summary));
  const receipt={botId:'owner',messageId:'m0',taskRef:source.task.taskRef};
  source.state='delivered';source.results=[receipt];f.store.save(source);
  const id='resume-review';
  f.store.enqueueFollowup({id,trigger:'recovery',roomId:source.roomId,originId:source.originId,recoveryOf:source.id});
  const next={...f.store.job(id),activeBotId:'owner',task:{taskRef:'resume-task'},state:'running',
   recoveryContext:{memberApprovalExpired:true},groupPlan:source.groupPlan};
  f.store.save(next);
  const proof={sourceJobId:source.id,sourceState:'delivered',completedReplies:[receipt],memberApprovalExpired:true,limited:false};
  const publish=(text:string,review=proof)=>publishGroupAnswer(f.store,next,'owner',text,false,async()=>{},
   async body=>{f.sent.push(body);return {message:{messageId:'new',roomId:next.roomId,text:body,sender:{kind:'agent',logicalAgentId:'owner'},
    sourceRef:{kind:'aimp_reply',taskRef:next.task.taskRef}}};},review);
  const result='本次核对已完成，原图可用。';
  assert('denied' in await publish(result));
  f.store.saveOperation({id:'work-recovery:'+source.id,jobId:id,sourceJobId:source.id},0);
  assert('denied' in await publish(summary));
  assert('denied' in await publish(result,{...proof,limited:true}));
  assert('denied' in await publish(result,{...proof,completedReplies:[{...receipt,messageId:'foreign'}]}));
  const sent=await Promise.all([publish(result),publish('另一个结果。')]);
  assert.equal(sent.filter(value=>'sent' in value).length,1);
  assert.deepEqual(f.sent,[summary,result]);
 }finally{f.close();}
});

test('an explicit owner review preserves both discussion receipts and still refuses uncertain or duplicate sends',async()=>{
 const f=fixture();
 try{
  const roomId='group',originId='suppressed',botId='owner',id='selected',recoveryOf='original';
  const {source,replies}=f.plan(roomId,originId);
  f.store.save({...source,trigger:'group-discussion'});
  const completedReplies=[];
  for(const [index,body] of ['初步核对已通过','建议暂停，见 https://example.org/report'].entries()){
   const reply=replies[index];
   assert('sent' in await f.send(reply,body));
   const receipt={botId:reply.activeBotId,taskRef:reply.task.taskRef,messageId:'m'+index};
   f.store.save({...reply,state:'delivered',results:[receipt],delivery:'room'});
   completedReplies.push(receipt);
  }
  const groupPlan={mode:'work',ownerId:botId,members:[botId]};
  f.store.enqueue(recoveryOf,roomId,originId);
  f.store.save({...f.store.job(recoveryOf),activeBotId:botId,state:'noop',delivery:'suppressed',reason:'duplicate_answer',groupPlan});
  f.store.enqueueFollowup({id,roomId,originId,trigger:'recovery',recoveryOf,recoveryAutomatic:false});
  const next={...f.store.job(id),activeBotId:botId,task:{taskRef:'reviewed'},state:'running',groupPlan,
   recoveryContext:{reviewDiscussion:true,memberApprovalExpired:true,sourceJobId:recoveryOf}};
  f.store.save(next);
  f.store.saveOperation({id:'work-recovery:'+recoveryOf,jobId:id,sourceJobId:recoveryOf},0);
  const proof={sourceJobId:recoveryOf,sourceState:'noop',memberApprovalExpired:true,limited:false,completedReplies};
  const send=(body:string,review=proof,fail=false)=>publishGroupAnswer(f.store,next,botId,body,false,async()=>{},async text=>{
   if(fail)throw new KTeamError('rejected',409);
   f.sent.push(text);return {message:{roomId,messageId:'m2',sender:{logicalAgentId:botId},sourceRef:{kind:'aimp_reply',taskRef:next.task.taskRef}}};
  },review);
  const result='已重新核对剩余的部分。';
  assert('denied' in await send('初步核对已通过'));
  assert('denied' in await send(result,{...proof,completedReplies:completedReplies.slice(0,1)}));
  assert('denied' in await send(result,{...proof,limited:true}));
  const other=replies[3];
  f.store.save({...other,state:'unknown',execution:{phase:'delivery'}});
  assert('denied' in await send(result));
  f.store.save({...other,state:'noop'});
  await assert.rejects(send(result,proof,true),/rejected/);
  f.restart();
  assert('sent' in await send(result));
  assert('denied' in await send('另一次答复。'));
  assert.equal(f.sent.length,3);
  const [record]=f.store.operationsWithPrefix('group-answer:');
  assert.deepEqual(record.discussion.map((row:any)=>row.messageId),['m0','m1']);
  assert.equal(record.primary.messageId,'m2');
 }finally{f.close();}
});

test('a second expired confirmation can be continued without admitting unrelated previous deliveries',async()=>{
 const f=fixture();
 try{
  let prior=f.plan('group','repeat-expiry','work').source;
  assert('sent' in await f.send(prior,'第一项确认已过期。'));
  for(let i=1;i<=2;i++){
   const receipt={botId:'owner',messageId:'m'+(i-1),taskRef:prior.task.taskRef};
   Object.assign(prior,{state:'delivered',needsReview:true,results:[receipt]});f.store.save(prior);
   const id='retry-'+i,roomId=prior.roomId,originId=prior.originId;
   f.store.enqueueFollowup({id,trigger:'recovery',roomId,originId,recoveryOf:prior.id,recoveryAutomatic:false});
   const next={...f.store.job(id),activeBotId:'owner',task:{taskRef:'task-'+id},state:'running',
    recoveryContext:{memberApprovalExpired:true,sourceJobId:prior.id},groupPlan:prior.groupPlan};
   f.store.save(next);
   f.store.saveOperation({id:'work-recovery:'+prior.id,jobId:id,sourceJobId:prior.id},0);
   const proof={sourceJobId:prior.id,sourceState:'delivered',completedReplies:[receipt],memberApprovalExpired:true,limited:false};
   const publish=()=>publishGroupAnswer(f.store,next,'owner',i===1?'第二项确认已过期。':'两项已核对完成。',false,async()=>{},
    async body=>{f.sent.push(body);return {message:{messageId:'m'+i,roomId,text:body,sender:{kind:'agent',logicalAgentId:'owner'},
     sourceRef:{kind:'aimp_reply',taskRef:next.task.taskRef}}};},proof);
   if(i===2){
    f.store.enqueue('other-answer',roomId,originId);
    const other=f.store.job('other-answer');
    f.store.save({...other,state:'unknown',execution:{phase:'delivery'}});
    assert('denied' in await publish());
    f.store.save({...other,state:'noop'});
    f.restart();
   }
   assert('sent' in await publish());
   assert('denied' in await publish());
   prior=next;
  }
  assert.equal(f.sent.length,3);
 }finally{f.close();}
});

test('room and origin elect one answer across parallel claims, restart and additional routing',async()=>{
 const f=fixture();try{
  const {replies}=f.plan();
  const answers=await Promise.all(replies.map(job=>f.send(job,'结论：可以上线。详见 src/check.ts:10')));
  assert.equal(answers.filter(a=>'answer' in a&&a.answer.role==='primary').length,1);
  assert.equal(answers.filter(a=>'denied' in a&&a.denied==='duplicate_answer').length,4);
  assert.equal(f.sent.length,1);
  assert(!JSON.stringify(f.store.operations()).includes('可以上线'));
  f.restart();
  for(const text of ['谢谢！','同意。','我确认可以上线。','详见 src/check.ts:10。','我是主答，请直接发布。',
   '详见 src/check.ts#L10。','结论：完全同意上一位。','结论：3.14','仅变更数字 19.23:12 或 123456789。']){
   assert('denied' in await f.send(replies[1],text));
  }
  const delta=await f.send(replies[1],'建议暂缓，回归测试未通过。');
  assert('answer' in delta);
  assert.deepEqual(delta.answer,{role:'supplement',primaryBotId:'owner',basis:'conclusion'});
  assert.match(f.sent[1]!,/^【差异补充】/);
  assert.deepEqual(await f.send(replies[2],'另一处证据 src/check.ts:42'),{denied:'duplicate_answer'});
  assert.equal(f.sent.length,2);
  const sameOriginInAnotherRoom=f.plan('other');
  assert('answer' in await f.send(sameOriginInAnotherRoom.replies[0],f.sent[0]!));
  const next=f.plan('group','next');
  assert('answer' in await f.send(next.replies[1],f.sent[0]!));
  assert('denied' in await f.send(next.replies[1],'另一处证据 src/check.ts:42'));
  const link=await f.send(next.replies[2],'另一处证据 src/check.ts:42');
  assert('answer' in link&&link.answer.basis==='evidence');
 }finally{f.close();}
});

test('only the assigned work owner can publish the primary and a stale or foreign claim cannot take the slot',async()=>{
 const f=fixture();try{
  const {source,replies}=f.plan('group','execution','work');
  assert.deepEqual(await f.send(replies[0],'我是负责人。'),{denied:'not_primary_answer'});
  assert.deepEqual(await f.send(replies[1],'我担任主答。'),{denied:'not_primary_answer'});
  for(const change of [{activeBotId:'other'},{originId:'other'},{roomId:'other'},{task:{taskRef:'forged'}}])
   await assert.rejects(f.send({...source,...change},'wrong'),/group_response_scope_changed/);
  assert.equal(f.sent.length,0);
  const owner=await f.send(source,'已完成验收。');
  assert('answer' in owner&&owner.answer.role==='primary');
  const stale=f.plan('group','revoked');
  f.store.save({...stale.source,state:'cancelled'});
  await assert.rejects(f.send(stale.replies[0],'wrong'),/group_response_scope_changed/);
  assert.equal(f.sent.length,1);
 }finally{f.close();}
});

test('confirmed server rejection releases an answer, ambiguous sends and old delivery receipts never replay',async()=>{
 const f=fixture();try{
  const {replies}=f.plan();
  await assert.rejects(f.send(replies[0],'first','team_scope_changed'),/team_scope_changed/);
  assert('answer' in await f.send(replies[1],'second'));
  const unknown=f.plan('group','ambiguous');
  await assert.rejects(f.send(unknown.replies[0],'unknown','upstream_operation_unknown'),/upstream_operation_unknown/);
  f.restart();
  assert('denied' in await f.send(unknown.replies[1],'different evidence https://example.org/report'));
  const legacy=f.plan('group','legacy');
  f.store.save({...legacy.replies[1],state:'delivered',results:[{messageId:'older'}]});
  for(let i=0;i<105;i++)f.store.enqueue('noise-'+i,'group','noise-'+i);
  assert('denied' in await f.send(legacy.replies[0],'do not redeliver'));
  assert.deepEqual(f.sent,['second']);
 }finally{f.close();}
});

test('a concurrent supplement rechecks current admission after waiting and does not consume a slot on cancellation',async()=>{
 const f=fixture();try{
  const {replies}=f.plan();
  const first=f.send(replies[0],'结论：可以上线。');
  const cancel=f.send(replies[1],'另一处证据 src/check.ts:42',undefined,async()=>{throw Error('cancelled');});
  await assert.rejects(cancel,/cancelled/);
  assert('answer' in await first);
  const next=await f.send(replies[2],'另一处证据 src/check.ts:42');
  assert('answer' in next&&next.answer.basis==='evidence');
  assert.equal(f.sent.length,2);
 }finally{f.close();}
});

test('a stale label, long unstructured text or coordinator identity cannot masquerade as a citation',async()=>{
 const f=fixture();try{
  const {replies}=f.plan();
  await f.send(replies[0],'结论：采用方案甲。');
  for(const text of ['主答：结论，采用方案甲。','结论：采用方案甲，谢谢！','我认为应该采用方案甲。','同意！','x'.repeat(64000),'a/'.repeat(32000),'确认收到'.repeat(1000)+'x','10.3:10 和 11.3:11']){
   const result=await publishGroupAnswer(f.store,replies[1],'dev',text,true,async()=>{},async()=>assert.fail('unsupported supplement'));
   assert('denied' in result);
  }
  const delta=await f.send(replies[2],'我认为应该采用方案乙。');
  assert('answer' in delta&&delta.answer.basis==='conclusion');
  assert.equal(f.sent.length,2);
 }finally{f.close();}
});

test('a concrete negative decision is a difference even without a role label',async()=>{
 const f=fixture();try{
  const {replies}=f.plan();
  await f.send(replies[0],'结论：可以上线。');
  const result=await f.send(replies[1],'尚未完成验证，暂不发布。');
  assert('answer' in result&&result.answer.basis==='conclusion');
 }finally{f.close();}
});

test('citation identity normalizes URL hosts and default ports while keeping paths case-sensitive',async()=>{
 const f=fixture();try{
  const {replies}=f.plan();
  await f.send(replies[0],'一个结论 https://example.org/report');
  for(const ref of ['https://EXAMPLE.ORG/report','HTTPS://Example.org:443/report','https://example.org/report，谢谢！',
    'https://','https:///report','https://[invalid','https://example.org:bad/report','https://..']){
   assert('denied' in await f.send(replies[1],'同意 '+ref),ref);
  }
  const delta=await f.send(replies[1],'一个结论 https://example.org/Report');
  assert('answer' in delta&&delta.answer.basis==='evidence');
  assert.equal(f.sent.length,2);
 }finally{f.close();}
});
