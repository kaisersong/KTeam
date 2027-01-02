import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdirSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {createDesktopAPI,dispatchDesktop} from '../desktop/semantic-api.js';
import {DESKTOP_METHODS} from '../desktop/semantic-methods.js';
import {budgetScopes,unlimitedCallBudgets,type CallBudgets,type CallBudgetView} from '../src/protocol/call-budgets.js';
import {localLimitMessage} from '../src/protocol/execution-failure.js';
import {calendarWindow} from '../src/runtime/calendar.js';
import {callBudgetView,saveCallBudgets} from '../src/service/call-budgets.js';
import {hostRequest} from '../src/service/client.js';
import {initConfig} from '../src/service/config.js';
import {chargeWork,rootBudgetView} from '../src/service/root-budget.js';
import {startHost} from '../src/service/server.js';
import {TeamStore,type TeamSettings} from '../src/service/team-store.js';
import {privateTempDir} from './helpers/private-temp.js';
import {realUpstreams} from './helpers/real-upstreams.js';

function fixture(t:TestContext){
 const root=privateTempDir(join(tmpdir(),'kteam-limits-'));
 const store=new TeamStore(root);
 const db=new DatabaseSync(join(root,'team-extensions.sqlite'));
 t.after(()=>{db.close();store.close();rmSync(root,{recursive:true,force:true});});
 const room=(kind:TeamSettings['kind'])=>store.configure({roomId:randomUUID(),kind,mode:'auto',goal:'',paused:false,quiet:false,revision:0},0);
 const job=(team:TeamSettings,info:Record<string,unknown>={})=>{
  const id=randomUUID();
  store.enqueueFollowup({id,roomId:team.roomId,originId:randomUUID(),...info});
  return store.job(id);
 };
 const save=(limits:CallBudgets)=>saveCallBudgets(store,{expectedRevision:callBudgetView(store).revision,limits});
 return {root,store,db,room,job,save};
}
const blocked=(cause:string)=>(error:any)=>error.code==='team_budget_exhausted'&&error.details?.causeCode===cause;

test('a group assessment honors its own task and daily caps without double charging the source group',t=>{
 const {store,room,job,save}=fixture(t);
 const group=room('group'),direct=room('direct'),limits=unlimitedCallBudgets();
 limits.group={perTask:1,daily:3};save(limits);
 const post=(root:any)=>job(group,{trigger:'assistant-relay',masterRelay:{rootJobId:root.id}});
 const source=job(direct),scheduled=job(direct,{trigger:'routine',routine:{id:'scheduled'}});
 store.reserveCall(source,direct);
 store.reserveCall(post(source),group);
 assert.throws(()=>store.reserveCall(post(source),group),blocked('group_task_call_limit'));
 store.reserveCall(post(scheduled),group);
 assert.throws(()=>store.reserveCall(post(scheduled),group),blocked('group_task_call_limit'));
 const groupRoot=job(group);
 store.reserveCall(post(groupRoot),group);
 assert.throws(()=>store.reserveCall(groupRoot,group),blocked('group_task_call_limit'));
 assert.throws(()=>store.reserveCall(post(job(direct)),group),blocked('group_day_call_limit'));
 assert.deepEqual(callBudgetView(store).used,{background:1,group:3,delegation:3});
 assert.equal(rootBudgetView(store,scheduled)?.calls,1);
});

test('foreground screen and direct requests stay separate from background scans and delegated calls',t=>{
 const {store,room,job,save}=fixture(t);
 const personal=room('assistant'),direct=room('direct'),peer=room('peer'),group=room('group');
 const limits=unlimitedCallBudgets();
 limits.background.daily=1;limits.delegation.perTask=1;
 save(limits);
 store.reserveCall({calls:0},personal,false);
 assert.throws(()=>store.reserveCall({id:'assist:'+randomUUID(),calls:0},personal,false),blocked('background_day_call_limit'));
 store.reserveScreenCall({id:randomUUID(),calls:0},personal);
 assert.throws(()=>store.reserveScreenCall({id:randomUUID(),calls:0},group),/assist_changed/);
 const root=job(direct),input={envelopeId:randomUUID(),messageId:root.originId,roomId:direct.roomId};
 const id='message-handling:'+input.envelopeId;
 store.saveOperation({...input,id,status:'deciding',settingsRevision:direct.revision},0);
 store.reserveInputCall({id,originId:root.originId,roomId:direct.roomId,calls:0},direct);
 store.reserveCall(root,direct);
 const child=job(peer,{peer:{rootJobId:root.id},trigger:'peer'});
 store.reserveCall(child,peer);
 assert.throws(()=>store.reserveCall(child,peer),blocked('delegation_task_call_limit'));
 store.reserveCall(root,direct);
 assert.deepEqual(callBudgetView(store).used,{background:1,group:0,delegation:1});
 const custom=store.configure({...group,maxRuns:1},group.revision);
 const work=job(custom);
 store.reserveCall(work,custom);
 save(unlimitedCallBudgets());
 assert.throws(()=>store.reserveCall(work,custom),/team_budget_exhausted/);
});

