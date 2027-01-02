import {createHash} from 'node:crypto';
import {z} from 'zod';
import {KTeamError} from '../../errors.js';
import {botMenuIcons} from '../../protocol/bot-plugins.js';
import type {TeamInput,TeamManifest,TeamMenu,TeamPackage,TeamRow,TeamView} from '../../protocol/team-plugins.js';
import {validTeamNumber} from '../../protocol/team-plugins.js';
import {menuTitle,normalize,officialPlugins} from '../official/catalog.js';
import {moduleBytes,moduleLimit,resultLimit} from './wasm-format.js';
import {parseDataJson} from '../../protocol/json.js';

export const packageBytes=512*1024;
export const digest=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
const blocked=new Set(['prototype','constructor','__proto__',...Object.getOwnPropertyNames(Object.prototype)]);
const id=z.string().regex(/^[a-z][a-z0-9_-]{0,39}$/).refine(value=>!blocked.has(value));
const namespace=z.string().max(76).regex(/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/)
 .refine(value=>!value.startsWith('kteam.')&&!value.split('.').some(part=>blocked.has(part)));
const plain=(limit:number)=>z.string().max(limit).refine(s=>s.trim().length>0&&!/[\p{Cc}\p{Default_Ignorable_Code_Point}]/u.test(s));
const label=plain(48);
const cell=z.union([z.string().max(2048).refine(s=>!/[\x00-\x08\x0b-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(s)),z.number().finite().min(-1e12).max(1e12)]);
const rows=z.array(z.record(id,cell)).max(1000);
const title=menuTitle.refine(value=>!officialPlugins.names.has(normalize(value))&&!/(官方|内置|系统|kteam|official|builtin)/i.test(normalize(value)));
const base={id,label,required:z.boolean().optional()};
const stringInput=z.strictObject({...base,kind:z.enum(['text','textarea','date'])});
const selectInput=z.strictObject({...base,kind:z.literal('select'),options:z.array(label).min(2).max(24).refine(items=>new Set(items).size===items.length)});
const numberInput=z.strictObject({...base,kind:z.literal('number')});
const inputs=z.array(z.union([stringInput,selectInput,numberInput])).max(10);
const bound=z.number().finite().min(-1e12).max(1e12).optional();
const computeInputs=z.array(z.union([stringInput,selectInput,
 numberInput.extend({min:bound,max:bound,integer:z.boolean().optional()}).refine(f=>
  (f.min??-1e12)<=(f.max??1e12)&&(!f.integer||[f.min,f.max].every(n=>n===undefined||Number.isInteger(n))))
])).max(10);
const unit=plain(12).optional();
const section=z.discriminatedUnion('kind',[
 z.strictObject({kind:z.literal('note'),text:plain(800)}),
 z.strictObject({kind:z.literal('metric'),label,op:z.enum(['count','sum','average','max','min']),field:id.optional(),unit}),
 z.strictObject({kind:z.literal('chart'),label,groupBy:id,field:id.optional()}),
 z.strictObject({kind:z.literal('table'),label,fields:z.array(id).min(1).max(8),filterBy:id.optional(),sortBy:id.optional(),descending:z.boolean().optional()}),
 z.strictObject({kind:z.literal('form'),label,fields:inputs.min(1)}),
 z.strictObject({kind:z.literal('calculation'),label,op:z.enum(['add','subtract','multiply','divide']),left:id,right:id,unit}),
 z.strictObject({kind:z.literal('checklist'),label,items:z.array(plain(160)).min(1).max(24)})
]);
const view=z.strictObject({
 id,title:menuTitle,read:id.optional(),rows:rows.optional(),allowImport:z.boolean().optional(),
 compute:z.strictObject({label:plain(24),inputs:computeInputs,defaults:z.record(id,cell).optional(),onOpen:z.boolean().optional()}).optional(),
 columns:z.array(z.strictObject({id,label,kind:z.enum(['text','tag','number'])})).min(1).max(16).optional(),
 sections:z.array(section).min(1).max(16)
});
const schema=z.strictObject({
 manifestVersion:z.literal(2),hostApi:z.literal(1),id:namespace,name:title,
 version:z.string().regex(/^(?:0|[1-9]\d{0,5})(?:\.(?:0|[1-9]\d{0,5})){2}$/),description:plain(300).optional(),
 provider:z.discriminatedUnion('kind',[
  z.strictObject({kind:z.literal('local')}),z.strictObject({kind:z.literal('mcp'),contract:namespace}),
  z.strictObject({kind:z.literal('wasm'),abi:z.literal(1),sha256:z.string().regex(/^[0-9a-f]{64}$/),
   module:z.string().min(1).max(4*Math.ceil(moduleLimit/3)),data:z.record(id,rows).optional(),
   notices:z.string().min(1).max(16384).refine(s=>!/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]/u.test(s)).optional()}),
 ]),
 actions:z.array(z.strictObject({id,operation:z.string().regex(/^[a-z][a-z0-9_]{0,63}$/),effect:z.literal('read'),inputs})).max(4).optional(),
 contributes:z.strictObject({
  views:z.array(view).min(1).max(4),
  menus:z.array(z.strictObject({id,slot:z.literal('bot.header'),title,icon:z.enum(botMenuIcons),view:id,
   presentation:z.enum(['dialog','panel'])})).min(1).max(4)
 })
}) satisfies z.ZodType<TeamManifest>;

