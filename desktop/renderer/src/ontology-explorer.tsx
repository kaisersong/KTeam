import {useCallback,useMemo,useState} from 'react';
import {ArrowUpRight,Expand,Network,UsersRound} from 'lucide-react';
import {matchesTopic,tagCounts} from '../../../src/ontology/domain-tags';
import {taggedGraph} from './ontology-map';
import {OntologyNebula} from './ontology-nebula';
import {SettingsSearch} from './settings-shared';
import {DomainLabels,date} from './ontology-forms';
import {collaborationCaption,matchesPeer,rankedPeers,type GraphView,type PeerFilter} from './ontology-network';
import {sourceCounts,type Summary} from './ontology-summary';

const count=(n:number)=>n.toLocaleString('zh-CN');
type Props={summary:Summary;open:(node?:string,tag?:string,view?:GraphView)=>void;mode:GraphView;setMode:(mode:GraphView)=>void};

export function OntologyExplorer({summary:{graph,rows},open,mode,setMode}:Props){
 const [tag,setTag]=useState(''),[search,setSearch]=useState(''),[limit,setLimit]=useState(30);
 const [filter,setFilter]=useState<PeerFilter>('all');
 const colleagues=useMemo(()=>rankedPeers(graph.nodes),[graph]);
 const people=mode==='people'&&!!colleagues.length;
 const tags=useMemo(()=>tagCounts(rows.map(r=>r.tags)),[rows]);
 const active=!people&&tags.some(t=>t.label===tag)?tag:'';
 const visible=useMemo(()=>taggedGraph(graph,active),[graph,active]);
 const filtered=useMemo(()=>rows.filter(r=>(!active||r.tags.includes(active))&&(!search||matchesTopic(r.term,search))),[rows,active,search]);
 const peers=useMemo(()=>colleagues.filter(n=>matchesPeer(n,filter)&&matchesTopic(n.label,search)),[colleagues,filter,search]);
 const expand=useCallback((id?:string)=>open(id,active,people?'people':'topics'),[open,active,people]);
 const total=active?rows.filter(row=>row.tags.includes(active)).length:rows.length;
 const totalLinks=useMemo(()=>rows.reduce((n,r)=>n+(!active||r.tags.includes(active)?r.proof.length:0),0),[rows,active]);
 const change=(next:GraphView)=>{setMode(next);setSearch('');setLimit(30);};
 const more=(people?peers.length:filtered.length)-limit;
 return <>
  <div className="kg-chart">
   <OntologyNebula graph={visible} expand={expand} mode={people?'people':'topics'} peerFilter={filter}/>
   <div className="kg-chart-head">
    {!!colleagues.length&&<div role="group" aria-label="星云视图" className="on-views">
     <button type="button" aria-pressed={people} onClick={()=>change('people')}><UsersRound size={14}/>我的协作</button>
     <button type="button" aria-pressed={!people} onClick={()=>change('topics')}><Network size={14}/>知识主题</button>
    </div>}
    <span>{people?<><b>{count(colleagues.length)}</b> 位协作人</>:<><b>{count(total)}</b> 个主题　<b>{count(totalLinks)}</b> 条关系</>}</span>
    <button type="button" onClick={()=>expand()} aria-label="展开本体星云"><Expand size={15}/>展开</button>
   </div>
   {people&&<span className="on-legend"><i/>群内互动<i/>仅共同日程</span>}
  </div>
  <div className="kg-search">
   <SettingsSearch label={people?'搜索同事或协作人':'搜索关系主题'} value={search} onChange={q=>{setSearch(q.slice(0,120));setLimit(30);}}/>
   {people?<select aria-label="筛选协作关系" value={filter} onChange={e=>{setFilter(e.target.value as PeerFilter);setLimit(30);}}>
    <option value="all">全部协作人</option><option value="exchange">群内互动</option><option value="calendar">共同日程</option>
   </select>:<select aria-label="筛选领域" value={active} onChange={e=>{setTag(e.target.value);setLimit(30);}}>
    <option value="">全部领域</option>
    {tags.map(t=><option key={t.label} value={t.label}>{t.label} · {count(t.count)}</option>)}
   </select>}
  </div>
  <section aria-label={people?'协作人':'群聊、会议与文档的关系主题'} className="kg-topics">
   {people?peers.slice(0,limit).map(peer=><button type="button" className="kg-topic" key={peer.id} onClick={()=>expand(peer.id)}>
    <span><strong>{peer.label}</strong></span>
    <small>{collaborationCaption(peer)}<time>{date(peer.time!)}</time></small><ArrowUpRight size={14}/></button>):
    filtered.slice(0,limit).map(r=><button type="button" className="kg-topic" key={r.id} onClick={()=>expand(r.id)}>
    <span><strong>{r.term}</strong><DomainLabels tags={r.tags}/></span>
    <small>{sourceCounts(r)}<time>{date(r.at)}</time></small><ArrowUpRight size={14}/></button>)}
   {!(people?peers:filtered).length&&<p className="ontology-empty">{people?'没有匹配的协作人。':'没有匹配的关系主题。'}</p>}
   {more>0&&<button type="button" className="secondary" onClick={()=>setLimit(n=>n+50)}>查看更多{people?'协作人':'主题'}</button>}
  </section>
 </>;
}
