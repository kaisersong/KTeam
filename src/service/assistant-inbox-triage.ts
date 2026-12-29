import {KTeamError} from '../errors.js';
import {digest} from '../ontology/evidence.js';
import type {CommunicationContext} from '../ontology/communication.js';
import type {OntologyHost} from '../ontology/host.js';
import {isDailyDirectChats,type DailyItem,type DailySource} from '../protocol/assistant-daily-types.js';
import {decisionModels,kimBatch,systemOneChoice} from '../runtime/decision.js';
import {sharedRuntime} from '../runtime/native.js';
import {maskContacts} from './assistant-evidence-links.js';
import {transcriptExcerpt} from './assistant-message-attention.js';
import {needsClassifier,repeatedCollaboration,reviewPriority,requestFacts,requestWeight,type ModelAdvice,type ReviewTime} from './assistant-priority.js';
import {suggestedReplies} from './assistant-reply-guidance.js';
import type {TeamStore} from './team-store.js';

type ReadGraph=OntologyHost['communication'];
type Identity=()=>{roomId:string;botId:string}|undefined;
type Entry={key:string;at:number;pending?:string;advice?:ModelAdvice};
type Target={item:DailyItem;text:string;key:string;requestId:string;context?:CommunicationContext};
export type InboxScan={
 items:DailyItem[];source:DailySource;roomId:string;now:number;timeZone?:string;signal:AbortSignal;
 guard:()=>void;verify:()=>Promise<void>;
};

const choices=[
 {id:'immediate',description:'明确需要本人立即处理，有临近截止时间或明确阻塞'},
 {id:'action',description:'需要本人处理或决定，但没有马上到期的依据'},
 {id:'question',description:'普通询问，适合正常回复'},
 {id:'information',description:'知会、泛通知、寒暄、已收尾，不需要即时提醒'},
];
const direct=(item:DailyItem)=>isDailyDirectChats(item.source)||item.replyTarget?.kind==='direct';
function signals({item,context}:Target){
 const h=item.messageSignals;
 return {t_at_user:h?.addressed===true,t_reply_user:h?.reply===true,t_from_user:false,
  ctx_user_spoke:h?.spoke===true,ctx_at_user_any:h?.mentioned===true,
  sender_freq_bucket:context?.senderFrequency??0,group_user_share_bucket:context?.groupShare??0};
}
function judgeLocally(items:DailyItem[],targets:Target[],advice:Map<string,ModelAdvice>,clock:ReviewTime){
 const reviewed=new Map(targets.map(({item,key,context})=>{
  const messageReview=reviewPriority(item,context,advice.get(key),clock);
  return [item.id,{...item,urgent:messageReview.priority==='now',messageReview,suggestedReplies:suggestedReplies(item,context?.profile,advice.get(key))}];
 }));
 return items.map(item=>reviewed.get(item.id)??item);
}