test('a local midnight resets each category without resetting the original work or losing older usage',t=>{
 const now=new Date(2026,2,9,23,59,59);
 t.mock.timers.enable({apis:['Date'],now:now.getTime()});
 const {root,store,job,room,save}=fixture(t),group=room('group'),peer=room('peer');
 const limits=unlimitedCallBudgets();
 limits.group={perTask:2,daily:1};
 limits.delegation={perTask:2,daily:1};
 save(limits);
 const task=job(group),child=job(peer,{trigger:'peer',peer:{rootJobId:task.id}});
 store.reserveCall(child,peer);
 const second=new TeamStore(root);
 try{
  assert.throws(()=>second.reserveCall(second.job(child.id),peer),blocked('group_day_call_limit'));
  const yesterday=callBudgetView(second);
  assert.deepEqual(yesterday.used,{background:0,group:1,delegation:1});
  t.mock.timers.tick(2000);
  assert.notEqual(callBudgetView(store).day,yesterday.day);
  assert.deepEqual(callBudgetView(store).used,{background:0,group:0,delegation:0});
  second.reserveCall(second.job(child.id),peer);
  assert.throws(()=>store.reserveCall(child,peer),blocked('group_task_call_limit'));
  assert.deepEqual(callBudgetView(store).used,yesterday.used);
  assert.equal(store.callCount(yesterday.day+'/budget:group'),1);
  assert.equal(rootBudgetView(store,task)?.delegatedCalls,2);
 }finally{second.close();}
});

test('configured group work can spend the full value, and only persisted in-room jobs can be charged',t=>{
 const {store,room,job,save}=fixture(t);
 const group=room('group'),other=room('group'),plan=job(group,{groupPlan:{mode:'work',stages:[{}]}});
 const limits=unlimitedCallBudgets();
 limits.group.perTask=5;
 save(limits);
 assert.throws(()=>store.reserveCall({...plan,id:'missing'},group),/root_work_invalid/);
 assert.throws(()=>store.reserveCall(plan,other),/root_work_invalid/);
 assert.throws(()=>store.reserveCall({...plan,peer:{rootJobId:'different'}},group),/root_work_invalid/);
 assert.equal(callBudgetView(store).used.group,0);
 for(let i=0;i<5;i++)store.reserveCall(plan,group);
 assert.equal(rootBudgetView(store,plan)?.available,0);
 assert.throws(()=>store.reserveCall(plan,group),blocked('group_task_call_limit'));
 assert.equal(callBudgetView(store).used.group,5);
});

