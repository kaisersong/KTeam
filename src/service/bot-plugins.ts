import {createHash,randomUUID} from 'node:crypto';
import type {Upstreams} from '../adapters/upstream.js';
import {KTeamError,fields,record,text} from '../errors.js';
import {initialBotLayout,officialPlugins,validateBotLayout} from '../plugins/official/catalog.js';
import type {BotPluginLayout,BotPluginPreview,BotPluginStamp,BotPluginSurface,BotPluginsView} from '../protocol/bot-plugins.js';
import {TeamPlugins} from './team-plugins.js';
import {isDirectoryMember} from './member-directory.js';
import type {TeamStore} from './team-store.js';

type Context={botId:string;roomId:string;assistant:boolean;key:string;scope:string;registry:ReturnType<TeamPlugins['catalog']>};
type LinkState={revision:number;layout:BotPluginLayout;digests:Record<string,string>};
type Receipt={hash:string;result:LinkState};
type MenuRef={scope:string;revision:number;key:string;expires:number};
type Preview={hash:string;expires:number};
type RoomBinding={members:{botId:string}[];kind:string;title:string;goal:string};
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const base=['instanceId','ownerEpoch','botId','roomId'];
const change=[...base,'scope','expectedRevision','requestId','layout'];
function stale():never{throw new KTeamError('bot_plugin_changed',409);}
function forbidden():never{throw new KTeamError('bot_plugin_forbidden',403);}

/** Only reachable by the authenticated local desktop principal. No transcript or model context is read. */
export class BotPlugins {
 private readonly displayed=new Map<string,{botId:string;roomId:string;handle:string;ref:MenuRef}>();
 private readonly windows=new Map<string,Map<string,MenuRef>>();
 readonly team:TeamPlugins;
 private changes=0;
 get version(){return this.stamp.instanceId+':'+this.changes;}
 private readonly previews=new Map<string,Preview>();
 constructor(private readonly store:TeamStore,private readonly upstream:Upstreams,
  private readonly stamp:BotPluginStamp,private readonly now=Date.now,private readonly notify?:()=>void){
  this.team=new TeamPlugins(store,stamp,now,()=>{this.changes++;this.displayed.clear();this.windows.clear();this.previews.clear();this.notify?.();});
 }

 private async context(input:Record<string,unknown>,allowCanonical=false):Promise<Context>{
  if(input.instanceId!==this.stamp.instanceId||input.ownerEpoch!==this.stamp.ownerEpoch)stale();
  const botId=text(input.botId,'bot_id'),installation=this.store.installationId();
  const assistantOp=this.store.operation('assistant:'+installation);
  const assistant=assistantOp?.status==='complete'&&assistantOp.receipt?.botId===botId;
  const canonical=assistant?assistantOp.receipt.roomId:this.store.state<{roomId:string}>('direct-room:'+botId)?.roomId;
  if(allowCanonical&&input.roomId===undefined&&!canonical)throw new KTeamError('bot_plugin_needs_room',409);
  const roomId=text(allowCanonical&&input.roomId===undefined?canonical:input.roomId,'room_id');
  const local=()=>{
   const settings=this.store.settings(roomId),binding=this.store.state<RoomBinding>('conversation:'+roomId);
   // An assistant can also have a normal direct conversation. Only the assistant may own an assistant room.
   const personal=settings?.kind==='direct'||(assistant&&settings?.kind==='assistant');
   if(!settings||!personal||!binding||binding.kind!==settings.kind||
      binding.members.length!==1||binding.members[0]?.botId!==botId||this.store.state('deleted-conversation:'+roomId)||
      this.store.state('source-changing:'+botId))forbidden();
   return {revision:settings.revision,binding};
  };
  const before=local();
  const [snapshot,directory]=await Promise.all([this.upstream.membership(roomId),this.upstream.listBots()]);
  const {room,members}=snapshot as {room:any;members:any[]};
  const active=members.filter(member=>member.status==='active');
  const agent=(directory.agents as any[]).find(value=>value.id===botId&&!value.archivedAt);
  if(!agent||!(assistant?this.store.binding(botId):isDirectoryMember(this.store,agent))||
     room?.roomId!==roomId||room.status!=='active'||room.title!==before.binding.title||room.description!==before.binding.goal||
     active.length!==2||!active.some(member=>member.role==='owner'&&member.subject?.kind==='user'&&member.subject.userId==='user.local')||
     !active.some(member=>member.subject?.kind==='agent'&&member.subject.logicalAgentId===botId))forbidden();
  if(hash(local())!==hash(before))stale();
  const key='bot-header:v1:'+hash([installation,'user.local',botId]);
  const registry=this.team.catalog();
  const scope=hash([this.stamp,'kteam-main',key,roomId,before.revision,room.revision,
   active.map(member=>[member.subject.kind,member.role,member.membershipRevision]).sort(),officialPlugins.digest,registry.revision]);
  return {botId,roomId,assistant,key,scope,registry};
 }

