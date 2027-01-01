import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {privateTempDir} from './helpers/private-temp.js';
import {TeamStore} from '../src/service/team-store.js';
import {queueGroupDiscussion} from '../src/service/group-conversation.js';
import {reviewExhaustedResearch} from '../src/service/research-summary.js';
import {submittedFrom} from '../src/service/insights/transitions.js';
import {WorkInsights,type Attempt} from '../src/service/insights/collector.js';
import {insightActions,quality,type InsightControl} from '../src/protocol/work-insights.js';
import {localDay,tables} from '../src/service/insights/tables.js';

const day=86400000;
const initial=Date.UTC(2026,4,6,5);
const request={purpose:'dialog',agent:'secret-agent',model:'secret-model',retry:false} as const;
function setup(){
 const db=new DatabaseSync(':memory:');
 let now=initial;
 const clock=()=>now;
 const stats=new WorkInsights(db,clock);
 const set=(action:InsightControl['action'],w=stats)=>w.change({...w.read('week'),action,confirmed:true});
 assert.equal(stats.begin(request),undefined);
 set('enable');
 return {db,stats,set,advance:(ms=1)=>now+=ms,clock};
}
test('one receipt, one original day, independent cache and usage coverage, no names or event ledger',()=>{
 const {db,stats,advance}=setup();
 const deferred=stats.begin(request)!;
 stats.begin({...request,retry:true})!({input:100,output:0});
 stats.begin({...request,purpose:'routing',agent:null})!({input:100,output:5,cached:0,written:0});
 stats.begin(request)!({input:-1,output:0});
 stats.begin(request)!({input:10,output:1,cached:11});
 advance(day);
 deferred({input:100,output:6,cached:100,written:9});
 deferred({input:8,output:1});
 stats.turn(request.agent,true);
 stats.incoming('stranger');
 const delivery=stats.outgoing('secret-peer')!;
 delivery('accepted');delivery('rejected');
 stats.incoming('secret-peer');
 const view=stats.read('week');
 assert.equal(view.state,'running');
 assert.deepEqual(view.usage,{requests:5,retries:1,reported:4,input:310,output:12,reads:2,hits:1,eligible:200,cached:100,writes:2,written:9});
 assert.equal(view.trend[0]?.cached,100);
 assert.equal(view.purposes[0]?.eligible,100);
 assert.equal(view.activities.accepted,1);
 assert.equal(view.activities.uncertain,0);
 assert.equal(view.activities.received,2);
 assert.equal(view.activities.delegated,1);
 assert.equal(view.agents.length,2);
 assert.equal(view.peers.length,1);
 assert.equal(stats.read('today').usage.requests,0);
 assert.doesNotMatch(JSON.stringify(view),/secret-|stranger|category/);
 const all=db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
 assert.equal(all.length,8);
 for(const {name} of all){
  assert.doesNotMatch(JSON.stringify(db.prepare('SELECT * FROM '+name).all()),/secret-|stranger/);
 }
 db.close();
});
test('复用请求对象时迟到回执仍归原用途、原日期和原模型，暂停前的回执不跨段补记',()=>{
 const {db,stats,advance,set}=setup();
 try{
  const attempt:Attempt={...request};
  const first=stats.begin(attempt)!;
  advance(day);
  Object.assign(attempt,{purpose:'voice',model:'next-model',agent:'next-agent',retry:true});
  const second=stats.begin(attempt)!;
  second({input:25,output:1,cached:0});
  first({input:50,output:2,cached:40});
  first({input:1000,output:1});
  const pending=stats.begin(attempt)!;
  set('pause');advance(day);set('resume');
  pending({input:999,output:1,cached:999});
  const view=stats.read('week',{model:[{id:request.model,name:'原模型',route:'local'},{id:'next-model',name:'新模型',route:'local'}]});
  assert.equal(view.state,'running');
  assert.deepEqual(view.trend.map(row=>[row.requests,row.reported,row.input,row.reads,row.cached]),[[1,1,50,1,40],[2,1,25,1,0],[0,0,0,0,0]]);
  assert.equal(view.purposes.find(row=>row.purpose==='dialog')?.cached,40);
  assert.equal(view.purposes.find(row=>row.purpose==='voice')?.cached,0);
  assert.equal(view.models.find(row=>row.name==='原模型')?.input,50);
  assert.equal(view.models.find(row=>row.name==='新模型')?.input,25);
 }finally{db.close();}
});