function validRows(view:TeamView,data:TeamRow[]){
 const cols=view.columns??[];
 return data.every(row=>Object.keys(row).length===cols.length&&cols.every(c=>
  Object.hasOwn(row,c.id)&&(c.kind==='number'?typeof row[c.id]==='number':typeof row[c.id]==='string')));
}

export function parseTeamRows(view:TeamView,data:unknown):TeamRow[]{
 const result=rows.safeParse(data);
 if(!view.columns||!result.success||!validRows(view,result.data)||Buffer.byteLength(JSON.stringify(result.data))>packageBytes)
  throw new KTeamError('team_plugin_rows');
 return result.data;
}

const computed=z.strictObject({rows,message:plain(800).optional()});
export function parseComputedPage(view:TeamView,output:string){
 try{
  const value=computed.parse(parseDataJson(output,resultLimit));
  if(!view.columns){
   if(value.rows.length||!value.message)throw Error();
  }else if(!validRows(view,value.rows))throw Error();
  return {ok:true as const,...value};
 }catch{throw new KTeamError('team_wasm_result');}
}

export function queryValues(fields:TeamInput[],value:unknown):TeamRow{
 if(!value||typeof value!=='object'||Array.isArray(value))throw new KTeamError('team_plugin_fields');
 const args=value as TeamRow;
 const invalid=Object.keys(args).some(k=>!fields.some(f=>f.id===k))||fields.some(field=>{
  if(!Object.hasOwn(args,field.id))return field.required;
  const v=args[field.id];
  if(field.kind==='number')return !validTeamNumber(field,v);
  if(typeof v!=='string'||!v.trim()||v.length>512||!cell.safeParse(v).success)return true;
  if(field.kind==='select')return !field.options.includes(v);
  if(field.kind==='date')return !/^\d{4}-\d{2}-\d{2}$/.test(v)||!Number.isFinite(Date.parse(v))||new Date(v).toISOString().slice(0,10)!==v;
  return false;
 });
 if(invalid)throw new KTeamError('team_plugin_fields');
 return args;
}

const distinct=(items:string[])=>new Set(items).size===items.length;
function checkView(item:TeamView){
 const cols=item.columns??[],fields=item.sections.flatMap(s=>s.kind==='form'?s.fields:[]);
 const number=(key?:string)=>cols.some(c=>c.id===key&&c.kind==='number');
 const has=(key:string)=>cols.some(c=>c.id===key);
 if(!distinct(cols.map(c=>c.id))||!validRows(item,item.rows??[]))return '数据的列名、类型和 columns 必须完全一致';
 if(!distinct(fields.map(f=>f.id)))return '表单字段 ID 不能重复';
 if(item.read&&(item.rows||item.allowImport!==undefined))return '在线查询不能混用内置数据或文件导入';
 if(item.compute){
  const {inputs,defaults,onOpen}=item.compute;
  if(item.read||item.rows||item.allowImport!==undefined)return '计算页只使用本页计算参数和随包数据';
  if(!distinct(inputs.map(i=>i.id)))return '计算参数 ID 不能重复';
  try{queryValues(onOpen?inputs:inputs.map(f=>({...f,required:false})),defaults??{});}
  catch{return '请核对计算默认值，打开时运行的页面需要完整的必填参数';}
 }else if(!!cols.length!==!!(item.read||item.allowImport||item.rows?.length))return '有数据时须同时定义列和数据源';
 if(item.sections.filter(s=>s.kind==='table').length>1)return '一个页面只放一张明细表';
 for(const s of item.sections){
  if(s.kind==='calculation'&&![s.left,s.right].every(k=>fields.some(f=>f.id===k&&f.kind==='number')))return '计算两项须引用本页数字表单字段';
  if(s.kind==='metric'&&(!cols.length||(s.op==='count'?!!s.field:!number(s.field))))return '计数无需 field，其他指标须引用数字列';
  if(s.kind==='chart'&&(!has(s.groupBy)||(s.field&&!number(s.field))))return '图表须引用有效分组列，汇总值须为数字列';
  if(s.kind==='table'&&(!distinct(s.fields)||!s.fields.every(has)||(s.filterBy&&!has(s.filterBy))||
     (s.sortBy&&!has(s.sortBy))||(s.descending!==undefined&&!s.sortBy)))return '表格列、筛选和排序字段须存在，列不能重复';
 }
 if(cols.length&&!item.sections.some(s=>['table','chart','metric'].includes(s.kind)))return '请用指标、图表或表格展示数据';
}

