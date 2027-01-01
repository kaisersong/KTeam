import {randomUUID} from 'node:crypto';
import {KTeamError} from '../src/errors.js';
import {teamPluginAPI} from './team-plugin-api.js';
import {officialPluginCapability} from '../src/protocol/official-plugins.js';
import {teamPluginCapability,teamWasmCapability,type TeamPageTarget} from '../src/protocol/team-plugins.js';
import {API_VERSION,SCHEMA_VERSION} from '../src/service/api-version.js';
import {botHeaderCapability,type BotPluginApply,type BotPluginChange,type BotPluginOpen,type BotPluginsView,
 type BotPluginTarget,type BotPluginPreview,type BotPluginSurface} from '../src/protocol/bot-plugins.js';

type Call=(route:string,value?:unknown)=>Promise<any>;
function changed():never{throw new KTeamError('bot_plugin_changed',409);}

/** A header belongs to one selected conversation in this desktop window. Settings reads never replace it. */
export function botPluginAPI(call:Call,pick?:(kind:'team'|'rows')=>Promise<unknown>){
 const windowId=randomUUID();
 let navigation=0,header:BotPluginsView|undefined;
 let page:(TeamPageTarget&{instanceId:string;ownerEpoch:number})|undefined;
 const handshake=async(team=false,wasm=false,official=false)=>{
  const h=await call('/v1/handshake');
  if(h?.product!=='KTeam'||h.clientId!=='kteam-main'||h.access!=='read_write'||h.apiVersion!==API_VERSION||
    h.schemaVersion!==SCHEMA_VERSION||!h.instanceId||!Number.isSafeInteger(h.ownerEpoch)||
    !Array.isArray(h.capabilities)||!h.capabilities.includes(botHeaderCapability))throw new KTeamError('client_upgrade_required',409);
  if(team&&!h.capabilities.includes(teamPluginCapability))throw new KTeamError('client_upgrade_required',409);
  if(wasm&&!h.capabilities.includes(teamWasmCapability))throw new KTeamError('client_upgrade_required',409);
  if(official&&!h.capabilities.includes(officialPluginCapability))throw new KTeamError('client_upgrade_required',409);
  return {instanceId:h.instanceId as string,ownerEpoch:h.ownerEpoch as number};
 };
 function proof(target:TeamPageTarget){
  if(!page||!header||page.handle!==target.handle||page.key!==target.key||page.scope!==target.scope||header.scope!==target.scope||
    page.revision!==target.revision||header.revision!==target.revision||header.botId!==target.botId||header.roomId!==target.roomId||
    !header.references[target.key])changed();
  const {instanceId,ownerEpoch,roomId,botId}=header;
  return {instanceId,ownerEpoch,roomId,botId,windowId,handle:page.handle};
 }
 async function dismiss(target:TeamPageTarget){
  if(!page||page.handle!==target.handle)return;
  const {instanceId,ownerEpoch,roomId,botId,handle}=page;
  const ticket={windowId,instanceId,ownerEpoch,roomId,botId,handle};
  page=undefined;
  await call('/v1/app/team-plugins/dismiss',{proof:ticket});
 }
 async function request<T>(route:'view'|'header'|'preview'|'apply'|'open',
  input:BotPluginTarget|BotPluginChange|BotPluginApply|BotPluginOpen,generation?:number):Promise<T>{
  const stamp=await handshake();
  if(route!=='view'&&route!=='header'&&(!('instanceId' in input)||input.instanceId!==stamp.instanceId||
    input.ownerEpoch!==stamp.ownerEpoch))changed();
  if(generation!==undefined&&navigation!==generation)changed();
  if('windowId' in input)throw new KTeamError('unknown_field');
  const session=route==='header'||route==='open'?{windowId}:{};
  const result=await call('/v1/app/bot-plugins/'+route,{...input,...stamp,...session});
  if(generation!==undefined&&navigation!==generation)changed();
  return result;
 }
 return {
  ...teamPluginAPI(call,windowId,(wasm,official)=>handshake(true,wasm,official),proof,pick),
  closeTeamPage:dismiss,
  getBotPlugins:(input:BotPluginTarget)=>request<BotPluginsView>('view',input),
  previewBotPluginChange:(input:BotPluginChange)=>request<BotPluginPreview>('preview',input),
  applyBotPluginChange:async(input:BotPluginApply)=>{
   const result=await request<BotPluginsView>('apply',input);
   if(header?.botId===result.botId&&header.revision<result.revision){header=undefined;navigation++;}
   return result;
  },
  listBotHeader:async(input:Required<BotPluginTarget>|null)=>{
   const generation=++navigation;
   if(page&&(!input||page.botId!==input.botId||page.roomId!==input.roomId))void dismiss(page).catch(()=>{});
   header=undefined;
   if(input===null){page=undefined;return null;}
   const result=await request<BotPluginsView>('header',input,generation);
   if(generation!==navigation||result.botId!==input.botId||result.roomId!==input.roomId)changed();
   if(page&&(page.scope!==result.scope||page.revision!==result.revision))page=undefined;
   header=result;
   return result;
  },
  openBotHeader:async(input:BotPluginOpen)=>{
   const view=header;
   if(!view||view.botId!==input.botId||view.roomId!==input.roomId||!Object.values(view.references).includes(input.reference))changed();
   const result=await request<BotPluginSurface>('open',input,navigation);
   if(view!==header||result.botId!==view.botId||result.roomId!==view.roomId||result.revision!==view.revision||result.scope!==view.scope)changed();
   page=result.operation==='team_page'?{key:result.page.key,handle:result.handle,instanceId:view.instanceId,ownerEpoch:view.ownerEpoch,
    botId:result.botId,roomId:result.roomId,scope:result.scope,revision:result.revision}:undefined;
   return result;
  },
 };
}
