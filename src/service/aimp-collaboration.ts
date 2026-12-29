import {randomBytes} from 'node:crypto';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {fields,KTeamError,record,text} from '../errors.js';
import {collaborationFailure} from '../protocol/aimp-collab-failure.js';
import type {CollaborationJob,CollaborationView} from '../protocol/aimp-network.js';
import {plainAimpText} from './aimp-assistant-turn.js';
import {planSources,validPlanSources} from './aimp-plan-sources.js';
import {presentReview} from './aimp-review.js';
import {collaborationSummary} from './aimp-synthesis.js';
import type {AimpNetwork} from './aimp-network.js';

const prefix='AIMP-COLLAB/1\n';
const lifetime=30*60*1000;
const slots=['a','b'] as const;
const terminal=new Set(['complete','failed','cancelled']);
type Delivery=CollaborationJob&{
 scope:string;grants:string[];envelopes:unknown[];inFlight?:string;planRetry?:boolean;
};
type Transport=Pick<AimpNetwork,'noticeScope'|'collaborationAuthority'|'verifiedCollaboration'|'sendCollaboration'>;
type Turn=(body:string,signal:AbortSignal,purpose:'plan'|'summary')=>Promise<string>;
const peers=(job:Delivery)=>job.members.map(m=>m.address);
const thread=(job:Delivery,index:number)=>'collab_'+job.id+'_'+slots[index];

const repair='上次分工未通过校验，请根据原始目标重新拆分。只返回 {"a":"…","b":"…"} 两个不同的单行短句，无其他字符、转义或代码块。';

function safePlanText(value:string){
 try{return plainAimpText(value);}
 catch{throw new KTeamError('aimp_plan_unsafe');}
}

// Only a completed, safe but malformed answer permits one fresh planning turn.
// Do not send an invalid answer back into the prompt or keep it in the journal.
function parsePlan(value:string){
 if(!value.trim())return;
 const raw=safePlanText(value);
 const fenced=/^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(raw);
 const json=fenced?.[1]??raw;
 let plan:Record<string,unknown>;
 try{plan=record(JSON.parse(json));}
 catch{return;}
 const entries=Object.entries(plan);
 const tasks=new Map<string,string>();
 for(const [key,part] of entries){
  if(typeof part==='string'&&part.trim())tasks.set(key.toLowerCase(),safePlanText(part));
 }
 if(entries.length!==2||entries.some(([k])=>!/^[ab]$/i.test(k)))return;
 // JSON.parse collapses duplicate object keys. A two-string plan must
 // have exactly four JSON string tokens including the two field names.
 if(json.match(/"(?:[^"\\]|\\.)*"/gu)?.length!==4)return;
 const a=tasks.get('a'),b=tasks.get('b');
 if(!a||!b||a.length>600||b.length>600||a===b)return;
 return [a,b];
}
function planFailure(err:unknown){
 const code=err instanceof KTeamError?err.code:'';
 if(code==='aimp_plan_unsafe')return '分工未通过安全校验，已停止处理，未外发。';
 if(code==='aimp_plan_source')return '小K重新分工后仍引用了目标中没有的资料段，未外发。';
 if(code==='aimp_plan_format')return '小K自动重新分工后仍未得到两份有效且不同的分工，未外发。';
 if(code==='aimp_stale')return '任务已过期或当前授权发生变化，已停止分工，未外发。';
 return '小K的分工请求未取得确定结果，已停止处理，未外发。';
}
function assignment(job:Delivery,i:number){
 const body=prefix+JSON.stringify({id:job.id,kind:'assign',slot:slots[i],peer:job.members[1-i]!.address,
  goal:job.goal,task:job.members[i]!.task,until:job.until});
 if(body.length>4000)throw new KTeamError('aimp_oversize');
 return body;
}
function result(job:Delivery,i:number,body:string){
 if(!body.startsWith(prefix))return;
 try{
  const data=record(JSON.parse(body.slice(prefix.length)));
  fields(data,['id','kind','slot','draft','review','revision']);
  if(data.id!==job.id||data.kind!=='result'||data.slot!==slots[i])return;
  const part=(k:string)=>plainAimpText(text(data[k],k,1600));
  return {draft:part('draft'),review:part('review'),revision:part('revision')};
 }catch{return;}
}