export function parseTeamPlugin(value:unknown){
 const invalid=(path:string,reason:string)=>({ok:false as const,issues:[{path,reason}]});
 let bytes:number;
 try{bytes=Buffer.byteLength(JSON.stringify(value));}catch{return invalid('JSON','请提供完整的插件对象');}
 if(bytes>packageBytes)return invalid('JSON','文件上限为 512 KB');
 const result=schema.safeParse(value);
 if(!result.success)return {ok:false as const,issues:result.error.issues.slice(0,5).map(issue=>({
  path:issue.path.map(key=>typeof key==='number'?'['+key+']':String(key).slice(0,48)).join('.').replaceAll('.[','[')||'JSON',
  reason:issue.code==='unrecognized_keys'?'不支持的字段 '+issue.keys.join('、').slice(0,100):issue.path.at(-1)==='id'?'请检查 ID 格式和保留命名空间':
   ['title','name'].includes(String(issue.path.at(-1)))?'名称须为 1–16 个字符，请避开系统、官方和保留名称':'请按开发指南检查字段类型、取值和长度'
 }))};
 const manifest:TeamManifest=result.data;
 const {menus,views}=manifest.contributes,actions=manifest.actions??[];
 const provider=manifest.provider;
 if(provider.kind==='wasm'){
  if(manifest.actions||!views.some(v=>v.compute))return invalid('provider','Wasm 插件须有计算页，不能声明外部操作');
  try{moduleBytes(provider);}catch{return invalid('provider.module','请检查 Wasm 文件大小、Base64 编码和 SHA-256');}
  for(const [name,table] of Object.entries(provider.data??{})){
   if(!views.some(v=>v.id===name&&v.compute)||table.some(row=>!Object.keys(row).length||Object.keys(row).length>16))
    return invalid('provider.data','数据必须对应计算页，每行 1–16 列');
  }
 }else if(views.some(v=>v.compute))return invalid('provider','计算页需要 Wasm 模块');
 if(!distinct(menus.map(m=>m.id))||!distinct(menus.map(m=>normalize(m.title))))return invalid('contributes.menus','入口 ID 和名称不能重复');
 if(!distinct(views.map(v=>v.id))||menus.some(m=>!views.some(v=>v.id===m.view))||views.some(v=>!menus.some(m=>m.view===v.id)))
  return invalid('contributes.views','页面 ID 必须唯一，每个入口须指向现有页面，每个页面须有入口');
 if((manifest.provider.kind==='mcp')!==!!actions.length||!distinct(actions.map(a=>a.id))||!distinct(actions.map(a=>a.operation))||
    actions.some(a=>!distinct(a.inputs.map(f=>f.id))||!views.some(v=>v.read===a.id)))return invalid('actions','仅 MCP 可声明只读操作，操作须唯一并被页面引用，参数 ID 不能重复');
 for(const [i,item] of views.entries()){
  const problem=item.read&&!actions.some(a=>a.id===item.read)?'read 须引用已声明的查询':checkView(item);
  if(problem)return invalid('contributes.views['+i+']',problem);
 }
 return {ok:true as const,manifest};
}

export function describeTeamPlugin(manifest:TeamManifest):TeamPackage{
 const {id,name,version,description,contributes:{menus,views},actions,provider}=manifest;
 return {id,name,version,description,digest:digest(manifest),
  ...(provider.kind==='wasm'?{wasm:{sha256:provider.sha256,bytes:Buffer.byteLength(provider.module,'base64'),
   onOpen:views.filter(v=>v.compute?.onOpen).map(v=>v.title),notices:provider.notices}}:{}),
  menus:menus.map(({title,icon,presentation,view})=>({title,icon,presentation,page:views.find(v=>v.id===view)!.title})),
  contract:provider.kind==='mcp'?provider.contract:undefined,imports:views.some(v=>v.allowImport),
  reads:(actions??[]).map(a=>({operation:a.operation,inputs:a.inputs.map(f=>f.label)}))};
}

export function teamPage(manifest:TeamManifest,menu:TeamMenu){
 const view=manifest.contributes.views.find(v=>v.id===menu.view)!;
 const query=manifest.provider.kind==='mcp'&&view.read?
  {contract:manifest.provider.contract,action:manifest.actions!.find(a=>a.id===view.read)!}:undefined;
 return {id:manifest.id,name:manifest.name,version:manifest.version,key:manifest.id+'/'+menu.id,presentation:menu.presentation,view,query};
}
