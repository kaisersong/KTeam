import {useEffect,useRef,useState,type ReactNode} from 'react';
import {ChevronRight,ChevronDown,X} from 'lucide-react';
import {closedCount,origins,outcomes,reasons,subjects,type InsightResults,type Outcome,type Subject,type WorkOrigin} from '../../../../src/protocol/work-insights';
import {api} from '../api';
import {number,reasonNames,resultNames,sourceNames,stamp,subjectNames,total,type View} from './format';

export function Overlay({title,close,children}:{title:string;close:()=>void;children:ReactNode}){
 const ref=useRef<HTMLDialogElement>(null);
 useEffect(()=>{
  const dialog=ref.current!;
  dialog.showModal();
  return ()=>dialog.close();
 },[]);
 return <dialog ref={ref} aria-label={title} onCancel={e=>{e.preventDefault();close();}}
  onKeyDown={e=>e.stopPropagation()} className="wi-dialog">
  <header><h2>{title}</h2><button aria-label="关闭" onClick={close}><X/></button></header>
  {children}
 </dialog>;
}
type Query={subject:Subject;outcome:Outcome;origin?:WorkOrigin;count:number};
function Originals({view,query,close}:{view:View;query:Query;close:()=>void}){
 const [page,setPage]=useState<InsightResults>({items:[]});
 const [item,inspect]=useState<InsightResults['items'][number]>();
 const [loading,busy]=useState(true),[error,fail]=useState('');
 const request=useRef(0);
 const load=async(cursor?:number,focus?:number)=>{
  const ticket=++request.current;
  busy(true);fail('');
  try{
   const {count:_,...filters}=query;
   const next=await api.lookupWorkInsights({...stamp(view),range:view.range,...filters,cursor,focus});
   if(request.current!==ticket)return;
   if(focus){
    if(!next.items[0]){setPage({items:[]});fail('这项原工作已不可查。');}
    inspect(next.items[0]);
   }else setPage(prior=>({...next,items:cursor?[...prior.items,...next.items]:next.items}));
  }catch{
   if(request.current===ticket){setPage({items:[]});fail('当前无法核对原工作，请关闭后刷新看板。');}
  }finally{if(request.current===ticket)busy(false);}
 };
 useEffect(()=>{void load();return ()=>{request.current++;};},[]);
 return <Overlay close={close} title={subjectNames[query.subject]+' · '+resultNames[query.outcome]}>
  <p>{query.origin?sourceNames[query.origin]:'全部来源'} · 统计 {number(query.count)} 件
   {page.items.length>0&&'，'+(page.cursor?'已显示':'当前可查看')+' '+number(page.items.length)+' 件'}</p>
  {item?<div className="wi-original">
   <button className="wi-link" onClick={()=>{inspect(undefined);setPage({items:[]});void load();}}>返回列表</button>
   <p>{item.date} · {sourceNames[item.origin]}{item.reason&&' · '+reasonNames[item.reason]}</p>
   <div>{item.title}</div>
  </div>:<>
   <div className="wi-originals">{page.items.map(row=><button disabled={loading} key={row.position} onClick={()=>void load(undefined,row.position)}>
    <span><small>{row.date} · {sourceNames[row.origin]}{row.reason&&' · '+reasonNames[row.reason]}</small>{row.title}</span>
    <ChevronRight/>
   </button>)}</div>
   {page.cursor&&<button className="wi-link" disabled={loading} onClick={()=>void load(page.cursor)}>继续查找</button>}
   {error?<p role="alert">{error}</p>:loading?<p role="status">正在核对访问权限…</p>:
    !page.items.length&&!page.cursor?<p>原工作当前不可查，仅保留统计。</p>:null}
  </>}
  <p className="wi-note">仅从当前可访问的原工作读取。已删除的会话、封存的结果和仅有送达回执的提醒可能无法查看。查看不会改变未读。</p>
 </Overlay>;
}

