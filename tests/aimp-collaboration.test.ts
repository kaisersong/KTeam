import {insightFixture} from './helpers/insight-fixture.js';
import {DatabaseSync} from 'node:sqlite';
import assert from 'node:assert/strict';
import {mkdtempSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {AimpCollaboration} from '../src/service/aimp-collaboration.js';
import {KTeamError} from '../src/errors.js';

const peers=['first@left.aimp.space','second@right.aimp.space'];
const start={action:'start',goal:'Review a permission check',revision:'1',peers};
const scope='current';
const prefix='AIMP-COLLAB/1\n';
const plan=JSON.stringify({a:'Review protocol semantics',b:'Review acceptance steps'});
function fixture(t:TestContext,respond?:(body:string,signal:AbortSignal)=>Promise<string>){
 const dir=mkdtempSync(join(tmpdir(),'collab-journal-'));
 const sent:{to:string;thread:string;body:string}[]=[],calls:string[]=[];
 const state={active:true,permission:true,scope,now:Date.now(),uncertain:false,plan,offline:false};
 const transport={
  noticeScope:()=>state.scope,
  async collaborationAuthority(){
   if(state.offline)throw new KTeamError('aimp_unreachable',503);
   if(!state.permission)throw new KTeamError('aimp_permission_required',403);
   return {scope:state.scope,grants:['ga','gb']};
  },
  async sendCollaboration(_scope:string,addresses:string[],_grants:string[],i:number,thread:string,body:string,claim:()=>boolean){
   assert(claim());
   sent.push({to:addresses[i]!,thread,body});return !state.uncertain;
  },
  async verifiedCollaboration(_scope:string,from:string,outer:unknown){
   const e=outer as {verified:boolean;thread:string;body:string};
   return e.verified?{thread:e.thread,body:e.body,from,sentAt:state.now,expiresAt:state.now+5000,eventId:'id'}:undefined;
  }
 };
 async function turn(input:string,_signal:AbortSignal,purpose:'plan'|'summary'){
  calls.push(purpose);
  if(purpose==='plan')return respond?respond(input,_signal):state.plan;
  const data=JSON.parse(input);
  assert.deepEqual(data.finalPositions,[{slot:'A',lines:['A2']},{slot:'B',lines:['B2']}]);
  assert.ok(!input.includes('comments on b'));
  return JSON.stringify({A:[1],B:[1],decision:'Combined text'});
 }
 const stats=insightFixture(t);
 const open=()=>new AimpCollaboration(dir,transport,turn,()=>state.active,()=>{},()=>state.now,stats);
 let host=open();
 t.after(async()=>{await host.close();rmSync(dir,{recursive:true,force:true});});
 const current=async()=>(await host.action({action:'list'})).jobs[0]!;
 async function give(i:number,verified=true,override:Record<string,string>={},from=peers[i]!){
  const data=JSON.parse(sent[i]!.body.slice(prefix.length));
  const body=prefix+JSON.stringify({id:data.id,slot:data.slot,kind:'result',draft:'initial',review:'comments on '+data.slot,revision:i?'B2':'A2',...override});
  await host.receive(scope,from,sent[i]!.thread,{body,verified,thread:sent[i]!.thread});
 }
 return {stats,dir,state,sent,calls,give,current,get host(){return host;},async restart(){await host.close();host=open();}};
}
test('one user grant, two distinct tasks, verified results only and one synthesis after restart',async t=>{
 const f=fixture(t);
 await f.host.action(start);await f.host.drain();
 assert.equal((await f.current()).phase,'waiting');
 assert.equal(f.sent.length,2);
 const [a,b]=f.sent.map(r=>JSON.parse(r.body.slice(prefix.length)));
 assert.equal(a.peer,peers[1]);assert.equal(b.peer,peers[0]);
 assert.equal(a.id,b.id);assert.equal(a.until,b.until);assert.equal(a.goal,b.goal);
 assert.notEqual(a.task,b.task);
 await f.give(1,false);await f.give(1,true,{slot:'a'});await f.give(1,true,{},peers[0]);
 await f.give(1,true,{id:'different'});
 await f.give(0);await f.give(0,true,{revision:'changed'});await f.host.drain();
 assert.equal((await f.current()).phase,'waiting');
 await f.restart();
 await f.give(1);await Promise.all([f.host.drain(),f.host.drain()]);
 assert.match((await f.current()).summary!,/Combined text[\s\S]*「A2」[\s\S]*「B2」/);
 await f.restart();await f.give(0);await f.host.drain();
 assert.equal(f.sent.length,2);
 assert.deepEqual(f.calls,['plan','summary']);
 assert.equal(f.stats.read('all').activities.jointSuccess,1);
 assert.equal(f.stats.read('all').work.length,0);
 f.state.scope='different';
 assert.equal(await f.current(),undefined);
});
test('unconfirmed, conflicting and malformed starts cannot dispatch',async t=>{
 const f=fixture(t);
 await assert.rejects(f.host.action({...start,recipients:peers}));
 await assert.rejects(f.host.action({...start,peers:[peers[0],peers[0]]}));
 f.state.permission=false;await assert.rejects(f.host.action(start));
 f.state.permission=true;f.state.plan='{"a":"shared","b":"shared"}';
 await f.host.action(start);await f.host.drain();
 assert.equal((await f.current()).phase,'failed');assert.equal(f.sent.length,0);
});
test('unknown outbound state is never repeated on reads or restart',async t=>{
 const f=fixture(t);
 f.state.uncertain=true;
 await f.host.action(start);await f.host.drain();await f.restart();await f.host.drain();
 assert.equal((await f.current()).phase,'failed');
 assert.equal(f.sent.length,1);
 assert.equal(f.stats.read('all').activities.jointUnverified,1);
 assert.equal(f.stats.read('all').activities.jointFailed,0);
});
for(const reason of ['cancel','revoke','expire']){
 test('collaboration stops before synthesis on '+reason,async t=>{
  const f=fixture(t);
  await f.host.action(start);await f.host.drain();
  await assert.rejects(f.host.action(start));
  await f.give(0);await f.give(1);
  if(reason==='cancel')await f.host.action({action:'cancel',id:(await f.current()).id});
  if(reason==='revoke')f.state.permission=false;
  if(reason==='expire')f.state.now+=1800001;
  await f.host.drain();await f.restart();
  assert.equal((await f.current()).phase,reason==='cancel'?'cancelled':'failed');
  assert.deepEqual(f.calls,['plan']);
 });
}

test('a completed invalid plan is regenerated once under the same grant without retransmitting bad output',async t=>{
 const prompts:string[]=[];
 const f=fixture(t,async body=>{
  prompts.push(body);
  return prompts.length===1?'untrusted draft must not persist':'```JSON\n{"B":"second task","A":"first task"}\n```';
 });
 const initial=(await f.host.action(start)).jobs[0]!;
 await Promise.all([f.host.drain(),f.host.drain(),f.host.drain()]);
 const job=await f.current();
 assert.equal(job.phase,'waiting');
 assert.equal(job.id,initial.id);
 assert.equal(job.until,initial.until);
 assert.equal(prompts.length,2);
 assert.deepEqual(JSON.parse(prompts[0]!),{goal:start.goal,participants:peers});
 const {repair,...same}=JSON.parse(prompts[1]!);
 assert.match(repair,/重新拆分/);
 assert.deepEqual(same,JSON.parse(prompts[0]!));
 assert.ok(!JSON.stringify([job,prompts,f.sent]).includes('untrusted draft'));
 assert.deepEqual(f.sent.map(s=>s.to),peers);
 assert.deepEqual(f.sent.map(s=>JSON.parse(s.body.slice(prefix.length)).task),['first task','second task']);
 await f.restart();await f.host.drain();
 assert.equal(f.sent.length,2);
 assert.deepEqual(f.calls,['plan','plan']);
});

const labeled={...start,goal:[
 '评审示例工具的离线导入流程，列出放行条件和待验证项。',
 'A. CLI 仅读取本地样例。',
 'B. 预览需 L2 权限。',
 'C. 测试只覆盖空文件。'
].join('\n')};
const grounded={a:'评审A/B，核对 CLI 对 L2 权限的要求。',b:'依据材料C，指出还缺少哪些导入测试。'};
const invented=JSON.stringify({a:'核查预览条件。',b:'评审C与材料A/B/E，分析虚构的导入样例。'});

test('declared section pairs, CLI and L2 dispatch unchanged on the first plan',async t=>{
 const f=fixture(t,async()=>JSON.stringify(grounded));
 await f.host.action(labeled);await f.host.drain();
 assert.deepEqual(f.calls,['plan']);
 assert.deepEqual(f.sent.map(s=>JSON.parse(s.body.slice(prefix.length)).task),[grounded.a,grounded.b]);
});

test('an undeclared last reference blocks both sends until the same job has a grounded plan',async t=>{
 const inputs:string[]=[],sentAtPlan:number[]=[];
 const f=fixture(t,async body=>{
  inputs.push(body);sentAtPlan.push(f.sent.length);
  return inputs.length===1?invented:JSON.stringify(grounded);
 });
 const initial=(await f.host.action(labeled)).jobs[0]!;
 await Promise.all([f.host.drain(),f.host.drain()]);
 assert.deepEqual(sentAtPlan,[0,0]);
 const {goal,participants,...hints}=JSON.parse(inputs[1]!);
 assert.equal(goal,labeled.goal);
 assert.deepEqual(participants,peers);
 assert.ok(hints.repair);
 assert.match(JSON.stringify(hints),/A[^A-Z]*B[^A-Z]*C/u);
 const job=await f.current();
 assert.equal(job.id,initial.id);
 assert.equal(job.phase,'waiting');
 assert.deepEqual(f.sent.map(s=>s.to),peers);
 assert.deepEqual(f.sent.map(s=>{
  const {id,task}=JSON.parse(s.body.slice(prefix.length));
  return {id,task};
 }),[grounded.a,grounded.b].map(task=>({id:initial.id,task})));
 assert.doesNotMatch(JSON.stringify([inputs,job,f.sent]),/A\/B\/E|虚构的导入样例|核查预览条件/u);
});

test('repeated undeclared references fail closed even after restarting the coordinator',async t=>{
 const f=fixture(t,async()=>invented);
 await f.host.action(labeled);await f.host.drain();await f.restart();await f.host.drain();
 const job=await f.current();
 assert.equal(job.phase,'failed');
 assert.match(job.error!,/引用.*资料段/);
 assert.ok(job.members.every(m=>!m.task&&!m.sent));
 assert.deepEqual(f.calls,['plan','plan']);
 assert.equal(f.sent.length,0);
});

test('one known empty response recovers and extra fields, duplicate tasks or invalid JSON never escape the two-call bound',async t=>{
 for(const malformed of ['{','{"a":"first","a":"duplicate","b":"second"}','{"a":"x","b":"y","extra":"other"}','{"a":"x","A":"y"}','{"a":"x","b":"x"}','{"a":"x"}']){
  const f=fixture(t,async body=>{
   if(!JSON.parse(body).repair)throw new KTeamError('aimp_plan_empty');
   return malformed;
  });
  await f.host.action(start);await f.host.drain();await f.restart();await f.host.drain();
  assert.equal((await f.current()).phase,'failed');
  assert.match((await f.current()).error!,/自动重新分工/);
  assert.deepEqual(f.calls,['plan','plan']);
  assert.equal(f.sent.length,0);
 }
});

for(const reason of ['cancel','revoked','expired','unknown','secret','unsafe']){
 test('automatic replanning stays closed on '+reason,async t=>{
  const f=fixture(t,async()=>{
   if(reason==='cancel')await f.host.action({action:'cancel',id:(await f.current()).id});
   if(reason==='revoked')f.state.permission=false;
   if(reason==='expired')f.state.now+=1800000;
   if(reason==='unknown')throw new Error('request lost and provider details');
   if(reason==='secret')return '{"a":"api\\u005fkey=redacted","b":"review"}';
   if(reason==='unsafe')throw new KTeamError('aimp_plan_unsafe');
   return 'not valid JSON';
  });
  await f.host.action(start);await f.host.drain();await f.restart();await f.host.drain();
  const job=await f.current();
  assert.equal(job.phase,reason==='cancel'?'cancelled':'failed');
  if(reason==='secret'||reason==='unsafe')assert.match(job.error!,/安全校验/);
  assert.doesNotMatch(job.error!,/redacted|provider details/);
  assert.deepEqual(f.calls,['plan']);
  assert.equal(f.sent.length,0);
 });
}

test('a transient authorization outage and restart resume only the pending format repair',async t=>{
 const f=fixture(t,async body=>{
  if(!JSON.parse(body).repair){f.state.offline=true;return 'bad JSON';}
  return plan;
 });
 await f.host.action(start);await f.host.drain();
 assert.equal((await f.current()).phase,'planning');
 assert.equal(f.sent.length,0);
 await f.restart();f.state.offline=false;await f.host.drain();
 assert.equal((await f.current()).phase,'waiting');
 assert.deepEqual(f.calls,['plan','plan']);
 assert.equal(f.sent.length,2);
});

test('restart during an in-flight second model call never creates a third call or sends tasks',async t=>{
 let entered!:()=>void;
 const inRepair=new Promise<void>(resolve=>{entered=resolve;});
 const f=fixture(t,async(body,signal)=>{
  if(!JSON.parse(body).repair)return 'bad JSON';
  entered();
  return new Promise<string>((_,reject)=>signal.addEventListener('abort',()=>reject(Error('interrupted')),{once:true}));
 });
 await f.host.action(start);await inRepair;await f.restart();await f.host.drain();
 assert.equal((await f.current()).phase,'failed');
 assert.deepEqual(f.calls,['plan','plan']);
 assert.equal(f.sent.length,0);
});

test('a late repair result cannot dispatch after cancellation',async t=>{
 const f=fixture(t,async body=>{
  if(!JSON.parse(body).repair)return 'not JSON';
  await f.host.action({action:'cancel',id:(await f.current()).id});
  return plan;
 });
 await f.host.action(start);await f.host.drain();await f.restart();await f.host.drain();
 assert.equal((await f.current()).phase,'cancelled');
 assert.deepEqual(f.calls,['plan','plan']);
 assert.equal(f.sent.length,0);
});

test('resume checks both legacy assignments before sending an unsent first task',async t=>{
 const f=fixture(t);
 const db=new DatabaseSync(join(f.dir,'aimp-collaboration.sqlite'));
 const id='1'.repeat(32),created=f.state.now;
 const job={id,created,goal:labeled.goal,phase:'dispatching',scope,until:created+1000,
  members:peers.map((address,i)=>({address,task:i?'核查 E 段结论':'依据 A 段规划'})),grants:['ga','gb'],envelopes:[]};
 try{db.prepare('INSERT INTO deliveries VALUES(?,?,?,?,?)').run(id,scope,created,1,JSON.stringify(job));}
 finally{db.close();}
 await f.restart();await f.host.drain();
 assert.match((await f.current()).error!,/引用.*资料段/);
 assert.equal(f.sent.length,0);
 assert.deepEqual(f.calls,[]);
});
