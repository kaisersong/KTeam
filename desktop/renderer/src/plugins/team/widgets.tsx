import {useState} from 'react';
import {ArrowDown,ArrowUp,ArrowUpDown,ChevronDown,ChevronLeft,ChevronRight,Search,X} from 'lucide-react';
import type {TeamColumn,TeamInput,TeamRow} from '../../../../../src/protocol/team-plugins';
import {format,groupRows,type EditValues,type Part,type Selection} from './model';

export function Inputs({fields,values,change}:{fields:TeamInput[];values:EditValues;change:(next:EditValues)=>void}){
 return <div className="tp-fields">
  {fields.map(item=>{
   const props={'aria-label':item.label,value:values[item.id]??'',required:item.required,
    onChange:(e:{target:{value:string}})=>change({...values,[item.id]:e.target.value})};
   return <label key={item.id} className={item.kind==='textarea'?'tp-wide':''}>
    <span>{item.label}{item.required&&<b aria-hidden="true"> *</b>}</span>
    {item.kind==='select'?<select {...props}><option value="">请选择</option>
     {item.options.map(value=><option key={value}>{value}</option>)}</select>:
     item.kind==='textarea'?<textarea {...props} rows={3} maxLength={512}/>:
     <input {...props} type={item.kind} {...(item.kind==='number'?{min:item.min,max:item.max,step:item.integer?1:'any'}:{})} maxLength={512}/>}
   </label>;
  })}
 </div>;
}

interface FilterProps {
 rows:TeamRow[];selection:Selection;change:(next:Selection)=>void;columns:TeamColumn[];
}
export function Filters({rows,columns,selection,change,filterBy}:FilterProps&{filterBy?:string}){
 const {group,text}=selection;
 const categories=filterBy?[...new Set(rows.map(row=>String(row[filterBy])))]:[];
 const active=group&&filterBy===group.key?categories.indexOf(group.value):-1;
 const label=(id:string)=>columns.find(c=>c.id===id)?.label;
 return <div className="tp-filters">
  <label className="tp-search"><Search size={15}/>
   <input type="search" aria-label="搜索记录" value={text} maxLength={100} placeholder="搜索记录"
    onChange={e=>change({...selection,text:e.target.value})}/></label>
  {filterBy&&<select aria-label={'筛选'+label(filterBy)} value={active} onChange={e=>{
   const i=Number(e.target.value);
   change({...selection,group:i<0?undefined:{key:filterBy,value:categories[i]!}});
  }}>
   <option value={-1}>全部{label(filterBy)}</option>
   {categories.map((c,i)=><option value={i} key={c}>{c||'空值'}</option>)}
  </select>}
  {group&&<button className="tp-tag" type="button" aria-label="清除筛选" title="清除筛选"
   onClick={()=>change({...selection,group:undefined})}><span>{label(group.key)} · {group.value||'空值'}</span><X size={13}/></button>}
 </div>;
}

export function Chart({item,rows,selection,change}:Omit<FilterProps,'columns'>&{item:Part<'chart'>}){
 const groups=groupRows(rows,item).slice(0,8);
 const max=Math.max(1,...groups.map(([,n])=>Math.abs(n)));
 return <section className="tp-section tp-chart"><h3>{item.label}<small>点击筛选{groups.length===8?' · 前 8 项':''}</small></h3>
  {groups.length===0&&<p>暂无数据</p>}
  {groups.map(([label,n])=>{
   const selected=selection.group?.key===item.groupBy&&selection.group.value===label;
   return <button type="button" key={label} title={label} aria-pressed={selected}
    onClick={()=>change({...selection,group:selected?undefined:{key:item.groupBy,value:label}})}>
    <span>{label||'空值'}</span><i><i style={{width:(Math.abs(n)/max*100)+'%'}}/></i><strong>{format(n)}</strong>
   </button>;
  })}
 </section>;
}

type TableProps=FilterProps&{item:Part<'table'>;select:(row?:TeamRow)=>void;selected?:TeamRow};
export function Table({item,rows,selection,change,columns,select,selected}:TableProps){
 const [page,setPage]=useState(0);
 const displayed=item.fields.map(key=>columns.find(c=>c.id===key)!);
 const pages=Math.max(1,Math.ceil(rows.length/8)),index=Math.min(page,pages-1);
 const step=(next:number)=>{setPage(next);select();};
 return <section className="tp-section tp-table"><h3>{item.label}<small>{rows.length} 条</small></h3>
  {!rows.length?<p>没有符合条件的记录</p>:<>
   <div className="tp-scroll-x">
    <table>
     <thead><tr>{displayed.map(col=>{
      const sort=selection.sort?.key===col.id?selection.sort:undefined;
      const Mark=sort?(sort.descending?ArrowDown:ArrowUp):ArrowUpDown;
      return <th key={col.id} scope="col" aria-sort={!sort?'none':sort.descending?'descending':'ascending'}>
       <button type="button" aria-label={'按'+col.label+'排序'} onClick={()=>change({...selection,sort:{key:col.id,descending:!sort?.descending}})}>
        {col.label}<Mark size={12}/></button></th>;
     })}</tr></thead>
     <tbody>{rows.slice(index*8,index*8+8).map((row,i)=><tr key={i} data-selected={selected===row}
      onClick={()=>select(selected===row?undefined:row)}>
      {displayed.map((col,j)=><td key={col.id} title={String(row[col.id])}>
       {j===0?<button type="button" aria-expanded={selected===row}><ChevronDown size={13}/><span>{String(row[col.id])||'空值'}</span></button>:
        col.kind==='tag'?<span className="tp-tag">{row[col.id]}</span>:col.kind==='number'?format(Number(row[col.id])):row[col.id]}
      </td>)}
     </tr>)}</tbody>
    </table>
   </div>
   {selected&&<dl className="tp-details">{columns.map(col=><div key={col.id}><dt>{col.label}</dt><dd>{selected[col.id]}</dd></div>)}</dl>}
   {pages>1&&<div className="tp-pages">
    <button type="button" className="icon-button" disabled={index<=0} aria-label="上一页" onClick={()=>step(index-1)}><ChevronLeft size={15}/></button>
    <span>{index+1} / {pages}</span>
    <button type="button" className="icon-button" disabled={index+1>=pages} aria-label="下一页" onClick={()=>step(index+1)}><ChevronRight size={15}/></button>
   </div>}
  </>}
 </section>;
}
