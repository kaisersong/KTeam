import {activityAge,peerActivity,recentActivity,type ActivityImpulse} from '../../../src/protocol/group-activity';
import type {PeerExchange} from '../../../src/protocol/peer-exchange';

type Direction='request'|'result'|'consult'|'reply';
export type GestureImpulse=Omit<ActivityImpulse,'kind'>&{kind:ActivityImpulse['kind']|'wake';handoff?:Direction};
export type ScheduledImpulse=GestureImpulse&{start:number;end:number};
const duration={done:740,wake:1080,group:1520,peer:1380};

// The active beat stays on screen. Keep two upcoming turns, favouring
// actual speakers and deliveries over a nod or wake-up on a busy feed.
export function schedule(queued:ScheduledImpulse[],events:GestureImpulse[],now:number){
 const active=queued.filter(e=>e.end>now&&recentActivity(e.at,now));
 if(!events.length)return active.length===queued.length?queued:active;
 const next=active.filter(e=>e.start<=now);
 const pending=active.filter(e=>e.start>now) as GestureImpulse[];
 const seen=new Set(active.map(e=>e.id));
 for(const e of events){
  if(!recentActivity(e.at,now)||seen.has(e.id))continue;
  pending.push(e);
  seen.add(e.id);
 }
 pending.sort((a,b)=>a.at-b.at);
 const important=pending.filter(e=>e.kind==='group'||e.kind==='peer');
 const beats=important.length?important:pending;
 for(const event of beats.slice(next.length? -2:-3)){
  const start=next.at(-1)?.end??now,end=Math.min(start+duration[event.kind],event.at+activityAge);
  if(end-start>=330)next.push({...event,start,end});
 }
 return next;
}

type PeerSummary=Pick<PeerExchange,'id'|'originId'|'rootJobId'|'participantIds'|'messageCount'>;
type Baseline=PeerSummary&{deliveryIds:string[]};
function lines(exchange:PeerExchange){
 return [
  ...(exchange.handoffs??[]).map(({messageId,at,from,to,kind})=>({id:messageId,at,from,to,kind})),
  ...exchange.deliveries??[],
 ];
}
function summary(exchange:PeerExchange):Baseline{
 const {id,originId,rootJobId,participantIds,messageCount}=exchange;
 return {id,originId,rootJobId,participantIds,messageCount,deliveryIds:lines(exchange).map(line=>line.id)};
}

// Absence in a previous, successful query of this origin establishes zero.
// Never infer a direction from the ordering of participants or from a count.
export function peerGestures(previous:Baseline|PeerExchange|undefined,next:PeerExchange,members:Set<string>,now:number,since?:number):GestureImpulse[]{
 if(!previous&&since===undefined||previous&&previous.rootJobId!==next.rootJobId||next.state==='unknown'||next.sentTo)return [];
 const before=previous?('deliveryIds' in previous?previous:summary(previous)):{...summary(next),messageCount:0,deliveryIds:[]};
 const event=peerActivity(before,next,members,now);
 if(!event)return [];
 const old=new Set(before.deliveryIds);
 const fresh=lines(next).filter(line=>!old.has(line.id));
 const neutral=previous?[event]:[];
 if(!fresh.length||fresh.length!==next.messageCount-before.messageCount||new Set(fresh.map(line=>line.id)).size!==fresh.length)return neutral;
 const directed:GestureImpulse[]=[];
 for(const line of fresh){
  if(!line.id||line.from===line.to||!event.bots.includes(line.from)||!event.bots.includes(line.to)||
    !['request','result','consult','reply'].includes(line.kind))return neutral;
  const at=Date.parse(line.at??'');
  if(!recentActivity(at,now)||since!==undefined&&at<since)continue;
  directed.push({...event,id:'delivery/'+next.id+'/'+line.id,at,bots:[line.from,line.to],handoff:line.kind});
 }
 return directed.length?directed.sort((a,b)=>a.at-b.at).slice(-2):neutral;
}

/** Only retain counts and opaque identifiers. Clear a failed read before establishing a new baseline. */
export class PeerActivityReader{
 private summaries=new Map<string,Baseline>();
 private observations=new Map<string,number>();
 private consumed=new Set<string>();
 retains(event:GestureImpulse,next:ReadonlyMap<string,PeerExchange>){
  if(!event.exchangeId)return true;
  const before=this.summaries.get(event.exchangeId),after=next.get(event.exchangeId);
  return !!before&&!!after&&after.state!=='unknown'&&!after.sentTo&&after.id===before.id&&
   after.rootJobId===before.rootJobId&&after.originId===before.originId&&after.messageCount>=before.messageCount&&
   after.participantIds.length===2&&event.bots.every(id=>after.participantIds.includes(id));
 }
 reset(){
  this.summaries.clear();
  this.observations.clear();
  this.consumed.clear();
 }
 read(origins:ReadonlySet<string>,next:ReadonlyMap<string,PeerExchange>,members:Set<string>,at:number,now:number,live:boolean){
  const events:GestureImpulse[]=[];
  for(const id of this.summaries.keys())if(!next.has(id))this.summaries.delete(id);
  for(const exchange of next.values()){
   if(!origins.has(exchange.originId))continue;
   const previous=this.summaries.get(exchange.id);
   const since=this.observations.get(exchange.originId);
   if(live&&at>0&&recentActivity(at,now)&&since!==undefined){
    const fresh=peerGestures(previous,exchange,members,now,since);
    for(const event of fresh)if(!this.consumed.has(event.id)){
     events.push(event);
     this.consumed.add(event.id);
     if(this.consumed.size>256)this.consumed.delete(this.consumed.values().next().value!);
    }
   }
   this.summaries.set(exchange.id,summary(exchange));
  }
  for(const id of origins){
   this.observations.delete(id);
   if(at>0)this.observations.set(id,at);
   if(this.observations.size>100)this.observations.delete(this.observations.keys().next().value!);
  }
  return events.filter(e=>e.bots.every(id=>members.has(id))).sort((a,b)=>a.at-b.at).slice(-2);
 }
}