test('no model or mail receipt escapes a transaction that can still roll back a matching attempt',()=>{
 const {db,stats}=setup();
 const account=stats.begin(request)!;
 const delivery=stats.outgoing('peer')!;
 db.exec('BEGIN IMMEDIATE');
 const ghostUsage=stats.begin(request);
 const ghostDelivery=stats.outgoing('peer');
 db.exec('ROLLBACK');
 ghostUsage?.({input:1234,output:123,cached:12});
 ghostDelivery?.('accepted');
 const open=stats.read('today');
 assert.equal(open.flags&quality.gap,0);
 assert.equal(open.usage.requests,1);
 assert.equal(open.usage.reported,0);
 assert.equal(open.activities.sent,1);
 assert.equal(open.activities.uncertain,1);
 account({input:22,output:3,cached:10});
 delivery('rejected');
 const complete=stats.read('all');
 assert.equal(complete.state,'running');
 assert.equal(complete.usage.input,22);
 assert.equal(complete.activities.rejected,1);
 db.exec('BEGIN IMMEDIATE');
 assert.equal(stats.begin(request),undefined);
 assert.equal(stats.outgoing('peer'),undefined);
 db.exec('COMMIT');
 const nested=stats.read('today');
 assert.ok(nested.flags&quality.gap);
 assert.equal(nested.usage.requests,2);
 assert.equal(nested.usage.reported,1);
 assert.equal(nested.activities.uncertain,1);
 assert.equal(nested.activities.accepted,0);
 db.close();
});
test('failed aggregation rolls back all three dimensions, keeps business transaction, freezes until explicit resume',()=>{
 const {db,stats,set,advance}=setup();
 db.exec(`CREATE TABLE accepted (n INT);CREATE TRIGGER cannot_write BEFORE INSERT ON model_totals
   BEGIN SELECT RAISE(ABORT,'fixture'); END; BEGIN IMMEDIATE; INSERT INTO accepted VALUES(1);`);
 assert.equal(stats.begin(request),undefined);
 db.exec('COMMIT');
 assert.equal(db.prepare('SELECT n FROM accepted').get()?.n,1);
 const frozen=stats.read('week');
 assert.equal(frozen.state,'frozen');
 assert.equal(frozen.usage.requests,0);
 assert.ok(frozen.flags&quality.storage);
 assert.equal(frozen.agents.length,0);
 assert.equal(stats.begin(request),undefined);
 advance(day);
 db.exec('DROP TRIGGER cannot_write');
 set('resume');
 stats.begin(request)!({input:1,output:1,cached:0});
 assert.equal(stats.read('week').usage.reads,1);
 db.close();
});
test('pause, clear, clock rollback, unclean reopen and stale callbacks leave an explicit boundary',()=>{
 const {db,stats,advance,set,clock}=setup();
 const old=stats.begin(request)!;
 const initialSnapshot=stats.read('week');
 set('pause');advance(2*day);set('resume');
 old({input:100,output:5,cached:20});
 const sealed=stats.read('week');
 assert.equal(sealed.usage.requests,1);
 assert.equal(sealed.usage.reported,0);
 assert.equal(sealed.usage.reads,0);
 assert.equal(sealed.usage.eligible,0);
 assert.equal(sealed.trend.at(-1)?.requests,0);
 assert.ok(stats.read('week').flags&quality.paused);
 assert.throws(()=>stats.change({...initialSnapshot,action:'clear',confirmed:true}),/revision_changed/);
 const late=stats.begin(request)!;
 const originalSalt=stats.totals.control().salt;
 set('clear');set('enable');
 assert.notEqual(stats.totals.control().salt,originalSalt);
 late({input:3,output:4});
 assert.equal(stats.read('today').usage.requests,0);
 const afterCrash=new WorkInsights(db,clock);
 assert.equal(afterCrash.read('week').state,'frozen');
 assert.ok(afterCrash.read('week').flags&quality.crash);
 set('resume',afterCrash);
 advance(-day);
 assert.equal(afterCrash.read('week').state,'frozen');
 assert.throws(()=>set('resume',afterCrash),/clock_invalid/);
 set('clear',afterCrash);
 assert.equal(afterCrash.read('all').state,'off');
 db.close();
});
test('every interrupted date stays visible after a multi-day crash without replaying missed work',()=>{
 const {db,stats,advance,set,clock}=setup();
 stats.begin(request)!({input:54,output:9,cached:40});
 const reopened=new WorkInsights(db,clock);
 for(let i=0;i<4;i++){
  advance(day);
  for(let j=0;j<75;j++)assert.equal(reopened.begin(request),undefined);
  assert.equal(reopened.read('today').state,'frozen');
 }
 advance(day);
 set('resume',reopened);
 reopened.begin(request)!({input:22,output:4,cached:11});
 const view=reopened.read('week');
 assert.deepEqual(view.trend.map(d=>d.requests),[1,0,0,0,0,1]);
 assert.ok(view.trend.every(d=>d.flags&quality.gap));
 assert.equal(view.usage.requests,2);
 assert.equal(view.usage.cached,51);
 reopened.close();db.close();
});
test('an incompatible store remains untouched on read, directory refresh, control, delayed usage and shutdown',()=>{
 for(const restart of [true,false]){
  const {db,stats,clock}=setup();
  try{
   const pending=stats.begin(request)!;
   stats.begin(request)!({input:10,output:2,cached:8});
   const supported=stats.read('all');
   if(restart)stats.close();
   db.exec('UPDATE summary_control SET version=version+1');
   const count=()=>db.prepare('SELECT total_changes() AS n').get()!.n;
   const before=count();
   const old=restart?new WorkInsights(db,clock):stats;
   assert.throws(()=>old.read('all',{agent:[]}),/client_upgrade_required/);
   old.reconcile({agent:[],model:[]});
   for(const action of insightActions){
    assert.throws(()=>old.change({action,confirmed:true,generation:supported.generation,
     version:supported.version+1}),/client_upgrade_required/);
   }
   pending({input:22,output:1});
   assert.equal(old.begin(request),undefined);
   old.close();
   assert.equal(count(),before);
   db.exec('UPDATE summary_control SET version=version-1');
   const recovered=new WorkInsights(db,clock);
   const view=recovered.read('all',{agent:[{id:request.agent,name:'本机成员'}]});
   assert.equal(view.state,restart?'running':'frozen');
   assert.equal(view.agents[0]?.name,'本机成员');
   assert.deepEqual(view.usage,supported.usage);
   recovered.close();
  }finally{db.close();}
 }
});
test('shutdown cannot mark a newer running summary as clean',()=>{
 const {db,stats}=setup();
 try{
  db.exec('UPDATE summary_control SET version=version+1');
  stats.close();
  assert.equal(db.prepare('SELECT dirty FROM summary_control').get()!.dirty,1);
 }finally{db.close();}
});
test('a reopened writer fences pending and duplicate model receipts without keeping a request ledger',()=>{
 const {db,stats,advance,set,clock}=setup();
 const settled=stats.begin(request)!;
 settled({input:100,output:8,cached:20});
 const outstanding=stats.begin(request)!;
 const next=new WorkInsights(db,clock);
 assert.equal(next.read('all').state,'frozen');
 advance(day);
 set('resume',next);
 settled({input:100,output:8,cached:25});
 outstanding({input:100,output:8,cached:20});
 const view=next.read('all');
 assert.ok(view.flags&quality.crash);
 assert.equal(view.usage.requests,2);
 assert.equal(view.usage.reported,1);
 assert.equal(view.usage.input,100);
 assert.equal(view.usage.cached,20);
 assert.equal(view.usage.eligible,100);
 assert.equal(view.trend.at(-1)?.requests,0);
 next.begin(request)!({input:100,output:2,cached:10});
 assert.equal(next.read('all').usage.cached,30);
 next.close();db.close();
});
test('one replaceable result is corrected in the original and current day or just the lifetime bucket',()=>{
 const {db,stats,advance}=setup();
 const created=advance();
 const prior={at:advance(),subject:'development',origin:'personal',outcome:'failed',reason:'tool'} as const;
 stats.result(created,undefined,prior);
 stats.result(created,prior,prior);
 assert.equal(stats.read('week').work[0]?.tool,1);
 const resolved={...prior,at:advance(day),outcome:'success'} as const;
 stats.result(created,prior,resolved);
 assert.equal(stats.read('all').work[0]?.failed,0);
 assert.equal(stats.read('today').work[0]?.success,1);
 assert.ok(stats.read('week').flags&quality.corrected);
 stats.result(created,resolved,{...prior,at:advance(400*day)});
 const all=stats.read('all');
 assert.equal(all.work[0]?.failed,1);
 assert.equal(all.work[0]?.success,0);
 assert.equal(all.trend.length,366);
 assert.equal(db.prepare('SELECT count(*) AS cnt FROM work_totals').get()?.cnt,2);
 db.close();
});
test('bounded identities, active protection, strong revocation, temporary unavailability and rename',()=>{
 const {db,stats,advance}=setup();
 const directory={agent:[] as {name:string;id:string}[],model:[{name:'Model',id:request.model}]};
 const pending=[];
 for(let i=0;i<32;i++){
  const id='agent-'+i;
  directory.agent.push({id,name:'Member'});
  pending.push(stats.begin({...request,agent:id})!);
 }
 stats.begin({...request,agent:'overflow'})!({input:10,output:4});
 directory.agent[2]!.name='Member · 1';
 const identified=stats.read('week',directory).agents;
 assert.equal(identified.find(r=>r.kind==='other')?.requests,1);
 assert.equal(new Set(identified.map(r=>r.name)).size,identified.length);
 for(const finish of pending)finish({input:2,output:0});
 const again=stats.begin({...request,agent:'agent-0'})!;
 advance(day);
 for(let i=32;i<39;i++){
  const id='agent-'+i;
  directory.agent.push({id,name:'Member'});
  stats.begin({...request,agent:id})!({input:0,output:0});
 }
 assert.equal(stats.totals.identified('agent').length,32);
 assert.equal(stats.read('week').agents.length,2);
 directory.agent[0]!.name='New name';
 const view=stats.read('week',directory);
 assert.equal(view.agents.find(r=>r.name==='New name')?.requests,2);
 assert.equal(view.agents.find(r=>r.kind==='other')?.requests,8);
 assert.ok(view.flags&quality.merged);
 directory.agent.shift();
 const unavailable=stats.read('week',{...directory,incomplete:['agent']});
 assert.equal(unavailable.agents.find(r=>r.kind==='unknown')?.requests,2);
 assert.equal(stats.totals.identified('agent').length,32);
 const revoked=stats.read('week',directory);
 assert.ok(revoked.flags&quality.identity);
 assert.equal(stats.totals.identified('agent').length,31);
 again({input:100,output:2});
 assert.equal(stats.read('week',directory).usage.reported,view.usage.reported);
 assert.equal(revoked.agents.find(r=>r.kind==='unknown')?.requests,2);
 db.close();
});
test('calendar rollovers use the configured civil day and daily retention is bounded',()=>{
 assert.equal(localDay(Date.parse('2026-03-09T04:20:00Z'),'America/New_York')-
  localDay(Date.parse('2026-03-08T05:20:00Z'),'America/New_York'),1);
 const {db,stats,advance}=setup();
 for(let n=0;n<401;n++){
  advance(day);
  stats.begin(request)!({input:200,output:40,cached:100});
  stats.incoming();
  stats.activity('draft');
 }
 assert.equal(stats.read('all').usage.cached,40100);
 assert.equal(stats.read('quarter').usage.cached,9000);
 for(const table of tables){
  assert.ok(Number(db.prepare(`SELECT count(distinct day) AS n FROM ${table}_totals`).get()?.n)<=367);
 }
 stats.close();db.close();
});

