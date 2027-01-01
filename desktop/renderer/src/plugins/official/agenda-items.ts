import type {AgendaWorkspace,AgendaBlock} from '../../../../../src/protocol/official-plugins.js';
import type {DailyItem} from '../../../../../src/protocol/assistant-daily.js';

export function agendaItems<T extends Pick<DailyItem,'urgent'|'source'|'deadline'>>(items:T[],
 block:Extract<AgendaBlock,{kind:'urgent'|'next'}>,filter:AgendaWorkspace['filters'][number]['match']){
 const rows=items.filter(item=>{
  if(Boolean(item.urgent)!==(block.kind==='urgent'))return false;
  const {kind}=item.source;
  if(filter==='message'||filter==='calendar')return kind.endsWith('-'+filter);
  if(filter==='document')return kind==='yzj-doc';
  return filter==='all'||kind===filter;
 });
 return block.order==='deadline'?
  rows.sort((a,b)=>(a.deadline??Number.MAX_SAFE_INTEGER)-(b.deadline??Number.MAX_SAFE_INTEGER)):
  rows.sort((a,b)=>a.source.label.localeCompare(b.source.label,'zh-CN'));
}
