import {useCallback,useMemo,useState} from 'react';
import {ArrowUpRight,Expand} from 'lucide-react';
import {matchesTopic,tagCounts} from '../../../src/ontology/domain-tags';
import type {RelationSnapshot} from '../../../src/ontology/relation-types';
import {relationGraph,taggedGraph} from './ontology-map';
import {OntologyNebula} from './ontology-nebula';
import {SettingsSearch} from './settings-shared';
import {DomainLabels,date} from './ontology-forms';

const count=(n:number)=>n.toLocaleString('zh-CN');

function summaries(graph:ReturnType<typeof relationGraph>,data:RelationSnapshot){
 const topics=data.topics.map((term,i)=>({
  term,id:graph.nodes[i]!.id,tags:graph.nodes[i]!.tags??[],at:0,messages:0,meetings:0,documents:0,
 }));
 for(const [topic,source]of data.links){
  const [ref,at]=data.sources[source]!,row=topics[topic]!;
  row.at=Math.max(row.at,at);
  row[ref.startsWith('G')?'messages':ref.startsWith('H')?'meetings':'documents']++;
 }
 return topics.sort((a,b)=>b.at-a.at||b.messages+b.meetings+b.documents-a.messages-a.meetings-a.documents);
}

export function OntologyExplorer({data,open}:{data:RelationSnapshot;open:(node?:string,tag?:string)=>void}){
 const [tag,setTag]=useState(''),[search,setSearch]=useState(''),[limit,setLimit]=useState(30);
 const graph=useMemo(()=>relationGraph(data),[data]);
 const rows=useMemo(()=>summaries(graph,data),[data,graph]);
 const tags=useMemo(()=>tagCounts(rows.map(r=>r.tags)),[rows]);
 const active=tags.some(t=>t.label===tag)?tag:'';
 const visible=useMemo(()=>taggedGraph(graph,active),[graph,active]);
 const filtered=useMemo(()=>rows.filter(r=>(!active||r.tags.includes(active))&&(!search||matchesTopic(r.term,search))),[rows,active,search]);
 const expand=useCallback((id:string)=>open(id,active),[open,active]);
 const total=active?rows.filter(row=>row.tags.includes(active)).length:rows.length;
 return <>
  <div className="kg-chart">
   <OntologyNebula graph={visible} expand={expand}/>
   <div className="kg-chart-head"><span><b>{count(total)}</b> 个主题　<b>{count(visible.edges.length)}</b> 条关系</span>
    <button type="button" onClick={()=>open(undefined,active)} aria-label="展开本体星云"><Expand size={15}/>展开</button></div>
  </div>
  <div className="kg-search">
   <SettingsSearch label="搜索关系主题" value={search} onChange={q=>{setSearch(q.slice(0,120));setLimit(30);}}/>
   <select aria-label="筛选领域" value={active} onChange={e=>{setTag(e.target.value);setLimit(30);}}>
    <option value="">全部领域</option>
    {tags.map(t=><option key={t.label} value={t.label}>{t.label} · {count(t.count)}</option>)}
   </select>
  </div>
  <section aria-label="群聊、会议与文档的关系主题" className="kg-topics">
   {filtered.slice(0,limit).map(r=><button type="button" className="kg-topic" key={r.id} onClick={()=>expand(r.id)}>
    <span><strong>{r.term}</strong><DomainLabels tags={r.tags}/></span>
    <small>{[r.messages&&count(r.messages)+' 条消息',r.meetings&&count(r.meetings)+' 场会议',r.documents&&count(r.documents)+' 份文档'].filter(Boolean).join(' · ')}
     <time>{date(r.at)}</time></small><ArrowUpRight size={14}/></button>)}
   {!filtered.length&&<p className="ontology-empty">没有匹配的关系主题。</p>}
   {filtered.length>limit&&<button type="button" className="secondary" onClick={()=>setLimit(n=>n+50)}>查看更多主题</button>}
  </section>
 </>;
}
