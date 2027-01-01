import {useState,type ReactNode} from 'react';
import {CalendarDays,ChevronRight} from 'lucide-react';
import type {DailyItem} from '../../../../../src/protocol/assistant-daily';
import type {AgendaWorkspace,AgendaBlock} from '../../../../../src/protocol/official-plugins';
import {agendaItems} from './agenda-items';
import './agenda.css';

type Slot=Extract<AgendaBlock,{kind:'history'}>['slots'][number];
type Props={
 workspace:AgendaWorkspace;active:number;select:(index:number)=>void;
 items?:DailyItem[];hasPlan:boolean;feedback:ReactNode;
 list:(items:DailyItem[])=>ReactNode;history:(slot?:Slot)=>ReactNode;
 settings:ReactNode;watches:ReactNode;team:ReactNode;
};

export function Agenda({workspace,active,select,items,hasPlan,feedback,list,history,settings,watches,team}:Props){
 const [filter,setFilter]=useState<AgendaWorkspace['filters'][number]['match']>('all');
 const [slot,setSlot]=useState<Slot>();
 const current=workspace.tabs[active]!;
 const setup=workspace.tabs.findIndex(tab=>tab.blocks.some(item=>item.kind==='settings'));
 const lists=current.blocks.filter((block):block is Extract<AgendaBlock,{kind:'urgent'|'next'}>=>'limit' in block);
 const visible=lists.map(block=>agendaItems(items??[],block,filter));
 const render=(block:AgendaBlock)=>{
  switch(block.kind){
   case 'watches':return watches;
   case 'settings':return settings;
   case 'team':return <section><h3>{block.title}</h3>{team}</section>;
   case 'history':return <section>
    <div className="op-agenda-history">
     <h3>{block.title}</h3>
     <select aria-label="简报时段" value={slot??''} onChange={e=>setSlot(e.target.value?e.target.value as Slot:undefined)}>
      <option value="">所有时段</option>
      {block.slots.map(id=><option key={id} value={id}>{({morning:'早报',midday:'午报',evening:'晚报'})[id]}</option>)}
     </select>
    </div>{history(slot)}
   </section>;
   case 'urgent':
   case 'next':{
    const rows=visible[lists.indexOf(block)]??[];
    if(!rows.length)return null;
    return <section><h3>{block.title} <small>{rows.length}</small></h3>
     {list(rows.slice(0,block.limit))}
     {rows.length>block.limit&&<details key={filter}><summary>展开其余 {rows.length-block.limit} 项</summary>
      {list(rows.slice(block.limit))}</details>}
    </section>;
   }
  }
 };
 return <div className="op-agenda">
  <div className="op-agenda-tabs" role="group" aria-label="简报视图">
   {workspace.tabs.map(({title},i)=><button type="button" key={title} aria-pressed={active===i} onClick={()=>select(i)}>{title}</button>)}
  </div>
  {feedback}
  {lists.length>0&&<>
   <div className="op-agenda-filters" role="group" aria-label="筛选事项">
    {workspace.filters.map(item=><button type="button" key={item.match} aria-pressed={filter===item.match}
     onClick={()=>setFilter(item.match)}>{item.title}</button>)}
   </div>
   {items&&visible.every(rows=>rows.length===0)&&<div className="op-agenda-empty">
    <CalendarDays size={26} strokeWidth={1.5}/><p>{workspace.empty}</p>
    {!hasPlan&&setup!==active&&<button type="button" className="secondary" onClick={()=>select(setup)}>
     {workspace.tabs[setup]!.title}<ChevronRight size={14}/></button>}
   </div>}
  </>}
  {workspace.tabs.map((tab,index)=><div hidden={active!==index} className="op-agenda-page" key={tab.title}>
   {tab.blocks.map(block=><div key={block.kind} className="op-agenda-block">
    {(active===index||block.kind==='settings'||block.kind==='watches')&&render(block)}
   </div>)}
  </div>)}
 </div>;
}
