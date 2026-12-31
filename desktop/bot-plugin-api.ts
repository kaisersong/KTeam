import {randomUUID} from 'node:crypto';
import {API_VERSION,SCHEMA_VERSION} from '../src/service/api-version.js';
import {botHeaderCapability,type BotPluginApply,type BotPluginChange,type BotPluginOpen,type BotPluginsView,
 type BotPluginTarget,type BotPluginPreview,type BotPluginSurface} from '../src/protocol/bot-plugins.js';

type Call=(route:string,value?:unknown)=>Promise<any>;
function changed():never{throw Error('bot_plugin_changed');}

/** A header belongs to one selected conversation in this desktop window. Settings reads never replace it. */
export function botPluginAPI(call:Call){
 const windowId=randomUUID();
 let navigation=0,header:BotPluginsView|undefined;
 async function request<T>(route:'view'|'header'|'preview'|'apply'|'open',
  input:BotPluginTarget|BotPluginChange|BotPluginApply|BotPluginOpen,generation?:number):Promise<T>{
  const h=await call('/v1/handshake');
  if(h?.product!=='KTeam'||h.clientId!=='kteam-main'||h.access!=='read_write'||h.apiVersion!==API_VERSION||
    h.schemaVersion!==SCHEMA_VERSION||!h.instanceId||!Number.isSafeInteger(h.ownerEpoch)||
    !Array.isArray(h.capabilities)||!h.capabilities.includes(botHeaderCapability))throw Error('client_upgrade_required');
  const stamp={instanceId:h.instanceId,ownerEpoch:h.ownerEpoch};
  if(route!=='view'&&route!=='header'&&(!('instanceId' in input)||input.instanceId!==stamp.instanceId||
    input.ownerEpoch!==stamp.ownerEpoch))changed();
  if(generation!==undefined&&navigation!==generation)changed();
  if('windowId' in input)throw Error('unknown_field');
  const session=route==='header'||route==='open'?{windowId}:{};
  const result=await call('/v1/app/bot-plugins/'+route,{...input,...stamp,...session});
  if(generation!==undefined&&navigation!==generation)changed();
  return result;
 }
 return {
  getBotPlugins:(input:BotPluginTarget)=>request<BotPluginsView>('view',input),
  previewBotPluginChange:(input:BotPluginChange)=>request<BotPluginPreview>('preview',input),
  applyBotPluginChange:async(input:BotPluginApply)=>{
   const result=await request<BotPluginsView>('apply',input);
   if(header?.botId===result.botId&&header.revision<result.revision){header=undefined;navigation++;}
   return result;
  },
  listBotHeader:async(input:Required<BotPluginTarget>|null)=>{
   const generation=++navigation;
   header=undefined;
   if(input===null)return null;
   const result=await request<BotPluginsView>('header',input,generation);
   if(generation!==navigation||result.botId!==input.botId||result.roomId!==input.roomId)changed();
   header=result;
   return result;
  },
  openBotHeader:async(input:BotPluginOpen)=>{
   const view=header;
   if(!view||view.botId!==input.botId||view.roomId!==input.roomId||!Object.values(view.references).includes(input.reference))changed();
   const result=await request<BotPluginSurface>('open',input,navigation);
   if(view!==header||result.botId!==view.botId||result.roomId!==view.roomId||result.revision!==view.revision||result.scope!==view.scope)changed();
   return result;
  },
 };
}
