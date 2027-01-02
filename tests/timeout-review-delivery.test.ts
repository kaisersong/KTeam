import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {privateTempDir} from './helpers/private-temp.js';
import {TeamStore} from '../src/service/team-store.js';
import {priorDiscussion,publishGroupAnswer} from '../src/service/group-answer.js';
import {returnedReports} from '../src/service/generated-attachments.js';
import {captureGeneratedFile} from '../src/runtime/generated-files.js';
import {recordGeneratedFile} from '../src/runtime/generated-file-receipts.js';
import {readRecoveryContext,WorkRecovery} from '../src/service/work-recovery.js';

const hash=(value:string)=>createHash('sha256').update(value).digest('hex');
const roomId='group',originId='request',owner='owner',member='analyst';

/** A routing timeout acknowledged by one member and supplemented by another,
 * followed by a recovery whose owner collected its member's report but whose
 * final reply was suppressed as a duplicate. */
function fixture(){
 const root=privateTempDir(join(tmpdir(),'timeout-review-'));
 mkdirSync(join(root,'store'),{mode:0o700});
 const store=new TeamStore(join(root,'store'));
 const put=(id:string,room:string,origin:string,values:Record<string,unknown>)=>{
  store.enqueue(id,room,origin);
  const job={...store.job(id),...values};store.save(job);return job;
 };
 store.configure({roomId,kind:'group',goal:'fixture',mode:'auto',paused:false,quiet:false,revision:0,maxRuns:32,dailyCalls:100},0);
 const groupPlan={mode:'work',ownerId:owner,members:[owner,member]};
 put('root',roomId,originId,{state:'blocked',reason:'execution_timeout',failure:{phase:'routing'}});
 put('followup',roomId,originId,{state:'noop',trigger:'group-discussion',groupInput:{reason:'routing_timeout',sourceJobId:'root'}});
 const claim=(id:string,botId:string,response:Record<string,unknown>,body:string)=>{
  const messageId='m-'+id,taskRef='t-'+id;
  put(id,roomId,originId,{state:'delivered',trigger:'group-response',activeBotId:botId,delivery:'room',
   groupResponse:{botId,...response},results:[{botId,messageId,taskRef}]});
  return {jobId:id,botId,messageId,taskRef,content:{body:hash(body),evidence:[],findings:[],empty:false}};
 };
 const primary=claim('ack',member,{mode:'discussion',sourceJobId:'followup',routingTimeoutFollowup:true},'收到，稍后给出结果');
 const supplement=claim('progress',member,{mode:'work',sourceJobId:'recovered'},'进度补充');
 store.saveOperation({id:'group-answer:'+hash(JSON.stringify([roomId,originId])),primary,supplement},0);
 store.saveOperation({id:'work-recovery:root',jobId:'recovered',sourceJobId:'root'},0);
 const stageId='work-handoff:stage';
 put('recovered',roomId,originId,{state:'noop',trigger:'recovery',recoveryOf:'root',reason:'duplicate_answer',delivery:'suppressed',
  activeBotId:owner,groupPlan,currentHandoffId:stageId,handoffResume:{operationId:stageId}});

 const child={botId:member,jobId:'child',roomId:'direct',requestMessageId:'ask'};
 const path=join(root,'report.html'); writeFileSync(path,'<!doctype html><title>report</title>');
 const text='交付文件：['+'report.html]('+path+')';
 const childJob=put(child.jobId,child.roomId,child.requestMessageId,{state:'delivered',activeBotId:member,
  peer:{sourceJobId:'recovered',rootJobId:'recovered',toBotId:member,sourceRoomId:roomId},
  results:[{botId:member,messageId:'m-child',taskRef:'t-child'}]});
 recordGeneratedFile(store,childJob,{id:'write-report',name:'write',state:'completed',botId:member,
  file:captureGeneratedFile(path,join(root,'store'),child.roomId)});
 store.saveOperation({id:stageId,status:'returned',roomId,jobId:'recovered',botId:owner,taskRef:'t-stage',children:[child],
  results:[{state:'delivered',roomId:child.roomId,botId:member,messageId:'m-child',taskRef:'t-child',sha256:hash(text),text}]},0);

 const review=put('review',roomId,originId,{state:'running',trigger:'recovery',recoveryOf:'recovered',recoveryAutomatic:false,
  activeBotId:owner,task:{taskRef:'t-review'},groupPlan,
  recoveryContext:{sourceJobId:'recovered',reviewDiscussion:true,reviewTimeoutDelivery:true}});
 store.saveOperation({id:'work-recovery:recovered',jobId:'review',sourceJobId:'recovered'},0);
 const completedReplies=[primary,supplement].map(({botId,messageId,taskRef})=>({botId,messageId,taskRef}));
 const proof={sourceJobId:'recovered',sourceState:'noop',reviewTimeoutDelivery:true,limited:false,completedReplies};
 const publish=(body:string,recovery:any=proof,job:any=review)=>publishGroupAnswer(store,job,owner,body,false,async()=>{},
  async()=>({message:{roomId,messageId:'final',sender:{logicalAgentId:owner},sourceRef:{kind:'aimp_reply',taskRef:job.task.taskRef}}}),recovery);
 return {store,publish,proof,review,close(){store.close();rmSync(root,{recursive:true,force:true});}};
}