export function ResultsTable({view,origin,choose}:{view:View;origin?:WorkOrigin;choose:(source?:WorkOrigin)=>void}){
 const [selected,select]=useState<Subject>();
 const [query,open]=useState<Query>();
 const [all,expand]=useState(false);
 const filtered=view.work.filter(row=>!origin||row.origin===origin);
 const rows=subjects.map(subject=>({subject,...total(filtered.filter(row=>row.subject===subject))}));
 const active=rows.find(row=>row.subject===selected);
 const sum=total(filtered);
 const causes=active??sum;
 const maximum=Math.max(1,...rows.map(closedCount));
 const receiptOnly=origin==='collaboration'||origin==='proactive';
 const list=rows.filter(r=>(all&&!receiptOnly)||closedCount(r)+r.cancelled+r.unverified>0);
 return <section className="wi-panel" id="wi-work" tabIndex={-1}>
  <div className="wi-heading">
   <h2>做了哪些事</h2>
   <div className="wi-options" role="group" aria-label="工作来源">
    <button aria-pressed={!origin} onClick={()=>{choose();select(undefined);}}>全部</button>
    {origins.map(value=><button key={value} aria-pressed={origin===value} onClick={()=>{choose(value);select(undefined);}}>{sourceNames[value]}</button>)}
   </div>
  </div>
  {list.length?<table className="wi-results">
   <thead><tr><th>工作类别</th><th>已结</th>{outcomes.map(key=><th key={key} className={'wi-'+key}>{resultNames[key]}</th>)}</tr></thead>
   <tbody>{list.map(row=>{
    const cell=(outcome:Outcome,label=false)=>{
     const count=row[outcome];
     const title=subjectNames[row.subject]+' · '+resultNames[outcome]+' '+number(count)+' 件，查看原工作';
     const text=(label?resultNames[outcome]+' ':'')+number(count);
     const searchable=filtered.some(r=>r.subject===row.subject&&r[outcome]&&(r.origin==='personal'||r.origin==='scheduled'));
     return count&&searchable?<button className={'wi-number wi-'+outcome} aria-label={title} title={title}
      onClick={()=>open({subject:row.subject,outcome,count,origin})}>{text}</button>:<span>{text}</span>;
    };
    return <tr key={row.subject} data-current={selected===row.subject}>
     <th scope="row">{receiptOnly?subjectNames[row.subject]:<button className="wi-subject" aria-pressed={selected===row.subject} onClick={()=>select(row.subject===selected?undefined:row.subject)}>
      {subjectNames[row.subject]}<ChevronDown/></button>}
      <small className="wi-secondary">{cell('unverified',true)} {cell('cancelled',true)}</small>
     </th>
     <td className="wi-closed"><span><i style={{width:100*closedCount(row)/maximum+'%'}}/></span><strong>{number(closedCount(row))}</strong></td>
     {outcomes.map(key=><td className={'wi-'+key} key={key}>{cell(key)}</td>)}
    </tr>;
   })}</tbody>
   <tfoot><tr><th>合计<small className="wi-secondary">待核实 {number(sum.unverified)} · 取消 {number(sum.cancelled)}</small></th><td>{number(closedCount(sum))}</td>{outcomes.map(key=><td className={'wi-'+key} key={key}>{number(sum[key])}</td>)}</tr></tfoot>
  </table>:<p className="wi-empty">{origin==='collaboration'?'这段时间没有已验收的跨设备独立检查。':origin==='proactive'?'这段时间没有已送达的主动简报或提醒。':'这段时间没有可核验的工作结果。'}</p>}
  {!receiptOnly&&<div className="wi-causes">
   <strong>{active?subjectNames[active.subject]+' · ':''}失败主因</strong>
   {causes.failed?reasons.filter(r=>causes[r]).map(r=><span key={r}>{reasonNames[r]} <b>{number(causes[r])}</b></span>):<span>暂无失败</span>}
   {active&&<button className="wi-link" onClick={()=>select(undefined)}>清除选择</button>}
   <button className="wi-link" onClick={()=>expand(!all)}>{all?'收起空类别':'查看全部类别'}</button>
  </div>}
  <p className="wi-note">{receiptOnly?
   origin==='proactive'?'按实际送达的简报和独立提醒计数。只保留汇总，不另存原文。':'只计本人验收的跨设备独立文件检查。传输或提交报告时不计，AIMP 联合交付另列。':
   '已结包含成功、部分完成和失败。选择类别可看失败主因，有下划线的数字可查原工作。没有明确任务类型时归入未分类。'}</p>
  {query&&<Originals view={view} query={query} close={()=>open(undefined)}/>}
 </section>;
}
