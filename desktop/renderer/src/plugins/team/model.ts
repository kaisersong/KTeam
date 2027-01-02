import type {TeamInput,TeamRow,TeamSection,TeamView} from '../../../../../src/protocol/team-plugins.js';

export type Part<K extends TeamSection['kind']>=Extract<TeamSection,{kind:K}>;
export type EditValues=Record<string,string>;
export type Selection={text:string;group?:{key:string;value:string};sort?:{key:string;descending:boolean}};
export const format=(value:number)=>Number.isFinite(value)?value.toLocaleString('zh-CN',{maximumFractionDigits:4}):'—';

export function formData(fields:TeamInput[],values:EditValues):TeamRow|undefined{
 const result:TeamRow={};
 for(const field of fields){
  const text=values[field.id]?.trim();
  if(!text){if(field.required)return;continue;}
  if(field.kind==='number'&&(!Number.isFinite(Number(text))||Math.abs(Number(text))>1e12))return;
  result[field.id]=field.kind==='number'?Number(text):text;
 }
 return result;
}
export function projectedRows(rows:TeamRow[],selection:Selection){
 const {group,sort}=selection,text=selection.text.trim().toLocaleLowerCase();
 const visible=rows.filter(row=>(!group||String(row[group.key])===group.value)&&
  (!text||Object.values(row).some(value=>String(value).toLocaleLowerCase().includes(text))));
 if(sort)visible.sort((a,b)=>{
  const left=a[sort.key],right=b[sort.key];
  const difference=typeof left==='number'&&typeof right==='number'?left-right:String(left).localeCompare(String(right),'zh-CN',{numeric:true});
  return sort.descending?-difference:difference;
 });
 return visible;
}
export function groupRows(rows:TeamRow[],chart:Part<'chart'>){
 const groups=new Map<string,number>();
 for(const row of rows){
  const name=String(row[chart.groupBy]);
  groups.set(name,(groups.get(name)??0)+(chart.field?Number(row[chart.field]):1));
 }
 return [...groups.entries()].sort((a,b)=>b[1]-a[1]);
}
export function metricText(section:Part<'metric'>|Part<'calculation'>,rows:TeamRow[],values:EditValues){
 let value:number;
 if(section.kind==='calculation'){
  const left=Number(values[section.left]),right=Number(values[section.right]);
  if(!values[section.left]?.trim()||!values[section.right]?.trim()||Math.abs(left)>1e12||Math.abs(right)>1e12)return '—';
  value=section.op==='add'?left+right:section.op==='subtract'?left-right:section.op==='multiply'?left*right:left/right;
 }else if(section.op==='count')value=rows.length;
 else{
  const nums=rows.map(row=>Number(row[section.field!]));
  if(!nums.length&&section.op!=='sum')return '—';
  value=section.op==='min'?Math.min(...nums):section.op==='max'?Math.max(...nums):
   nums.reduce((sum,n)=>sum+n,0)/(section.op==='average'?nums.length:1);
 }
 return Number.isFinite(value)?format(value)+(section.unit??''):'—';
}

export function pageSummary(view:TeamView,rows:TeamRow[],selection:Selection,values:EditValues,checked:Set<string>,selected?:TeamRow,
 computed?:{params:TeamRow;message?:string}){
 const {group,text}=selection;
 const lines=['【'+view.title+'】'];
 if(view.compute&&computed){
  for(const field of view.compute.inputs){
   if(Object.hasOwn(computed.params,field.id))lines.push(field.label+'　'+computed.params[field.id]);
  }
  if(computed.message&&!group&&!text.trim())lines.push('计算结果　'+computed.message);
 }
 if(group)lines.push('筛选 · '+view.columns?.find(c=>c.id===group.key)?.label+' = '+(group.value||'空值'));
 if(text.trim())lines.push('搜索 · '+text.trim());
 for(const [i,s] of view.sections.entries()){
  if(s.kind==='metric'||s.kind==='calculation')lines.push(s.label+'　'+metricText(s,rows,values));
  if(s.kind==='table')lines.push(s.label+'　'+rows.length+' 条');
  if(s.kind==='chart')lines.push(s.label+'　'+groupRows(rows,s).slice(0,8).map(([k,n])=>(k||'空值')+' '+format(n)).join('、'));
  if(s.kind==='form')for(const field of s.fields){
   if(values[field.id]?.trim())lines.push(field.label+'　'+values[field.id]!.trim());
  }
  if(s.kind==='checklist')lines.push(s.label,...s.items.map((label,j)=>(checked.has(i+'-'+j)?'已核对 · ':'待核对 · ')+label));
 }
 if(selected)lines.push('选中记录',...(view.columns??[]).map(c=>c.label+'　'+selected[c.id]));
 return lines.join('\n');
}