// A device-local AIMP delivery journal, separate from team/project tasks. Only
// a local owner action creates a row. Network events can only fill one slot.
import type {WorkInsights} from './insights/collector.js';
export class AimpCollaboration{
 private readonly db:DatabaseSync;
 private current?:Delivery;
 private pending?:Promise<void>;
 private controller?:AbortController;
 private closed=false;
 constructor(root:string,private network:Transport,private turn:Turn,private available:()=>boolean,
   private changed:()=>void,private now:()=>number=Date.now,private insights?:WorkInsights){
  this.db=new DatabaseSync(join(root,'aimp-collaboration.sqlite'));
  this.db.exec(`PRAGMA busy_timeout=3000;
   CREATE TABLE IF NOT EXISTS deliveries(id TEXT PRIMARY KEY,scope TEXT NOT NULL,created INTEGER NOT NULL,
    active INTEGER NOT NULL,data TEXT NOT NULL);`);
  const row=this.db.prepare('SELECT data FROM deliveries WHERE active=1 ORDER BY created DESC LIMIT 1').get();
  if(row){
   const job:Delivery=JSON.parse(String(row.data));
   this.current=job;
   // We cannot tell whether a model request or an external send reached its destination.
   if(job.inFlight)this.fail(job,'上次操作中断，结果待核对。未自动重发。');
  }
 }
 private persist(job:Delivery,definite=false){
  const active=!terminal.has(job.phase);
  const unresolved=!!job.inFlight||job.members.some(member=>member.sent&&!member.revision);
  const closing=!active&&this.insights?.running&&this.db.prepare('SELECT 1 FROM deliveries WHERE id=? AND scope=? AND active=1').get(job.id,job.scope);
  if(!active){
   job.envelopes=[];
   delete job.inFlight;
  }
  this.db.prepare('INSERT OR REPLACE INTO deliveries VALUES(?,?,?,?,?)')
   .run(job.id,job.scope,job.created,Number(active),JSON.stringify(job));
  if(closing&&this.network.noticeScope()===job.scope){
   const outcome=job.phase==='complete'?'jointSuccess':
    job.phase==='cancelled'&&!unresolved?'jointCancelled':
    definite?(job.members.some(m=>m.revision)?'jointPartial':'jointFailed'):'jointUnverified';
   this.insights?.joint(outcome,job.created);
  }
  if(!active&&this.current===job)this.current=undefined;
  this.changed();
 }
 private list():CollaborationView{
  const scope=this.network.noticeScope();
  if(!scope)return {jobs:[]};
  const jobs=this.db.prepare('SELECT data FROM deliveries WHERE scope=? ORDER BY created DESC LIMIT 20').all(scope)
   .map(row=>{
    const {id,created,until,goal,members,phase,summary,error}=JSON.parse(String(row.data)) as Delivery;
    return {id,created,until,goal,members,phase,summary:summary?presentReview(goal,summary):summary,error};
   });
  return {jobs};
 }
 private live(job:Delivery){
  return !this.closed&&this.current===job&&job.until>this.now()&&this.network.noticeScope()===job.scope&&this.available();
 }
 private fail(job:Delivery,reason:string,definite=false){
  if(this.current!==job||this.closed)return;
  job.phase='failed';
  job.error=reason;
  this.persist(job,definite);
 }
 async action(input:unknown):Promise<CollaborationView>{
  const args=record(input);
  if(args.action==='list'){
   fields(args,['action']);
   return this.list();
  }
  if(args.action==='cancel'){
   fields(args,['action','id']);
   const job=this.current;
   if(!job||args.id!==job.id||this.network.noticeScope()!==job.scope)throw new KTeamError('aimp_stale',409);
   job.phase='cancelled';
   job.error='已停止本机后续操作。已发出的工作可能仍在远端完成。';
   this.persist(job);
   this.controller?.abort();
   return this.list();
  }
  if(args.action!=='start')throw new KTeamError('aimp_invalid_action');
  fields(args,['action','revision','peers','goal']);
  const check=()=>{
   if(this.current||this.closed)throw new KTeamError('aimp_busy',409);
   if(!this.available())throw new KTeamError('aimp_assistant_unavailable',503);
  };
  check();
  const goal=plainAimpText(text(args.goal,'goal',2000));
  if(!Array.isArray(args.peers)||args.peers.length!==2)throw new KTeamError('aimp_invalid_peers');
  const addresses=args.peers.map(a=>text(a,'address',138));
  if(new Set(addresses).size!==2)throw new KTeamError('aimp_invalid_peers');
  const {scope,grants}=await this.network.collaborationAuthority(addresses,text(args.revision,'revision'));
  check();
  const created=this.now();
  const job:Delivery={scope,grants,created,goal,until:created+lifetime,id:randomBytes(16).toString('hex'),
    phase:'planning',members:addresses.map(address=>({address})),envelopes:[]};
  this.current=job;
  this.persist(job);
  void this.drain().catch(()=>{});
  return this.list();
 }
 // Claim a validated delivery before the network inbox sends the ACK. An
 // unavailable directory must not turn an unverified delivery into a result.
 async receive(scope:string,from:string,key:string,outer:unknown){
  const job=this.current;
  if(!job||job.scope!==scope||this.closed||job.until<=this.now())return;
  if(job.inFlight?.startsWith('send'))throw new KTeamError('aimp_busy',409);
  const i=job.members.findIndex((m,n)=>m.sent&&m.address===from&&thread(job,n)===key);
  if(i<0||job.envelopes[i])return;
  const signedAt=Date.parse(String(record(outer).sent_at));
  if(signedAt>this.now()&&signedAt<=this.now()+60000)throw new KTeamError('aimp_clock_skew',409);
  const verified=await this.network.verifiedCollaboration(scope,from,outer,job.grants[i]!);
  if(this.closed||job!==this.current||!verified||verified.from!==from||verified.thread!==key||
    verified.sentAt<job.created-60000||verified.sentAt>=job.until||job.envelopes[i])return;
  const content=result(job,i,verified.body);
  if(!content){
   const failure=collaborationFailure(verified.body,job.id,slots[i]!);
   if(!failure)return;
   // Failure ends the whole job immediately. Recheck both owner links,
   // exact grants and devices here, since no synthesis preflight will run.
   const auth=await this.network.collaborationAuthority(peers(job),undefined,job.grants);
   if(!this.live(job)||auth.scope!==scope||job.envelopes[i]||this.now()>=verified.expiresAt)return;
   if(job.inFlight?.startsWith('send'))throw new KTeamError('aimp_busy',409);
   return this.fail(job,from+' 在'+failure,true);
  }
  Object.assign(job.members[i]!,content);
  job.envelopes[i]=outer;
  this.persist(job);
 }
 drain(){
  if(!this.current||this.closed)return Promise.resolve();
  if(!this.pending){
   const job=this.current;
   this.controller=new AbortController();
   this.pending=this.advance(job,this.controller.signal).catch(err=>{
    if(!job.inFlight&&err instanceof KTeamError&&['aimp_busy','aimp_unreachable'].includes(err.code))return;
    const reason=job.inFlight?.startsWith('send')?'外发结果不确定，请核对投递记录。未自动重发。'
     :job.inFlight==='plan'?planFailure(err)
     :job.inFlight==='summary'?'汇总未完成，已保留两份交付。':'授权、关联或设备发生变化，已停止协作。';
    this.fail(job,reason,job.inFlight==='plan'||job.inFlight==='summary');
   }).finally(()=>{this.pending=undefined;this.controller=undefined;});
  }
  return this.pending;
 }
 private async advance(job:Delivery,signal:AbortSignal):Promise<void>{
  if(!this.live(job))return this.fail(job,'任务已到期或小K不可用，已停止后续操作。');
  if(job.phase==='waiting'&&!job.members.every(m=>m.revision))return;
  const auth=await this.network.collaborationAuthority(peers(job),undefined,job.grants);
  if(!this.live(job)||auth.scope!==job.scope)throw new KTeamError('aimp_stale');
  if(job.phase==='planning'){
   if(job.inFlight||job.members.some(m=>m.sent||m.task))throw new KTeamError('aimp_stale');
   job.inFlight='plan';this.persist(job);
   const labels=planSources(job.goal);
   const input=JSON.stringify({goal:job.goal,participants:peers(job),sourceLabels:labels.length?labels:undefined,repair:job.planRetry?repair:undefined});
   let plan:string[]|undefined;
   try{plan=parsePlan(await this.turn(input,signal,'plan'));}
   catch(err){if(!(err instanceof KTeamError&&err.code==='aimp_plan_empty'))throw err;}
   if(!this.live(job)||signal.aborted)throw new KTeamError('aimp_stale');
   if(!plan||!validPlanSources(labels,plan)){
    if(job.planRetry)throw new KTeamError(plan?'aimp_plan_source':'aimp_plan_format');
    // Only this boundary is restartable. An outstanding model call on either
    // attempt keeps its in-flight marker and is never replayed after a crash.
    job.planRetry=true;delete job.inFlight;this.persist(job);
    return this.advance(job,signal);
   }
   for(const [i,task] of plan.entries())job.members[i]!.task=task;
   // Validate both payloads before dispatching the first one.
   assignment(job,0);assignment(job,1);
   delete job.inFlight;job.phase='dispatching';this.persist(job);
  }
  if(job.phase==='dispatching'){
   // A journal created before this check may already have a partial dispatch.
   if(!validPlanSources(planSources(job.goal),job.members.map(m=>m.task!)))
    return this.fail(job,'分工引用了目标中没有的资料段，已停止后续派发。',true);
   for(const [i,member] of job.members.entries()){
    if(member.sent)continue;
    const success=await this.network.sendCollaboration(job.scope,peers(job),job.grants,i,thread(job,i),assignment(job,i),()=>{
     if(!this.live(job)||member.sent||job.inFlight)return false;
     job.inFlight='send-'+i;this.persist(job);
     return true;
    });
    if(!this.live(job)||!success||!job.inFlight)throw new KTeamError('aimp_uncertain');
    member.sent=true;
    delete job.inFlight;this.persist(job);
   }
   job.phase='waiting';this.persist(job);
  }
  if(!job.members.every(m=>m.sent&&m.revision))return;
  const recheck=async()=>{
   const verified=await Promise.all(job.members.map((m,i)=>this.network.verifiedCollaboration(job.scope,m.address,job.envelopes[i],job.grants[i]!)));
   if(!verified.every((v,i)=>v&&v.from===job.members[i]!.address&&v.thread===thread(job,i)&&result(job,i,v.body)))
    throw new KTeamError('aimp_invalid_response');
   const current=await this.network.collaborationAuthority(peers(job),undefined,job.grants);
   if(!this.live(job)||current.scope!==job.scope)throw new KTeamError('aimp_stale');
  };
  await recheck();
  job.phase='summarizing';job.inFlight='summary';this.persist(job);
  const synthesis=collaborationSummary(job);
  const summary=synthesis.render(await this.turn(synthesis.input,signal,'summary'));
  await recheck();
  job.summary=summary;job.phase='complete';this.persist(job);
 }
 async close(){
  this.closed=true;
  this.controller?.abort();
  await this.pending?.catch(()=>{});
  this.db.close();
 }
}