 private current(ctx:Context):LinkState{
  if(ctx.registry!==this.team.catalog())stale();
  const state=this.store.state<LinkState>(ctx.key);
  if(!state){
   const defaults=initialBotLayout(ctx.assistant);
   const entries=defaults.entries.filter(item=>ctx.registry.routes.get(item.key)?.digest===officialPlugins.routes.get(item.key)?.digest);
   return {revision:0,layout:{entries,pinned:entries.map(entry=>entry.key)},digests:{}};
  }
  // A changed menu, view or provider no longer matches the previous association.
  const entries=state.layout.entries.filter(entry=>state.digests[entry.key]&&state.digests[entry.key]===ctx.registry.routes.get(entry.key)?.digest);
  const pinned=state.layout.pinned.filter(key=>entries.some(entry=>entry.key===key));
  return {...state,layout:validateBotLayout({entries,pinned},ctx.registry.routes)};
 }

 private view(ctx:Context,state:LinkState,refs?:Map<string,MenuRef>):BotPluginsView{
  const {revision,layout}=state,references:Record<string,string>={};
  if(refs){
   for(const entry of layout.entries){
    const reference=randomUUID();
    refs.set(reference,{scope:ctx.scope,revision,key:entry.key,expires:this.now()+5*60_000});
    references[entry.key]=reference;
   }
  }
  return {ok:true,...this.stamp,roomId:ctx.roomId,botId:ctx.botId,scope:ctx.scope,revision,layout,
   catalog:ctx.registry.catalog,references,...(refs?{menuVersion:this.version}:{})};
 }

 async list(value:unknown,header:boolean){
  const input=record(value);
  fields(input,header?[...base,'windowId']:base);
  if(!header){
   const ctx=await this.context(input,true);
   return this.view(ctx,this.current(ctx));
  }
  const windowId=text(input.windowId,'window_id',64),refs=new Map<string,MenuRef>();
  const active=this.displayed.get(windowId);
  if(active&&(active.botId!==input.botId||active.roomId!==input.roomId))this.displayed.delete(windowId);
  this.windows.delete(windowId);
  if(this.windows.size>=16){
   const oldest=this.windows.keys().next().value!;
   this.windows.delete(oldest);this.displayed.delete(oldest);
  }
  this.windows.set(windowId,refs);
  const ctx=await this.context(input);
  if(this.windows.get(windowId)!==refs)stale();
  return this.view(ctx,this.current(ctx),refs);
 }

 async preview(value:unknown):Promise<BotPluginPreview>{
  const input=record(value);
  fields(input,change);
  const ctx=await this.context(input);
  const {layout,fingerprint}=this.proposal(input,ctx);
  if(input.expectedRevision!==this.current(ctx).revision)stale();
  const previewId=randomUUID();
  for(const [key,preview] of this.previews)if(preview.expires<=this.now()||this.previews.size>=64)this.previews.delete(key);
  this.previews.set(previewId,{hash:fingerprint,expires:this.now()+60_000});
  return {ok:true,previewId,layout};
 }

