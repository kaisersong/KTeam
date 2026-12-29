import {createHash,randomUUID} from 'node:crypto';
import {KTeamError} from '../errors.js';
import type {DailyItem,DailySource} from '../protocol/assistant-daily-types.js';
import type {DailyPreparedReply,DailyReplyStyle} from '../protocol/assistant-daily-card.js';
import type {TeamStore} from './team-store.js';
import {dailyReplyKey,dailyReplyReceipt} from './assistant-daily-replies.js';
import {simpleReply} from './assistant-reply-intent.js';
import {continuedDirectChat} from './assistant-message-attention.js';

type Identity={roomId:string;botId:string};
const prefKey='assistant-daily-reply-style';
const cacheKey=(room:string)=>'assistant-style-candidates:'+room;
type Preference={revision:number;scope?:string;botId?:string;roomId?:string};
type Entry={itemId:string;expires:number;request:string;scope:string;result?:DailyPreparedReply;retryOf?:string;continued?:true};
type Records=Record<string,Entry>;
const hash=(input:unknown)=>createHash('sha256').update(JSON.stringify(input)).digest('hex');
const horizon=86400000;
const consent=(store:TeamStore)=>store.state<Preference>(prefKey)??{revision:0};

// An account, destination or model change requires a new explicit opt-in.
// The revision sent to the renderer is opaque and contains no account information.
function configuration(store:TeamStore,{roomId,botId}:Identity){
 const pref=consent(store),binding=store.binding(botId),team=store.settings(roomId);
 const config=store.state<{config:{sources:DailySource[];paused?:boolean}}>('assistant-daily-plan')?.config;
 const accounts=[...new Set(config?.sources.filter(s=>s.kind==='yzj-message'&&!s.provider)
  .map(s=>JSON.stringify([s.account,s.revision])))].sort();
 const available=!!accounts.length&&binding?.kind==='xiaok-hosted'&&team?.kind==='assistant'&&team.delivery!=='external-agent';
 const scope=available?hash([roomId,botId,binding.modelId,binding.fingerprint,binding.revision,accounts]):undefined;
 const revision=hash([pref.revision,scope]);
 const view:DailyReplyStyle={revision,enabled:!!scope&&pref.scope===scope,available,model:available?binding.model:undefined};
 return {scope,view,paused:!!config?.paused||!!team?.paused||store.workPaused()};
}

export function replyStyle(store:TeamStore,identity:Identity,change?:{enabled:boolean;expectedRevision:string}){
 if(!change)return configuration(store,identity).view;
 return store.transaction(()=>{
  const {scope,view}=configuration(store,identity);
  if(view.revision!==change.expectedRevision)throw new KTeamError('daily_reply_style_changed',409);
  if(change.enabled&&!view.available)throw new KTeamError('daily_reply_model_unavailable',409);
  if(view.enabled!==change.enabled){
   const revision=consent(store).revision+1;
   store.setState(prefKey,change.enabled?{...identity,revision,scope}:{revision});
  }
  return configuration(store,identity).view;
 });
}

function granted(store:TeamStore,roomId:string){
 const {botId,roomId:room,scope}=consent(store);
 if(!botId||roomId!==room||!scope)return;
 const {view,paused}=configuration(store,{roomId,botId});
 if(view.enabled&&!paused&&!store.state('source-changing:'+botId))return {botId,roomId,scope,revision:view.revision};
}
const read=(store:TeamStore,roomId:string)=>store.state<Records>(cacheKey(roomId))??{};
const running=new Set<string>();
export function preparedReplies(store:TeamStore,roomId:string,now=Date.now()){
 const grant=granted(store,roomId),rows=grant?read(store,roomId):{};
 return ({key,itemId}:{key:string;itemId:string}):DailyPreparedReply|undefined=>{
  const row=rows[key];
  if(!row||row.itemId!==itemId||row.expires<=now||row.scope!==grant?.scope)return;
  if(row.continued)return {state:'continued'};
  return row.result??{state:running.has(row.request)?'drafting':'unknown'};
 };
}

export function automaticTarget(item:DailyItem,now:number){
 const a=item.messageAttention,kind=item.replyTarget?.kind;
 if(item.source.kind!=='yzj-message'||item.source.provider||!a||!item.originalId||!kind||kind==='organizer'||
    a.kind==='follow-up'||continuedDirectChat(item)||!(a.at<=now&&a.at>now-horizon)||simpleReply(a)||item.messageReview?.priority==='digest')return;
 if(kind==='group'&&!item.messageSignals?.addressed&&!item.messageSignals?.reply)return;
 const key=dailyReplyKey(item);
 if(key)return {key,itemId:item.id,expires:a.at+horizon};
}

type Prepare=(id:string,botId:string,check:()=>void,claim:()=>void)=>Promise<{text:string;choices?:string[];localFallback?:boolean;styleApplied?:boolean}>;

