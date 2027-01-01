import {z} from 'zod';
import {KTeamError} from '../../errors.js';
import {canonical} from '../../protocol/json.js';
import type {OfficialId,OfficialWorkspace} from '../../protocol/official-plugins.js';
import {registrations} from './catalog.js';

const plain=(max:number)=>z.string().min(1).max(max).refine(s=>s.trim()===s&&!/[\p{Cc}\p{Default_Ignorable_Code_Point}]/u.test(s));
const title=plain(16);
const unique=(items:unknown[])=>new Set(items).size===items.length;
const list=z.strictObject({kind:z.enum(['urgent','next']),title,limit:z.number().int().min(1).max(50),order:z.enum(['source','deadline'])});
const block=z.union([
 list,z.strictObject({kind:z.literal('team'),title}),z.strictObject({kind:z.enum(['watches','settings'])}),
 z.strictObject({kind:z.literal('history'),title,slots:z.array(z.enum(['morning','midday','evening'])).length(3).refine(unique)})
]);
const agenda=z.strictObject({
 kind:z.literal('agenda'),empty:plain(180),
 tabs:z.array(z.strictObject({title,blocks:z.array(block).min(1).max(6)})).min(1).max(6),
 filters:z.array(z.strictObject({title,match:z.enum(['all','message','calendar','mail','news','document'])})).min(1).max(6),
 fields:z.array(z.enum(['source','deadline','reason','detail'])).min(1).max(4).refine(unique)
}).refine(({tabs,filters,fields})=>{
 const kinds=tabs.flatMap(tab=>tab.blocks.map(item=>item.kind));
 return kinds.length===6&&unique(kinds)&&unique(tabs.map(t=>t.title))&&fields.includes('source')&&
  filters[0]?.match==='all'&&unique(filters.map(f=>f.title))&&unique(filters.map(f=>f.match));
});
const graph=z.strictObject({
 kind:z.literal('graph'),empty:plain(180),
 actions:z.array(z.enum(['sources','snapshot'])).length(2).refine(unique),
 scenes:z.array(z.discriminatedUnion('mode',[
  z.strictObject({title,mode:z.literal('people'),filter:z.enum(['all','calendar','exchange'])}),
  z.strictObject({title,mode:z.literal('topics'),kinds:z.array(z.enum(['topic','message','meeting','document','tag'])).min(1).max(5).refine(unique)})
 ])).min(2).max(6)
}).refine(({scenes})=>unique(scenes.map(s=>s.title))&&scenes.some(s=>s.mode==='people'&&s.filter==='all')&&
 scenes.some(s=>s.mode==='topics'&&s.kinds.length===5));

export const officialVersion=z.string().regex(/^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/);
function invalid():never{throw new KTeamError('invalid_official_plugin');}

// A signed layout can compose approved widgets. It cannot change any action, effect,
// host contract, menu identity or navigation target, even with a valid signature.
export function readWorkspace(id:OfficialId,value:unknown):OfficialWorkspace{
 const registration=registrations.find(item=>item.id===id);
 if(!registration)invalid();
 const input=z.object({version:officialVersion,contributes:z.object({views:z.array(z.object({
  workspace:registration.operation==='brief_today'?agenda:graph
 })).length(1)})}).safeParse(value);
 if(!input.success)invalid();
 const {version,contributes:{views}}=input.data;
 const workspace=views[0]!.workspace;
 const original=registration.manifest;
 const expected={...original,version,contributes:{...original.contributes,views:original.contributes.views.map(
  ({id,title,read})=>({id,title,read,workspace}))}};
 if(canonical(value)!==canonical(expected))invalid();
 return workspace;
}
