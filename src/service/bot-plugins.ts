import {createHash,randomUUID} from 'node:crypto';
import type {Upstreams} from '../adapters/upstream.js';
import {KTeamError,fields,record,text} from '../errors.js';
import {initialBotLayout,officialPlugins,validateBotLayout} from '../plugins/official/catalog.js';
import type {BotPluginLayout,BotPluginPreview,BotPluginStamp,BotPluginSurface,BotPluginsView} from '../protocol/bot-plugins.js';
import {isDirectoryMember} from './member-directory.js';
import type {TeamStore} from './team-store.js';

type Context={botId:string;roomId:string;assistant:boolean;key:string;scope:string};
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
 private readonly windows=new Map<string,Map<string,MenuRef>>();
 private changes=0;
 get version(){return this.stamp.instanceId+':'+this.changes;}
 private readonly previews=new Map<string,Preview>();
 constructor(private readonly store:TeamStore,private readonly upstream:Upstreams,
  private readonly stamp:BotPluginStamp,private readonly now=Date.now,private readonly notify?:()=>void){}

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
  const scope=hash([this.stamp,'kteam-main',key,roomId,before.revision,room.revision,
   active.map(member=>[member.subject.kind,member.role,member.membershipRevision]).sort(),officialPlugins.digest]);
  return {botId,roomId,assistant,key,scope};
 }

 private current(ctx:Context):LinkState{
  const state=this.store.state<LinkState>(ctx.key);
  if(!state)return {revision:0,layout:initialBotLayout(ctx.assistant),digests:{}};
  // A changed menu, view or provider no longer matches the previous association.
  const entries=state.layout.entries.filter(entry=>state.digests[entry.key]&&state.digests[entry.key]===officialPlugins.routes.get(entry.key)?.digest);
  const pinned=state.layout.pinned.filter(key=>entries.some(entry=>entry.key===key));
  return {...state,layout:validateBotLayout({entries,pinned})};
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
   catalog:officialPlugins.catalog,references,...(refs?{menuVersion:this.version}:{})};
 }

 async list(value:unknown,header:boolean){
  const input=record(value);
  fields(input,header?[...base,'windowId']:base);
  if(!header){
   const ctx=await this.context(input,true);
   return this.view(ctx,this.current(ctx));
  }
  const windowId=text(input.windowId,'window_id',64),refs=new Map<string,MenuRef>();
  this.windows.delete(windowId);
  if(this.windows.size>=16)this.windows.delete(this.windows.keys().next().value!);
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
  const requestId=text(input.requestId,'request_id',128),layout=validateBotLayout(input.layout);
  if(input.scope!==ctx.scope||!Number.isSafeInteger(input.expectedRevision))stale();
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
   const digests=Object.fromEntries(layout.entries.map(entry=>[entry.key,officialPlugins.routes.get(entry.key)!.digest]));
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
  const route=officialPlugins.routes.get(ref.key);
  if(this.windows.get(windowId)?.get(reference)!==ref||ref.scope!==ctx.scope||ref.revision!==revision||!route||
    !layout.entries.some(entry=>entry.key===ref.key))stale();
  if(ref.expires<=this.now())throw new KTeamError('bot_plugin_expired',409);
  return {ok:true,operation:route.operation,roomId:ctx.roomId,botId:ctx.botId,revision,scope:ctx.scope};
 }
}