test('a timeout acknowledgement and progress note do not count as the owner delivery',async()=>{
 const f=fixture();
 try{
  assert.deepEqual(priorDiscussion(f.store,f.store.job('recovered'))?.map(r=>r.jobId),['ack','progress']);
  assert('denied' in await f.publish('最终结果已交付。',{...f.proof,limited:true}));
  assert('denied' in await f.publish('最终结果已交付。',{...f.proof,completedReplies:f.proof.completedReplies.slice(0,1)}));
  assert('sent' in await f.publish('最终结果已交付。'));
  assert('denied' in await f.publish('另一份结果。'));
 }finally{f.close();}
});

test('an unrelated delivery for the same request still blocks the review',async()=>{
 const f=fixture();
 try{
  f.store.enqueue('foreign',roomId,originId);
  f.store.save({...f.store.job('foreign'),state:'delivered',delivery:'room'});
  assert.equal(priorDiscussion(f.store,f.store.job('recovered')),undefined);
  assert('denied' in await f.publish('最终结果已交付。'));
 }finally{f.close();}
});

test('a timeout that already produced work is not reopened',()=>{
 const f=fixture();
 try{
  f.store.save({...f.store.job('root'),task:{taskRef:'already-dispatched'}});
  assert.equal(priorDiscussion(f.store,f.store.job('recovered')),undefined);
 }finally{f.close();}
});

test('only the owner review attaches the report its returned member generated and linked',()=>{
 const f=fixture();
 try{
  const names=(job='review',bot=owner)=>returnedReports(f.store,roomId,job,bot,'').map(file=>file.roomId);
  assert.deepEqual(names(),['direct']);
  assert.deepEqual(names('review',member),[]);
  const stage=f.store.operation('work-handoff:stage');
  f.store.saveOperation({...stage,results:[{...stage.results[0],text:stage.results[0].text+'（已改动）'}]},stage.revision);
  assert.deepEqual(names(),[]);
 }finally{f.close();}
});

test('an explicit continuation queues one owner review without dispatching members again',async()=>{
 const f=fixture();
 try{
  // Start before the review exists, as the installed host does.
  const saved=f.store.operation('work-recovery:recovered');
  (f.store as any).db.prepare('DELETE FROM product_operations WHERE id=?').run(saved.id);
  (f.store as any).db.prepare("DELETE FROM team_jobs WHERE id='review'").run();
  f.store.bind({botId:owner,kind:'local-native'} as any);
  let taskState='halted';
  const replies=f.proof.completedReplies;
  const upstream={
   aimp:async(room:string)=>({tasks:room===roomId?[{taskRef:'t-stage',roomId,state:taskState},...replies.map((r,i)=>({
     taskRef:r.taskRef,roomId,state:'delivered',runId:['ack','progress'][i]+':'+r.botId,
     artifactVerification:{verified:true},artifacts:[{ref:'message://'+roomId+'/'+r.messageId,sha256:hash('reply')}]}))]
    :[{taskRef:'t-child',roomId:'direct',state:'delivered'}]}),
   aimpEffects:async()=>({effects:[]}),
   membership:async()=>({members:[{status:'active',subject:{logicalAgentId:owner}}]}),
   conversationMessage:async(_:string,messageId:string)=>{const r=replies.find(x=>x.messageId===messageId);
    return {message:r?{roomId,messageId,text:'reply',sender:{kind:'agent',logicalAgentId:r.botId},
     sourceRef:{kind:'aimp_reply',taskRef:r.taskRef}}:{roomId,messageId}};},
  };
  const recovery=new WorkRecovery(upstream as any,f.store,{guardConversation:async()=>{}} as any);
  const request={jobId:'recovered',requestId:'review-once'};
  taskState='working';
  await assert.rejects(recovery.continue(roomId,request),/recovery_waiting_stop/);
  taskState='halted';
  const first=await recovery.continue(roomId,request),again=await recovery.continue(roomId,request);
  assert.equal(first.reused,false);
  assert.deepEqual(again,{ok:true,jobId:first.jobId,reused:true});
  const queued=f.store.job(first.jobId);
  assert.equal(queued.recoveryContext.reviewTimeoutDelivery,true);
  assert.equal(queued.recoveryContext.memberApprovalExpired,undefined);
  assert.equal(queued.recoveryContext.reviewGroupStages,true);
  assert.deepEqual(queued.recoveryBotIds,[owner]);
  assert.deepEqual((await readRecoveryContext(upstream as any,f.store,queued)).completedReplies,replies);
 }finally{f.close();}
});
