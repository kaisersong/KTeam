import {InsightWriter,type Batch} from './writer.js';
import {snapshot} from './snapshot.js';
import {localDay,RETENTION,type Dimension} from './tables.js';
import {type InsightDirectory} from './identity.js';
import {quality,type Activity,type FailureReason,type InsightRange,type Outcome,type Purpose,
 type Subject,type WorkOrigin,type Usage} from '../../protocol/work-insights.js';

export type Reading={input:number;output:number;cached?:number;written?:number};
export type Attempt={purpose:Purpose;agent?:string|null;model?:string;retry:boolean};
export type WorkResult={subject:Subject;origin:WorkOrigin;at:number;outcome:Outcome;reason?:FailureReason};
type Interaction=Exclude<Activity,'sent'|'received'|'accepted'|'rejected'|'uncertain'>;

function reported(value:Reading){
 const {input,output,cached,written}=value;
 if(![input,output,input+output].every(n=>Number.isSafeInteger(n)&&n>=0))return;
 const delta:Partial<Usage>={reported:1,input,output};
 if(cached!==undefined&&Number.isSafeInteger(cached)&&cached>=0&&cached<=input){
  Object.assign(delta,{reads:1,hits:cached>0?1:0,eligible:input,cached});
 }
 if(written!==undefined&&Number.isSafeInteger(written)&&written>=0&&written<=input){
  Object.assign(delta,{writes:1,written});
 }
 return delta;
}
function contribution(b:Batch,value:WorkResult,sign:1|-1){
 const day=localDay(value.at,b.control.zone);
 const counts={[value.outcome]:sign,...(value.outcome==='failed'?{[value.reason??'other']:sign}:{})};
 b.add('work',day,[value.subject,value.origin],counts);
 return day;
}
export class WorkInsights extends InsightWriter {
 reconcile(directory:InsightDirectory){
  try{
   this.lock(()=>{
    const c=this.totals.control();
    if(!c.since)return;
    for(const key of ['agent','model','peer'] as const){
     if(directory[key])this.slots.resolve(c,key,directory,true);
    }
   });
  }catch{this.inconsistent();}
 }
 read(range:InsightRange,directory:InsightDirectory={}){
  return this.lock(()=>snapshot(this.totals,this.current(),this.slots,range,directory));
 }
 private pending<T>(start:(batch:Batch)=>{keys:[Dimension,string][];apply:(batch:Batch,day:number,value:T)=>void}){
  const pending=this.write((b,ownsTransaction)=>{
   const receipt=start(b);
   // A savepoint can be rolled back by its caller. No callback may outlive an uncommitted attempt.
   if(!ownsTransaction){b.flag(b.control.highDay,quality.gap);return;}
   return {...receipt,generation:b.control.generation,highDay:b.control.highDay};
  });
  if(!pending)return;
  const {keys,apply,generation,highDay}=pending;
  let live=true;
  const release=this.slots.protect(keys,()=>{
   live=false;
   const c=this.totals.control();
   this.totals.mark(0,quality.gap);
   if(highDay>c.highDay-RETENTION)this.totals.mark(highDay,quality.gap);
  });
  return (value?:T)=>{
   if(!live)return;
   live=false;
   try{if(value!==undefined)this.write(batch=>apply(batch,highDay,value),generation);}
   finally{release();}
  };
 }
 begin({purpose,agent:agentId,model:modelId,retry}:Attempt){
  return this.pending<Reading>(b=>{
   const agent=this.slots.assign(b.control,'agent',agentId);
   const model=this.slots.assign(b.control,'model',modelId);
   const add=(batch:Batch,day:number,n:Partial<Usage>)=>{
    batch.add('purpose',day,[purpose],n);
    batch.add('agent',day,[agent],n);
    batch.add('model',day,[model],n);
   };
   add(b,b.control.highDay,{requests:1,retries:retry?1:0});
   return {keys:[['agent',agent],['model',model]],apply(batch,day,value){
    const delta=reported(value);
    if(delta)add(batch,day,delta);
   }};
  });
 }
 turn(botId:string,delegated=false){
  this.write(b=>{
   b.add('agent',b.control.highDay,[this.slots.assign(b.control,'agent',botId)],{turns:1});
   if(delegated)b.add('interaction',b.control.highDay,[],{delegated:1});
  });
 }
 activity(name:Interaction,startedAt?:number){
  this.write(b=>{
   if(startedAt!==undefined&&startedAt<=b.control.segment)return;
   b.add('interaction',startedAt===undefined?b.control.highDay:localDay(startedAt,b.control.zone),[],{[name]:1});
  });
 }
 incoming(id?:string){
  this.write(b=>{
   const peer=this.slots.assign(b.control,'peer',id,false);
   b.add('peer',b.control.highDay,[peer],{received:1});
   b.add('interaction',b.control.highDay,[],{received:1});
  });
 }
 outgoing(id?:string,initiated=true){
  return this.pending<'accepted'|'rejected'>(b=>{
   const peer=this.slots.assign(b.control,'peer',id,initiated);
   const add=(batch:Batch,day:number,delta:{sent?:number;uncertain:number;accepted?:number;rejected?:number})=>{
    batch.add('peer',day,[peer],delta);
    batch.add('interaction',day,[],delta);
   };
   add(b,b.control.highDay,{sent:1,uncertain:1});
   return {keys:[['peer',peer]],apply(batch,day,result){
    add(batch,day,{uncertain:-1,[result]:1});
   }};
  });
 }
 joint(name:'jointSuccess'|'jointPartial'|'jointFailed'|'jointUnverified'|'jointCancelled',created:number){
  this.write(b=>{if(created>b.control.segment)b.add('interaction',b.control.highDay,[],{[name]:1});});
 }
 /** Supplied by the business transaction. The old and new values never leave its stack. */
 result(createdAt:number,old:WorkResult|undefined,next:WorkResult|undefined){
  if(!next||JSON.stringify(old)===JSON.stringify(next))return;
  this.write(b=>{
   if(!Number.isSafeInteger(createdAt)||createdAt===b.control.segment){b.flag(b.control.highDay,quality.gap);return;}
   if(createdAt<b.control.segment)return;
   if(next.at<createdAt||next.at>b.now||old&&old.at<createdAt)throw Error('invalid_outcome_time');
   if(old)b.flag(contribution(b,old,-1),quality.corrected);
   const day=contribution(b,next,1);
   if(old)b.flag(day,quality.corrected);
  });
 }
}