export class AssistantInboxTriage{
 constructor(private store:TeamStore,private identity:Identity,private graph:ReadGraph){}
 projection(account:string){
  try{return this.graph(account);}catch{return;}
 }
 async scan(input:InboxScan){
  const {items,source,roomId,signal,now}=input;
  const clock={now,timeZone:input.timeZone??'Asia/Shanghai'};
  signal.throwIfAborted();
  input.guard();
  if(source.kind!=='yzj-message'||source.provider)return items;
  const incoming=items.filter(item=>item.messageAttention&&item.messageAttention.kind!=='follow-up'&&
   item.source.kind===source.kind&&item.source.id===source.id&&item.source.account===source.account&&
   item.source.revision===source.revision&&!item.source.provider&&item.messageAttention.at<=now);
  if(!incoming.length)return items;
  const core=await sharedRuntime();
  const model=incoming.some(item=>needsClassifier(item,clock))?await decisionModels().catch(()=>undefined):undefined;
  // Both switches may be on. A failed local classifier never redirects the
  // same private message to a remote endpoint.
  const engine=model?.kim.enabled?'kim':model?.systemOne.configured?'jev':'local';
  const stamp=digest([roomId,source.account,source.revision,engine,engine==='kim'?model?.kim:model?.systemOne]);
  let lease=this.projection(source.account);
  const owner=this.identity(),team=this.store.settings(roomId),binding=owner&&this.store.binding(owner.botId);
  const targets:Target[]=[];
  for(const item of incoming){
   const a=item.messageAttention!;
   const safe=transcriptExcerpt(a.text,text=>core.redactSecrets(text).text,180);
   if(!safe||safe!==a.text.trim())continue;
   let context:CommunicationContext|undefined;
   try{
    context=lease?.read({group:item.replyTarget?.kind==='group'?item.replyTarget.id:undefined,
     peerKey:item.messageSignals?.peerKey,at:a.at,text:safe});
   }catch{
    lease=undefined;
    for(const t of targets)t.context=undefined;
   }
   const text=maskContacts(safe);
   const requestId=digest([roomId,source.account,item.replyTarget?.id??source.id,item.originalId??item.id,a.at,text]);
   const key=digest([stamp,requestId,item.messageSignals,
    context&&[context.senderFrequency,context.groupShare,repeatedCollaboration(context),context.sharedTopic]]);
   targets.push({item,key,context,text,requestId});
  }
  signal.throwIfAborted();
  input.guard();
  const advice=new Map<string,ModelAdvice>();
  if(!targets.length||engine==='local'||!owner||!binding||!team||team.kind!=='assistant'||team.roomId!==owner.roomId||
    team.paused||team.quiet||team.delivery==='external-agent'||this.store.state('source-changing:'+owner.botId))
   return judgeLocally(items,targets,advice,clock);
  const guard=async()=>{
   signal.throwIfAborted();
   input.guard();
   const current=this.identity(),settings=this.store.settings(roomId);
   if(current?.roomId!==roomId||current.botId!==owner.botId||!settings||settings.revision!==team.revision||
      settings.kind!=='assistant'||settings.paused||settings.quiet||this.store.workPaused()||
      this.store.state<{enabled:boolean}>('assistant-proactivity')?.enabled===false||
      this.store.state('source-changing:'+owner.botId)||this.store.binding(owner.botId)?.revision!==binding.revision)
    throw new KTeamError('assistant_scope_changed',409);
  };
  await guard();
  const cacheKey='assistant-inbox-decisions:'+digest([roomId,source.account]);
  const load=()=>new Map((this.store.state<Entry[]>(cacheKey)??[]).filter(e=>e.at>=now-7*86400000).map(e=>[e.key,e]));
  let cache=load();
  const unknown=()=>new Set([...cache.values()].map(e=>e.pending).filter(Boolean));
  const unresolved=unknown();
  const queued=new Map<string,Target>();
  for(const target of targets){
   if(!needsClassifier(target.item,clock))continue;
   const cached=cache.get(target.key);
   if(cached?.advice)advice.set(target.key,cached.advice);
   if(!cached&&!unresolved.has(target.requestId))queued.set(target.requestId,target);
  }
  const queue=[...queued.values()].sort((a,b)=>requestWeight(b.item.messageAttention!)-requestWeight(a.item.messageAttention!));
  const save=()=>this.store.setState(cacheKey,[...cache.values()].slice(-512));
  const budget={roomId,calls:0};
  let scopeFailure:unknown;
  const reserve=(batch:Target[])=>async(witness?:unknown)=>{
   try{await input.verify();await guard();}catch(error){scopeFailure=error;throw error;}
   cache=load();
   const pending=unknown();
   if(lease&&!lease.current()||batch.some(t=>cache.has(t.key)||pending.has(t.requestId)))throw new KTeamError('assistant_scope_changed',409);
   this.store.reserveCall(budget,team,false,witness);
   // A transport failure or process restart must not replay the same request.
   for(const {key,requestId} of batch)cache.set(key,{key,at:now,pending:requestId});
   save();
  };
  const completed=new Set<string>();
  const accept=(t:Target,value:ModelAdvice)=>{
   completed.add(t.key);
   advice.set(t.key,value);
  };
  try{
   if(queue.length&&engine==='kim'){
    const batch=queue.slice(0,8);
    const result=await kimBatch({insightAgent:owner.botId,insightPurpose:'proactive',windows:batch.map(t=>({group:direct(t.item)?'单聊':'工作群',target:{sender:'peer',text:t.text}})),
     signals:batch.map(signals),guard,signal,onRequest:reserve(batch)});
    if(result.state==='ready')for(const [index,t] of batch.entries()){
     const s=result.scores[index];
     if(!s){completed.add(t.key);continue;}
     accept(t,{engine:'kim',importance:s.importance.expected,urgency:s.urgency.expected,attention:s.needs_attention,
      todo:s.has_todo,threshold:result.threshold,category:s.category_top});
    }
   }else if(queue.length&&engine==='jev'){
    const short=AbortSignal.any([signal,AbortSignal.timeout(2400)]);
    for(const t of queue.slice(0,3)){
     short.throwIfAborted();
     const result=await systemOneChoice({
      inbox:true,insightAgent:owner.botId,insightPurpose:'proactive',state:{task:'只判断这条消息对收件人的重要性和时效性。仅凭协作频率不能判为紧急。',signals:requestFacts(t.item.messageAttention!,clock),
       broadcast:t.item.messageSignals?.broadcast===true,direct:direct(t.item),addressed:t.item.messageSignals?.addressed===true,subsequentSpeech:t.item.messageSignals?.laterOwn===true,
       repeatedCollaboration:repeatedCollaboration(t.context),relatedMeeting:t.context?.sharedTopic===true},
      choices,signal:short,guard,onRequest:reserve([t]),
     });
     if(result)accept(t,{engine:'jev',choice:result.chosen as Extract<ModelAdvice,{engine:'jev'}>['choice']});
    }
   }
  }catch{
   // Scope checks stay mandatory even when inference is optional.
   signal.throwIfAborted();
  }
  await guard();
  if(scopeFailure)throw scopeFailure;
  if(budget.calls){await input.verify();await guard();}
  if(lease&&!lease.current())return judgeLocally(items,targets.map(t=>({...t,context:undefined})),new Map(),clock);
  if(budget.calls){
   cache=load();
   for(const key of completed)if(cache.get(key)?.at===now)
    cache.set(key,{key,at:now,advice:advice.get(key)});
   save();
  }
  return judgeLocally(items,targets,advice,clock);
 }
}