test('desktop call budget settings are versioned, main-client only, validated atomically and persistent',async()=>{
 const f=await realUpstreams(),root=join(f.root,'host'),config=join(f.root,'config'),old=process.env.KTEAM_MODEL_CONFIG_DIR;
 mkdirSync(root,{mode:0o700});mkdirSync(config,{mode:0o700});
 process.env.KTEAM_MODEL_CONFIG_DIR=config;
 const upstream=f.upstream.options;
 let host:Awaited<ReturnType<typeof startHost>>|undefined;
 try{
  initConfig(root,{version:1,brokerUrl:upstream.brokerUrl,kswarmUrl:upstream.kswarmUrl});
  host=await startHost({root,upstream});
  const api=createDesktopAPI((route,value)=>hostRequest(root,'kteam-main',route,value));
  for(const method of ['callBudgets','saveCallBudgets'] as const)assert.ok(DESKTOP_METHODS.includes(method));
  const {budgets:initial}=await dispatchDesktop(api,'callBudgets',[]) as {budgets:CallBudgetView};
  assert.deepEqual(initial,{revision:0,limits:unlimitedCallBudgets(),used:{background:0,group:0,delegation:0},day:calendarWindow().today});
  const limits={background:{perTask:2,daily:10},group:{perTask:128,daily:1000},delegation:{perTask:1,daily:null}};
  const update={expectedRevision:0,limits};
  for(const input of [undefined,update])await assert.rejects(hostRequest(root,'kteam-companion','/v1/app/call-budgets',input),/app_settings_forbidden/);
  await assert.rejects(api.saveCallBudgets({...update,requestSource:'user'}),/unknown_field/);
  await assert.rejects(api.saveCallBudgets({...update,limits:{...limits,other:{}}}),/unknown_field/);
  await assert.rejects(api.saveCallBudgets({...update,limits:{...limits,group:{...limits.group,revision:1}}}),/unknown_field/);
  await assert.rejects(api.saveCallBudgets({...update,limits:{background:limits.background}}),/object_required/);
  for(const value of [1.2,Number.MAX_SAFE_INTEGER+1]){
   await assert.rejects(api.saveCallBudgets({...update,limits:{...limits,group:{daily:value,perTask:5}}}),/unsupported_json_number/);
  }
  for(const value of [0,-1,false,'25',undefined,{},[]]){
   await assert.rejects(api.saveCallBudgets({...update,limits:{...limits,group:{daily:value,perTask:5}}}),/invalid_call_budget/);
  }
  assert.deepEqual((await api.callBudgets()).budgets,initial);
  const {budgets}=await dispatchDesktop(api,'saveCallBudgets',[update]) as {budgets:CallBudgetView};
  assert.deepEqual(budgets,{...initial,revision:1,limits});
  await assert.rejects(api.saveCallBudgets({...update,limits:unlimitedCallBudgets()}),/app_settings_changed/);
  assert.deepEqual((await api.saveCallBudgets({...update,expectedRevision:1})).budgets,budgets);
  await host.close();host=await startHost({root,upstream});
  assert.deepEqual((await api.callBudgets()).budgets,budgets);
  const cleared=await api.saveCallBudgets({expectedRevision:1,limits:unlimitedCallBudgets()});
  assert.deepEqual(cleared.budgets,{...initial,revision:2});
 }finally{
  await host?.close();
  if(old===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=old;
  await f.close();
 }
});

test('old room, reserved review, root and daily defaults do not block an existing job or reappear on restart',t=>{
 const {root,store,db,room,job,save}=fixture(t);
 const group=room('group'),task=job(group,{groupPlan:{mode:'work',stages:[{}]}});
 db.prepare('UPDATE team_settings SET value_json=? WHERE room_id=?').run(JSON.stringify({...group,maxRuns:128,dailyCalls:1000}),group.roomId);
 const day=calendarWindow().today+':'+group.roomId;
 db.prepare('INSERT INTO team_call_budgets VALUES(?,1000)').run(day);
 store.setState('root-work-budget:'+task.id,{rootId:task.id,calls:128,tools:1024,limit:128,final:4,inReview:0,
  pending:0,unknown:0,inputTokens:100,outputTokens:30,revision:1});
 assert.deepEqual(store.settings(group.roomId),group);
 const next=job(group,{trigger:'recovery',recoveryOf:task.id,recoveryContext:{sourceJobId:task.id}});
 store.reserveCall(next,group);
 store.transaction(()=>chargeWork(store,next,group,'tool'));
 const view=rootBudgetView(store,next)!;
 assert.equal(view.calls,129);assert.equal(view.limit,undefined);assert.equal(view.held,0);
 assert.equal(view.inputTokens,100);assert.equal(view.tools,1025);assert.equal(store.callCount(day),1001);
 const limits=unlimitedCallBudgets();
 limits.group={perTask:128,daily:1000};
 save(limits);
 assert.throws(()=>store.reserveCall(next,group),blocked('group_task_call_limit'));
 limits.group.perTask=140;
 save(limits);
 store.reserveCall(next,group);
 save(unlimitedCallBudgets());
 const reopened=new TeamStore(root);
 try{
  assert.deepEqual(reopened.settings(group.roomId),group);
  reopened.reserveCall(reopened.job(next.id),group);
  assert.equal(rootBudgetView(reopened,next)?.calls,131);
  assert.equal(rootBudgetView(reopened,next)?.limit,undefined);
  assert.equal(callBudgetView(reopened).used.group,3);
 }finally{reopened.close();}
});

test('per-task and local-day caps cover automatic work, rooms and delegations without double-counting retries',t=>{
 const {store,job,room,save}=fixture(t);
 const a=room('group'),b=room('group'),peer=room('peer');
 const limits=unlimitedCallBudgets();
 limits.group={perTask:3,daily:4};
 limits.background={perTask:1,daily:2};
 limits.delegation={perTask:1,daily:1};
 save(limits);
 const parent=job(a),sub=(id:string)=>job(peer,{trigger:'peer',peer:{rootJobId:id}});
 const x=sub(parent.id),y=sub(parent.id);
 const w={phase:'reserved',version:1,attemptId:randomUUID(),logicalCallId:randomUUID(),adapter:'fixture',kind:'chat'};
 store.reserveCall(parent,a);
 store.reserveCall(x,peer,true,w);store.reserveCall(x,peer,true,w);
 assert.throws(()=>store.reserveCall(y,peer,true,w),/request_witness_changed/);
 assert.throws(()=>store.reserveCall(y,peer),blocked('delegation_task_call_limit'));
 const relay=job(peer,{trigger:'assistant-relay',masterRelay:{rootJobId:parent.id}});
 assert.throws(()=>store.reserveCall(relay,peer),blocked('delegation_task_call_limit'));
 const resumed=job(peer,{trigger:'recovery',recoveryContext:{sourceJobId:x.id}});
 assert.throws(()=>store.reserveCall(resumed,peer),blocked('delegation_task_call_limit'));
 store.reserveCall(job(a,{trigger:'group-response',groupResponse:{sourceJobId:parent.id}}),a);
 assert.throws(()=>store.reserveCall(parent,a),blocked('group_task_call_limit'));
 const next=job(b),failed=sub(next.id);
 assert.throws(()=>store.reserveCall(failed,peer),blocked('delegation_day_call_limit'));
 assert.equal(rootBudgetView(store,next),undefined);
 assert.equal(failed.calls,0);
 assert.deepEqual(callBudgetView(store).used,{background:0,group:3,delegation:1});
 store.reserveCall(next,b);
 assert.throws(()=>store.reserveCall(job(a),a),blocked('group_day_call_limit'));
 const scheduled=job(a,{trigger:'routine',routine:{id:'timer'}});
 store.reserveCall(scheduled,a);
 const recovery=job(a,{trigger:'recovery',recoveryContext:{sourceJobId:scheduled.id}});
 assert.throws(()=>store.reserveCall(recovery,a),blocked('background_task_call_limit'));
 const personal=room('assistant');
 store.reserveCall(job(personal,{trigger:'assistant-notice'}),personal);
 assert.throws(()=>store.reserveCall(job(b,{trigger:'followup'}),b),blocked('background_day_call_limit'));
 assert.deepEqual(callBudgetView(store).used,{background:2,group:4,delegation:1});
 save(unlimitedCallBudgets());
 store.reserveCall(recovery,a);store.reserveCall(failed,peer);
 assert.deepEqual(callBudgetView(store).used,{background:3,group:5,delegation:2});
 for(const scope of budgetScopes)for(const period of ['task','day']){
  const message=localLimitMessage({code:'team_budget_exhausted',causeCode:scope+'_'+period+'_call_limit'});
  assert.match(message!,/设置 → 调用预算/);
  assert.match(message!,period==='task'?/单次/:/每日/);
 }
});

test('a routing timeout permits a scoped discussion call but no tools, replay or override of a pause',t=>{
 const {store,room,job}=fixture(t),group=room('group');
 const root=job(group);
 Object.assign(root,{state:'blocked',groupPlanPending:true,stopCause:'timeout',failure:{phase:'routing',code:'execution_timeout',evidence:'captured'}});
 store.save(root);
 const originId=root.originId;
 const route=job(group,{originId,trigger:'group-discussion',groupInput:{sourceJobId:root.id,reason:'routing_timeout'}});
 store.save({...route,state:'noop'});
 const reply=job(group,{originId,trigger:'group-response',groupResponse:{mode:'discussion',sourceJobId:route.id,routingTimeoutFollowup:true}});
 const charge=(kind:'call'|'tool')=>store.transaction(()=>chargeWork(store,reply,group,kind));
 charge('call');
 assert.equal(rootBudgetView(store,root)?.calls,1);
 assert.throws(()=>charge('tool'),/team_paused/);
 assert.throws(()=>store.reserveCall(root,group),/team_paused/);
 store.setState('all-work-paused',true);
 assert.throws(()=>charge('call'),/team_paused/);
 store.setState('all-work-paused',false);
 store.save({...root,stopCause:'manual'});
 assert.throws(()=>charge('call'),/team_paused/);
});
