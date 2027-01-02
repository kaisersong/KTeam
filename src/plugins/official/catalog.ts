import {createHash} from 'node:crypto';
import {z} from 'zod';
import {KTeamError} from '../../errors.js';
import {botMenuIcons,botMenuLimit,type BotPluginDescription,type BotPluginLayout,type HostView} from '../../protocol/bot-plugins.js';
import brief from './brief/manifest.json' with {type:'json'};
import nebula from './nebula/manifest.json' with {type:'json'};

// Only the product build can register a native provider. The draft importer never reaches this catalog.
type Registration={manifest:unknown;id:string;contract:string;operation:HostView};
export const registrations=[
 {manifest:brief,id:'kteam.brief',contract:'assistant.brief.v1',operation:'brief_today'},
 {manifest:nebula,id:'kteam.nebula',contract:'knowledge.nebula.v1',operation:'knowledge_nebula'},
] satisfies Registration[];
const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const id=z.string().regex(/^[a-z][a-z0-9_-]{0,47}$/);
const reserved=new Set(['语音','通话','语音通话','语音输入','会话详情','详情','信息','模型','切换模型','选择模型','模型选择','设置','插件','插件设置','更多','更多插件','管理插件','系统','审批','确认发送','确认','发送','more','settings','model','voice','call','info','details']);
export const normalize=(name:string)=>name.normalize('NFKC').replace(/\s/gu,'').toLowerCase();
export const menuTitle=z.string().refine(name=>name===name.trim()&&[...name].length<=16&&
 /^[\p{L}\p{N}][\p{L}\p{N} ·._-]*$/u.test(name)&&!/\p{Default_Ignorable_Code_Point}/u.test(name)&&!reserved.has(normalize(name)));
const title=menuTitle;
const manifestSchema=z.strictObject({
 manifestVersion:z.literal(2),hostApi:z.literal(1),id:z.string().regex(/^kteam\.[a-z][a-z0-9_-]{0,47}$/),
 name:title,version:z.string().regex(/^\d+\.\d+\.\d+$/),
 provider:z.strictObject({kind:z.literal('host'),contract:z.string()}),
 actions:z.array(z.strictObject({id,operation:z.string(),effect:z.literal('read')})).length(1),
 contributes:z.strictObject({
  views:z.array(z.strictObject({id,title,read:id,native:z.literal(true)})).min(1).max(4),
  menus:z.array(z.strictObject({id,slot:z.literal('bot.header'),title,icon:z.enum(botMenuIcons),view:id,presentation:z.literal('dialog')})).min(1).max(4)
 })
});
const layoutSchema=z.strictObject({
 entries:z.array(z.strictObject({key:z.string().max(120),title,icon:z.enum(botMenuIcons)})).max(32),
 pinned:z.array(z.string().max(120)).max(botMenuLimit)
});
function invalid():never{throw new KTeamError('invalid_official_plugin');}

export function compileOfficialPlugins(packages:Registration[]){
 const catalog:BotPluginDescription[]=[];
 const routes=new Map<string,{operation:HostView;digest:string}>();
 const names=new Map<string,string>();
 for(const item of packages){
  const result=manifestSchema.safeParse(item.manifest);
  if(!result.success)invalid();
  const manifest=result.data,{id,name,version,contributes}=manifest;
  if(id!==item.id||manifest.provider.contract!==item.contract||manifest.actions[0]!.operation!==item.operation||
     catalog.some(plugin=>plugin.id===id))invalid();
  const views=new Map(contributes.views.map(view=>[view.id,view]));
  if(views.size!==contributes.views.length)invalid();
  const menus=contributes.menus.map(menu=>{
   const key=id+'/'+menu.id,view=views.get(menu.view);
   if(!view||view.read!==manifest.actions[0]!.id||routes.has(key)||names.has(normalize(menu.title)))invalid();
   views.delete(menu.view);
   names.set(normalize(menu.title),key);
   routes.set(key,{operation:item.operation,digest:digest(manifest)});
   return {key,title:menu.title,icon:menu.icon};
  });
  if(views.size)invalid();
  catalog.push({id,name,version,menus});
 }
 return {catalog,routes,names,digest:digest([...routes])};
}

export const officialPlugins=compileOfficialPlugins(registrations);

export function validateBotLayout(value:unknown,routes:ReadonlyMap<string,unknown>=officialPlugins.routes):BotPluginLayout{
 const parsed=layoutSchema.safeParse(value);
 if(!parsed.success)throw new KTeamError('invalid_bot_plugin_layout');
 const {entries,pinned}=parsed.data,keys=new Set<string>(),titles=new Set<string>();
 for(const entry of entries){
  const name=normalize(entry.title),owner=officialPlugins.names.get(name);
  if(!routes.has(entry.key)||keys.has(entry.key)||titles.has(name)||(owner&&owner!==entry.key))
   throw new KTeamError('invalid_bot_plugin_layout');
  keys.add(entry.key);
  titles.add(name);
 }
 if(new Set(pinned).size!==pinned.length||pinned.some(key=>!keys.has(key)))throw new KTeamError('invalid_bot_plugin_layout');
 return parsed.data;
}

// Only the two previously built-in entry points are granted on first use. Installing more packages grants nothing.
const initialKeys=['kteam.brief/today','kteam.nebula/explore'];
export function initialBotLayout(assistant:boolean):BotPluginLayout{
 const entries=assistant?officialPlugins.catalog.flatMap(plugin=>plugin.menus).filter(menu=>initialKeys.includes(menu.key)):[];
 return {entries,pinned:entries.map(entry=>entry.key)};
}