test('provider counts remain unknown for incompatible, partial, conflicting, estimated or out-of-range reports',async()=>{
 const {kteamInclusiveUsage:inclusive,kteamSplitUsage:split,KTeamChatUsage}=await import('../runtime-core/src/ai/runtime/kteam-usage.js');
 const base={prompt_tokens:20,completion_tokens:4};
 const full={...base,prompt_tokens_details:{cached_tokens:10},prompt_cache_hit_tokens:10,prompt_cache_miss_tokens:10};
 const usage={input:20,output:4};
 for(const bad of [undefined,null,{},[],{prompt_tokens:0},{...base,total_tokens:25},{...full,estimated:true},
  ...[undefined,null,-1,1.1,Infinity,Number.MAX_SAFE_INTEGER,'5'].map(prompt_tokens=>({...full,prompt_tokens}))]){
  assert.equal(inclusive(bad),undefined);
 }
 for(const extra of [{prompt_cache_hit_tokens:9},{prompt_cache_miss_tokens:11},{cache_read_input_tokens:'10'},
  {cache_creation_input_tokens:14},{cached_tokens:-1},{cached_tokens:NaN}]){
  assert.deepEqual(inclusive({...full,...extra}),usage);
 }
 assert.deepEqual(inclusive({...full,cache_creation_input_tokens:0}),{...usage,cached:10,written:0});
 assert.deepEqual(inclusive({...base,prompt_cache_hit_tokens:0}),{...usage,cached:0});
 assert.deepEqual(inclusive({input_tokens:20,output_tokens:4,output_tokens_details:{reasoning_tokens:4}},'responses'),usage);
 const first={input_tokens:1,cache_read_input_tokens:17,cache_creation_input_tokens:2};
 assert.deepEqual(split(first,{output_tokens:4}),{...usage,cached:17,written:2});
 assert.equal(split(first,{output_tokens:4,input_tokens:5}),undefined);
 assert.equal(split({input_tokens:20},{output_tokens:4}),undefined);
 const intermediate=new KTeamChatUsage();
 const differential=new KTeamChatUsage();
 for(let i=1;i<=100;i++){
  intermediate.observe('stream',{prompt_tokens:20,completion_tokens:10*i},false,false);
  differential.observe('other',{prompt_tokens:20,completion_tokens_delta:10},i===100,false);
 }
 assert.equal(differential.final(),undefined);
 assert.equal(intermediate.final(),undefined);
 intermediate.observe('stream',{prompt_tokens:20,completion_tokens:1000},true,false);
 assert.deepEqual(intermediate.final(),{input:20,output:1000});
 const partial=new KTeamChatUsage();
 partial.observe('a',full,false,false);
 partial.observe('a',null,true,false);
 assert.equal(partial.final(),undefined);
 partial.observe('a',full,false,true);
 assert.deepEqual(partial.final(),{...usage,cached:10});
 partial.observe('b',full,false,true);
 assert.equal(partial.final(),undefined);
 const ambiguous=new KTeamChatUsage();
 ambiguous.observe('x',full,true,false);
 ambiguous.observe('x',{...base,prompt_tokens:32},false,true);
 assert.equal(ambiguous.final(),undefined);
 const duplicate=new KTeamChatUsage();
 duplicate.observe('r',base,true,false);
 duplicate.observe('r',{...full,cache_creation_input_tokens:1},false,true);
 duplicate.observe('r',{...base,cached_tokens:9,cache_creation_input_tokens:1},false,true);
 duplicate.observe('r',{...full,cache_creation_input_tokens:1},false,true);
 assert.deepEqual(duplicate.final(),{...usage,written:1});
 const disagreement=new KTeamChatUsage();
 disagreement.observe('s',{...full,prompt_cache_hit_tokens:9},true,false);
 disagreement.observe('s',full,false,true);
 assert.deepEqual(disagreement.final(),usage);
 const repeat=new KTeamChatUsage();
 repeat.observe('t',base,true,false);
 repeat.observe('t',full,false,true);
 repeat.observe('t',full,false,true);
 assert.deepEqual(repeat.final(),{...usage,cached:10});
});
test('group evidence is transactional and a resumed researcher changes one result, not the number of goals',async()=>{
 const root=privateTempDir(join(tmpdir(),'work-results-'));
 let store=new TeamStore(root);
 try{
  let stats=store.startInsights();
  stats.change({...stats.read('all'),action:'enable',confirmed:true});
  const roomId='group',originId='question',members=['reader','reviewer'];
  store.configure({roomId,goal:'fixture',kind:'group',mode:'auto',paused:false,quiet:false,revision:0,maxRuns:32,dailyCalls:99},0);
  const binding={modelId:'fixture',kind:'xiaok-hosted' as const,model:'fixture',fingerprint:'frozen',revision:1};
  for(const botId of members)store.bind({...binding,botId});
  await wait(10);
  store.prepareSubmission('first',roomId,'fixture',{});
  submittedFrom('first',false,()=>store.completeSubmission('first',originId));
  const source=store.job('job-'+originId);
  queueGroupDiscussion(store,source,{mode:'research',members,stages:[],reason:'test'});
  const job=(id:string)=>store.jobs(roomId).find(j=>j.groupResponse?.botId===id);
  const finish=(j:any)=>{
   const botId=j.groupResponse.botId;
   store.save({...j,state:'delivered',finishedAt:new Date().toISOString(),results:[{botId,messageId:'answer-'+botId,taskRef:'task-'+botId}]});
  };
  const reviewer=job('reviewer');
  finish(reviewer);
  assert.equal(stats.read('all').work.length,0);
  const at=new Date().toISOString(),code='iteration_budget_exhausted';
  const failed={...job('reader'),state:'blocked',reason:code,activeBotId:'reader',finishedAt:at,
   failure:{code,evidence:'captured',phase:'tool',at},executionScope:{binding,profileRevision:1},
   toolTrace:[{name:'read',state:'completed',result:'evidence'}]};
  assert.throws(()=>store.transaction(()=>{store.save(failed);throw Error('rollback');}),/rollback/);
  assert.equal(stats.read('all').work.length,0);
  store.save(failed);store.save(failed);
  const partial=stats.read('all');
  assert.equal(partial.activities.group,1);
  assert.equal(partial.work.length,1);
  assert.equal(partial.work[0]?.partial,1);
  assert.equal(partial.work[0]?.subject,'answers');
  reviewExhaustedResearch(store);
  store.close();store=new TeamStore(root);stats=store.startInsights();
  reviewExhaustedResearch(store);
  const continuation=store.jobs(roomId).filter(j=>j.groupResponse?.researchSummaryOf===failed.id);
  assert.equal(continuation.length,1);
  finish(continuation[0]);
  const recap={id:'recap',roomId,originId,trigger:'group-response',
   groupResponse:{botId:'reviewer',sourceJobId:source.id,mode:'discussion',researchClosure:{roleRevision:1}}};
  store.enqueueFollowup(recap);finish(store.job(recap.id));
  const result=stats.read('all');
  assert.equal(result.state,'running');
  assert.equal(result.work.length,1);
  assert.equal(result.work[0]?.partial,0);
  assert.equal(result.work[0]?.success,1);
  assert.equal(result.activities.group,1);
  assert.ok(result.flags&quality.corrected);
  // Erasing a confirmed receipt differs from resuming the same work.
  // Freeze at the last verified totals instead of subtracting or replaying.
  store.save({...store.job(reviewer.id),state:'blocked',reason:'handoff_wait_expired',results:[],failure:undefined});
  const frozen=stats.read('all');
  assert.equal(frozen.state,'frozen');
  assert.ok(frozen.flags&quality.storage);
  assert.deepEqual(frozen.work,result.work);
  assert.equal(frozen.activities.group,1);
 }finally{store.close();rmSync(root,{recursive:true,force:true});}
});

test('inconsistent independent usage totals cannot be served as a valid snapshot',()=>{
 const {db,stats}=setup();
 try{
  stats.begin(request)!({input:40,output:5,cached:20});
  db.exec('UPDATE model_totals SET output=output+1 WHERE day=0');
  assert.throws(()=>stats.read('all'),/insight_totals_inconsistent/);
  assert.equal(stats.read('today').usage.output,5);
 }finally{stats.close();db.close();}
});