/** One bounded, serial reader of the latest confirmed scan. Rendering a card never dispatches a model. */
export class AutomaticReplies{
 private active?:Promise<void>;
 private pending=new Map<string,{item:DailyItem;room:string;retry?:string}>();
 private current?:string;
 constructor(private store:TeamStore,private now:()=>number,private eligible:(item:DailyItem,room:string)=>boolean,
  private prepare:Prepare){}
 enqueue(room:string,items:DailyItem[],continuedKeys:string[]=[]){
  const grant=granted(this.store,room);
  if(!grant&&!continuedKeys.length)return;
  const rows=read(this.store,room),now=this.now();
  let changed=false;
  const retire=(key:string)=>{
   this.pending.delete(key);
   const row=rows[key];
   if(row&&!row.continued){row.continued=true;changed=true;}
  };
  for(const key of continuedKeys)retire(key);
  for(const item of items){
   if(continuedDirectChat(item)){
    const key=dailyReplyKey(item);
    if(key)retire(key);
    continue;
   }
   if(!grant)continue;
   const target=automaticTarget(item,now);
   if(!target||this.current===target.key||rows[target.key]||this.pending.has(target.key))continue;
   this.pending.set(target.key,{room,item});
  }
  if(changed)this.store.setState(cacheKey(room),rows);
  if(grant)this.start();
 }
 // Only a separately confirmed replacement may supersede an unknown attempt.
 // The revision binds the consent, the exact message and the previous claim.
 retryRevision(room:string,item:DailyItem){
  const grant=granted(this.store,room),now=this.now(),target=automaticTarget(item,now);
  if(!grant||!target||!this.eligible(item,room))return;
  const prior=read(this.store,room)[target.key];
  if(!prior||prior.scope!==grant.scope||prior.itemId!==item.id||prior.expires!==target.expires||
     prior.continued||prior.retryOf||running.has(prior.request)||prior.result&&prior.result.state!=='unknown'||
     dailyReplyReceipt(this.store,room,target))return;
  return hash([grant.revision,prior.request,target.key,item.id,item.source.revision,item.messageAttention]);
 }
 retry(room:string,item:DailyItem,revision:string){
  const target=automaticTarget(item,this.now());
  if(!target||!revision||this.retryRevision(room,item)!==revision)throw new KTeamError('daily_reply_changed',409);
  if(this.current===target.key||this.pending.has(target.key))throw new KTeamError('daily_reply_already_requested',409);
  this.pending.set(target.key,{room,item,retry:revision});
  this.start();
 }
 private start(){
  if(!this.active&&this.pending.size){
   this.active=this.drain().finally(()=>{this.active=undefined;this.start();});
  }
 }
 private async drain(){
  while(this.pending.size){
   const [key,{item,room,retry}]=this.pending.entries().next().value!;
   this.pending.delete(key);
   this.current=key;
   // Preflight failures don't break scanning. Once a request has been claimed,
   // an interrupted call remains unknown, including across host restarts.
   try{await this.generate(room,item,key,retry);}catch{ /* keep local suggestions */ }
   finally{this.current=undefined;}
  }
 }
 private async generate(room:string,item:DailyItem,key:string,retry?:string){
  const grant=granted(this.store,room);
  if(!grant||(retry?this.retryRevision(room,item)!==retry:read(this.store,room)[key]))return;
  const request=randomUUID();
  const validate=()=>{
   if(granted(this.store,room)?.revision!==grant.revision||!this.eligible(item,room)||
      automaticTarget(item,this.now())?.key!==key||dailyReplyReceipt(this.store,room,{key}))
    throw new KTeamError('daily_reply_changed',409);
  };
  validate();
  const claim=()=>this.store.transaction(()=>{
   validate();
   const rows=read(this.store,room);
   const prior=rows[key];
   if(retry?this.retryRevision(room,item)!==retry:prior)throw new KTeamError('daily_reply_already_requested',409);
   for(const [id,entry] of Object.entries(rows))if(entry.expires<=this.now())delete rows[id];
   rows[key]={request,scope:grant.scope,itemId:item.id,expires:item.messageAttention!.at+horizon,...(prior?{retryOf:prior.request}:{})};
   this.store.setState(cacheKey(room),rows);
  });
  let timeout=false;
  running.add(request);
  try{
   const result=await this.prepare(item.id,grant.botId,validate,claim);
   validate();
   this.store.transaction(()=>{
    const rows=read(this.store,room),row=rows[key];
    if(row?.request!==request||row.continued)throw new KTeamError('daily_reply_changed',409);
    row.result={state:result.localFallback?'local':'ready',choices:result.choices??[result.text],
     ...(result.styleApplied&&!result.localFallback?{styleApplied:true}:{})};
    this.store.setState(cacheKey(room),rows);
   });
  }catch(error){
   timeout=error instanceof KTeamError&&error.code==='daily_reply_draft_timeout';
   throw error;
  }finally{
   running.delete(request);
   const rows=read(this.store,room),row=rows[key];
   if(row?.request===request&&!row.result){
    row.result=timeout?{state:'unknown',timeout:true}:{state:'unknown'};
    this.store.setState(cacheKey(room),rows);
   }
  }
 }
 cancel(){this.pending.clear();}
 async idle(){while(this.active)await this.active;}
}