 private proposal(input:Record<string,unknown>,ctx:Context){
  const requestId=text(input.requestId,'request_id',128);
  if(input.scope!==ctx.scope||!Number.isSafeInteger(input.expectedRevision)||ctx.registry!==this.team.catalog())stale();
  const layout=validateBotLayout(input.layout,ctx.registry.routes);
  const fingerprint=hash([ctx.scope,requestId,input.expectedRevision,layout]);
  return {layout,fingerprint,receiptKey:ctx.key+':receipt:'+hash(requestId)};
 }

 async apply(value:unknown):Promise<BotPluginsView>{
  const input=record(value);
  fields(input,[...change,'previewId']);
  const ctx=await this.context(input);
  const {layout,fingerprint,receiptKey}=this.proposal(input,ctx),previewId=text(input.previewId,'preview_id',64);
  const result=this.store.transaction(()=>{
   const receipt=this.store.state<Receipt>(receiptKey);
   if(receipt){
    if(receipt.hash!==fingerprint)stale();
    return {applied:false,view:this.view(ctx,receipt.result)};
   }
   const preview=this.previews.get(previewId),current=this.current(ctx);
   if(!preview||preview.hash!==fingerprint||preview.expires<=this.now()||input.expectedRevision!==current.revision)stale();
   this.previews.delete(previewId);
   const digests=Object.fromEntries(layout.entries.map(entry=>[entry.key,ctx.registry.routes.get(entry.key)!.digest]));
   const result={revision:current.revision+1,layout,digests};
   this.store.setState(ctx.key,result);
   this.store.setState(receiptKey,{hash:fingerprint,result});
   return {applied:true,view:this.view(ctx,result)};
  });
  if(result.applied){this.changes++;this.notify?.();}
  return result.view;
 }

 async open(value:unknown):Promise<BotPluginSurface>{
  const input=record(value);
  fields(input,[...base,'reference','windowId']);
  const windowId=text(input.windowId,'window_id',64);
  const reference=text(input.reference,'reference',64),ref=this.windows.get(windowId)?.get(reference);
  if(!ref)stale();
  const ctx=await this.context(input),{revision,layout}=this.current(ctx);
  const route=ctx.registry.routes.get(ref.key);
  if(this.windows.get(windowId)?.get(reference)!==ref||ref.scope!==ctx.scope||ref.revision!==revision||!route||
    !layout.entries.some(entry=>entry.key===ref.key))stale();
  if(ref.expires<=this.now())throw new KTeamError('bot_plugin_expired',409);
  const result={ok:true as const,roomId:ctx.roomId,botId:ctx.botId,revision,scope:ctx.scope};
  this.displayed.delete(windowId);
  if(route.operation!=='team_page')return {...result,operation:route.operation,workspace:route.workspace};
  const handle=randomUUID();
  this.displayed.set(windowId,{handle,botId:ctx.botId,roomId:ctx.roomId,ref});
  return {...result,operation:route.operation,page:route.page,handle};
 }

 // The menu's five-minute ticket is checked on open. A visible form can remain open longer.
 // Closing, switching rooms, changing a link or replacing a package invalidates its independent handle.
 private shown(value:unknown){
  const input=record(value);
  fields(input,[...base,'handle','windowId']);
  const windowId=text(input.windowId,'window_id',64);
  const active=this.displayed.get(windowId);
  if(!active||active.handle!==input.handle||active.roomId!==input.roomId||active.botId!==input.botId||
     input.instanceId!==this.stamp.instanceId||input.ownerEpoch!==this.stamp.ownerEpoch)stale();
  return {input,windowId,active};
 }
 dismiss(value:unknown){
  const {windowId}=this.shown(value);
  this.displayed.delete(windowId);
 }
 async page(value:unknown){
  const {input,windowId,active}=this.shown(value);
  const ctx=await this.context(input),{revision,layout}=this.current(ctx);
  const {ref}=active,route=ctx.registry.routes.get(ref.key);
  if(this.displayed.get(windowId)!==active||ctx.scope!==ref.scope||revision!==ref.revision||
     !layout.entries.some(entry=>entry.key===ref.key)||route?.operation!=='team_page')stale();
  return route.page;
 }
}
