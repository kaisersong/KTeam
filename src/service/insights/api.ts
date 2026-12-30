import {join} from 'node:path';
import {KTeamError,fields,record} from '../../errors.js';
import type {Upstreams} from '../../adapters/upstream.js';
import {insightRanges,subjects,origins,outcomes,type InsightLookup,type InsightControl,type InsightRange,type InsightResults} from '../../protocol/work-insights.js';
import {sharedRuntime} from '../../runtime/native.js';
import type {AimpNetwork} from '../aimp-network.js';
import type {ConversationService} from '../conversation.js';
import type {TeamStore} from '../team-store.js';
import {liveEndpoint} from '../voice-live.js';
import {modelRoute,type InsightDirectory} from './identity.js';
import {workContribution} from './work.js';
import {windowFor} from './snapshot.js';
import {dateLabel,localDay} from './tables.js';

function target(base:string):'local'|'remote'{
 return ['localhost','127.0.0.1','[::1]'].includes(new URL(base).hostname)?'local':'remote';
}
/** No model activation or credential lookup. A failed directory read must never be treated as a deletion. */
async function models(){
 const core=await sharedRuntime();
 const config=new core.ProtectedJsonFile(join(core.getConfigDir(),'config.json')).readPublic().value;
 if(!config?.models)return;
 const rows:Required<InsightDirectory>['model']=[];
 let incomplete=false;
 for(const key of Object.keys(config.models)){
  try{
   const entry=config.models[key];
   const binding=core.resolveRuntimeModelBinding(config,key,false);
   const name=entry.label||binding.wireModel;
   const id=modelRoute(binding);
   if(!id||typeof name!=='string'){incomplete=true;continue;}
   const route=target(binding.baseUrl);
   rows.push({id,name,route});
   const live=liveEndpoint(config,key,new URL(binding.baseUrl).origin);
   if(live)rows.push({id:JSON.stringify(['realtime',live.url,live.model]),name:live.model,route});
  }catch{incomplete=true;}
 }
 try{
  const decision=core.resolveSystemOneConfig(config);
  if(decision.model&&decision.baseUrl)rows.push({name:decision.model,
   id:JSON.stringify(['decision',decision.baseUrl,decision.model]),route:target(decision.baseUrl)});
 }catch{incomplete=true;}
 if(config.kimDecision?.enabled)rows.push({name:'本机判断模型',route:'local',
  id:JSON.stringify(['kim',config.kimDecision.baseUrl??'http://127.0.0.1:8765'])});
 return {rows,incomplete};
}
type Host={ownerEpoch:number;instanceId:string};
const hostFields=['ownerEpoch','instanceId'];
const versionFields=[...hostFields,'generation','version'];
export class InsightsAPI {
 constructor(private store:TeamStore,private upstream:Upstreams,private conversations:ConversationService,
  private network:AimpNetwork,private stamp:Host){}
 private get stats(){return this.store.insights!;}
 private async directory():Promise<InsightDirectory>{
  const directory:InsightDirectory={};
  if(this.stats.totals.control().state==='off')return directory;
  const revision=this.stats.slots.revision;
  const [bots,routes]=await Promise.allSettled([this.upstream.listBots(),models()]);
  if(this.stats.slots.revision!==revision)return {};
  if(bots.status==='fulfilled'&&Array.isArray(bots.value.agents)){
   directory.agent=bots.value.agents.flatMap(b=>b&&!b.archivedAt&&typeof b.id==='string'&&
     typeof b.name==='string'&&this.store.binding(b.id)?[{id:b.id,name:b.name}]:[]);
  }
  if(routes.status==='fulfilled'&&routes.value){
   directory.model=routes.value.rows;
   if(routes.value.incomplete)directory.incomplete=['model'];
  }
  return directory;
 }
 // Resolve the short lived network proof after all asynchronous lookups, immediately before use.
 private peers(directory:InsightDirectory){
  try{directory.peer=this.network.insightDirectory();}catch{/* no names without the host-owned session */}
  return directory;
 }
 async reconcile(){
  try{
   const before=this.stats.totals.control();
   if(!before.since)return;
   const current=await this.directory();
   this.current(before);
   this.stats.reconcile(this.peers(current));
  }catch{/* Revalidate again when the owner opens the view. No stale directory cache. */}
 }
 private current(input:Pick<InsightControl,'version'|'generation'>){
  const c=this.stats.totals.control();
  if(c.version!==input.version||c.generation!==input.generation)throw new KTeamError('insight_revision_changed',409);
  return c;
 }
 async handle(route:string,value:unknown){
  const v=record(value);
  if(v.ownerEpoch!==this.stamp.ownerEpoch||v.instanceId!==this.stamp.instanceId)throw new KTeamError('insight_host_changed',409);
  if(route!=='read'&&(!Number.isSafeInteger(v.version)||!Number.isSafeInteger(v.generation)))throw new KTeamError('insight_revision_changed',409);
  const stamp={...this.stamp,version:v.version as number,generation:v.generation as number};
  if(route==='change'){
   fields(v,[...versionFields,'action','confirmed']);
   if(v.confirmed!==true)throw new KTeamError('insight_confirmation_required');
   this.stats.change({...stamp,action:v.action as InsightControl['action'],confirmed:v.confirmed});
   return {ok:true};
  }
  if(!insightRanges.includes(v.range as InsightRange))throw new KTeamError('insight_range_invalid');
  if(route==='read'){
   fields(v,[...hostFields,'range']);
   const before=this.stats.totals.control();
   const directory=await this.directory();
   this.current(before);
   const data=this.stats.read(v.range as InsightRange,this.peers(directory));
   const until=data.peers.some(row=>row.kind==='named')?this.network.insightNamesUntil:undefined;
   return {...this.stamp,...data,...(until?{peerNamesUntil:until}:{})};
  }
  if(route==='lookup'){
   fields(v,[...versionFields,'range','origin','subject','outcome','cursor','focus']);
   return this.lookup({...v,...stamp} as InsightLookup);
  }
  throw new KTeamError('route_not_found',404);
 }
 /** Page directly over the existing business records. No history repair, recovery, inbox or read markers. */
 private async lookup(input:InsightLookup):Promise<InsightResults>{
  if(!subjects.includes(input.subject)||!outcomes.includes(input.outcome)||
     input.origin!==undefined&&!origins.includes(input.origin)||
     [input.cursor,input.focus].some(n=>n!==undefined&&(!Number.isSafeInteger(n)||n<=0))||
     input.focus!==undefined&&input.cursor!==undefined)throw new KTeamError('insight_filter_invalid');
  const c=this.current(input);
  const items:InsightResults['items']=[];
  if(!c.since||c.state==='frozen')return {items};
  const {from,end,begin}=windowFor(c,input.range);
  const start=input.range==='all'?begin:from;
  const rows=this.store.insightRoots(input.cursor,input.focus);
  let cursor:number|undefined;
  for(const row of rows){
   const {roomId,originId,jobId,position}=row;
   if(items.length>=10){cursor=position+1;break;}
   if(this.store.state('deleted-conversation:'+roomId))continue;
   try{
    const root=workContribution(this.store,roomId,originId),value=root?.result;
    if(!root||root.createdAt<=c.segment||root.rootId!==jobId||!value||value.at>c.asOf||
       value.outcome!==input.outcome||input.origin&&input.origin!==value.origin||input.subject!==value.subject)continue;
    const date=localDay(value.at,c.zone);
    if(date<start||date>end)continue;
    const job=this.store.job(jobId);
    await this.conversations.owner(roomId);
    const message=job.routine?undefined:(await this.conversations.message(roomId,originId)).message as any;
    if(!job.routine&&(message?.messageId!==originId||message?.sender?.kind!=='user'||message?.sender?.userId!=='user.local'))continue;
    const raw=job.routine?.name??message?.text;
    if(typeof raw!=='string'||!raw.trim())continue;
    const text=(await sharedRuntime()).redactSecrets(raw).text.slice(0,input.focus?4096:120);
    await this.conversations.owner(roomId);
    if(this.store.state('deleted-conversation:'+roomId)||
       JSON.stringify(workContribution(this.store,roomId,originId))!==JSON.stringify(root))continue;
    items.push({position,date:dateLabel(date),origin:value.origin,title:text,reason:value.reason});
   }catch{/* Revoked or unavailable records cannot be reconstructed from counters. */}
  }
  this.current(input);
  if(!cursor&&rows.length===60)cursor=rows.at(-1)?.position;
  return {items,...(cursor?{cursor}:{})};
 }
}
