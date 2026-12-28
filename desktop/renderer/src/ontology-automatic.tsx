import {useState} from 'react';
import {ArrowUpRight,ChevronDown} from 'lucide-react';
import {DomainLabels,Evidence,date} from './ontology-forms';
import {linkNames,reviewCoverage,sourceCounts,type SummaryRow} from './ontology-summary';
import {TopicPanel} from './ontology-topic';
import type {api} from './api';

export type Review=Awaited<ReturnType<typeof api.reviewOntology>>&{term:string;domain:string;version:string};
export type EvidenceFilter='all'|'definition'|'cross';
export function supports(row:SummaryRow,filter:EvidenceFilter){
 return filter==='all'||(filter==='definition'?row.definitions>0:row.messages>0&&row.meetings>0);
}

export function AutomaticKnowledge({items,selected,preview,read,inspect,busy,draft,expire,error,readable}:{
 items:SummaryRow[];selected:string;preview?:Review;read:(term:string)=>void;inspect:(ref:string)=>void;
 busy:boolean;draft:(p:Review)=>void;expire:(e:unknown)=>void;error:string;readable:Set<string>;
}){
 const [limit,setLimit]=useState(30);
 return <div className="kg-auto-list">
  {items.slice(0,limit).map(row=>{
   const open=selected===row.term;
   const result=open&&preview?.term===row.term?preview:undefined;
   const item=result?.candidates[0];
   const canRead=row.proof.some(p=>readable.has(p.provider));
   const kind=row.definitions?'含定义':row.decisions?'决策线索':row.commitments?'承诺线索':
    row.meetings&&row.messages?'跨来源主题':'讨论主题';
   return <article className="ontology-row kg-auto" key={row.term}>
    <button type="button" className="kg-auto-head" aria-expanded={open} onClick={()=>read(open?'':row.term)}>
     <ChevronDown size={15}/><strong>{row.term}</strong><DomainLabels tags={row.tags}/>
     <small>{kind} · {sourceCounts(row)}</small>
    </button>
    {open&&<div className="kg-auto-body">
     <div className="kg-auto-evidence">
      {row.proof.slice(0,3).map(p=><button type="button" className="text-link" key={p.ref} onClick={()=>inspect(p.ref)}>
       <time>{date(p.at)}</time><span>{linkNames[p.role]}</span><bdi>{p.label}</bdi><ArrowUpRight size={13}/></button>)}
      <button type="button" className="text-link" onClick={()=>inspect(row.id)}>查看全部关系 · {row.proof.length.toLocaleString('zh-CN')} 条 <ArrowUpRight size={13}/></button>
     </div>
     {busy?<p role="status">正在核对原始来源…</p>:error?<p role="alert" className="settings-error">{error}
       <button className="text-link" onClick={()=>read(row.term)}>重新核对</button></p>:result&&item?<>
       <p className="form-note">{item.conflict?'发现不同说法，请先核对适用范围。':''}
        {reviewCoverage(row.proof.length,result.summary)}提问时，小 K 会从该主题的全部关联记录中按问题查找并核对原文。候选证据仅供参考，发布后才是正式口径。</p>
       <TopicPanel key={result.previewId} topic={{domain:result.domain,previewId:result.previewId,term:item.term}}
        draft={()=>draft(result)} expire={expire}><Evidence item={item}/></TopicPanel>
      </>:!canRead?<p className="form-note">当前仅显示已建立的关系。回查原文需要启用可读取的来源。</p>:null}
    </div>}
   </article>;
  })}
  {items.length>limit&&<button className="secondary" onClick={()=>setLimit(n=>n+50)}>加载更多候选</button>}
 </div>;
}
