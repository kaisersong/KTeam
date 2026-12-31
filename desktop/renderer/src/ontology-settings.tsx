import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {BookOpen,ChevronDown,Orbit,Plus,RefreshCw,Tags} from 'lucide-react';
import type {HomePage,HomeView} from '../../../src/ontology/home';
import {tagCounts,unclassified} from '../../../src/ontology/domain-tags';
import {AutomaticKnowledge,supports,type EvidenceFilter} from './ontology-automatic';
import {api,explain} from './api';
import {SettingsLoading,SettingsSearch,SettingsTabs} from './settings-shared';
import {matchesTopic} from './ontology-topic';
import {DraftEditor,DefinitionRow,DomainLabels,Evidence,sources,date,type Origin,type Change} from './ontology-forms';
import {useOntologyHome} from './ontology-home';
import {knowledgeOrder,summarizeRelations} from './ontology-summary';
import type {GraphView} from './ontology-network';
import {useReview} from './ontology-review';
import {NebulaDialog} from './plugins/official/nebula';
import {useRelations} from './ontology-relations';
import {OntologyExplorer} from './ontology-explorer';
import {OntologySources} from './ontology-sources';
import './ontology-settings.css';
import './ontology-relations.css';

function TagFilters({tags,selected,select}:{tags:HomePage['tags'];selected:string;select:(name:string)=>void}){
 const [expanded,setExpanded]=useState(false);
 if(!tags.length&&!selected)return null;
 const visible=expanded?tags:tags.filter((tag,i)=>i<5||tag.label===selected);
 return <div className="ontology-facets" role="group" aria-label="按自动领域标签筛选">
  <Tags size={14} aria-hidden/>
  <button aria-pressed={!selected} onClick={()=>select('')}>全部领域</button>
  {visible.map(({label,count})=><button key={label} aria-pressed={selected===label}
    onClick={()=>select(selected===label?'':label)}>{label} <span>{count}</span></button>)}
  {tags.length>5&&<button aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>
   {expanded?'收起':'更多'}<ChevronDown size={13}/></button>}
 </div>;
}

const empty={
 all:'从群聊和会议开始，查看小 K 整理的主题与关系。',
 pending:'暂无待审核的定义。',current:'已发布且在有效期内的知识与口径会显示在这里。',
 evidence:'暂无候选证据。',history:'暂无待生效、已替代、停用或驳回的版本。',
};
const tabs=[
 {id:'all',label:'全部'},{id:'current',label:'已生效'},{id:'evidence',label:'候选证据'},
 {id:'pending',label:'草稿与审核'},{id:'history',label:'历史版本'},
] as const;

export function OntologySettings({openSources=false,initialTerm='',onConnect}:{openSources?:boolean;initialTerm?:string;onConnect?:()=>void}){
 const [orbit,setOrbit]=useState(false),[sourcePanel,setSourcePanel]=useState(openSources?1:0);
 const [personal,setPersonal]=useState(!!initialTerm),[mode,setMode]=useState<GraphView>('people');
 const [location,setLocation]=useState<{node?:string;tag?:string;view?:GraphView}>({});
 const expand=useCallback((node?:string,tag?:string,view?:GraphView)=>{setLocation({node,tag,view});setOrbit(true);},[]);
 const [view,setView]=useState<HomeView>('all'),[filter,setFilter]=useState<EvidenceFilter>('all');
 const [tag,setTag]=useState(''),[query,setQuery]=useState(initialTerm),[editor,setEditor]=useState<Origin>();
 const [focus,setFocus]=useState(initialTerm);
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const home=useOntologyHome(view,query,tag);
 const {data}=home;
 const source=useRelations(!!data&&!data.shared);
 const summary=useMemo(()=>source.graph?summarizeRelations(source.graph):undefined,[source.graph]);
 const connected=!!data&&!data.shared&&!!summary&&(!!summary.rows.length||!!source.graph?.network?.ties.length);
 const explore=connected&&!personal&&!editor;
 const showAuto=view==='all'||view==='evidence';
 const automatic=useMemo(()=>connected?summary!.rows.filter(r=>matchesTopic(r.term,query)).sort((a,b)=>
  Number(b.term===query)-Number(a.term===query)||knowledgeOrder(a,b)):[],[connected,summary,query]);
 const live=useMemo(()=>automatic.filter(r=>(!tag||r.tags.includes(tag))&&supports(r,filter)),[automatic,tag,filter]);
 const readable=new Set(source.feeds.filter(s=>s.enabled&&s.provider!=='mcp'&&s.issue!=='account'&&s.issue!=='paused').map(s=>s.label));
 const review=useReview(data?.domain,source.version,live,readable,initialTerm);
 const locked=useRef(false),alert=useRef<HTMLDivElement>(null);
 useEffect(()=>{if(error||home.error)alert.current?.scrollIntoView({block:'nearest'});},[error,home.error]);
 // An editor opened from a live source has to renew before saving if the
 // account changes, the version advances, or the preview is cleared.
 const edit=editor?.candidate&&editor.candidate.source!=='document'&&
  ['meeting','message'].includes(editor.candidate.source)&&review.preview?.candidates[0]?.id!==editor.candidate.id
  ?{domain:editor.domain,expiredId:editor.candidate.id}:editor;

 function show(next:HomeView){
  setView(next);setTag('');setFilter('all');review.read('');
 }
 const change:Change=async input=>{
  if(locked.current)return;
  locked.current=true;setBusy(true);setError('');setNotice('');
  try{
   await api.changeOntology(input);
   setEditor(undefined);setQuery('');
   show(input.action==='publish'?'current':input.action==='reject'?'history':'pending');
   setNotice(({draft:'草稿已保存',submit:'已提交审核',reject:'已驳回',publish:'已发布，按生效日期使用'})[input.action]);
   home.refresh();
  }catch(e){setError(explain(e));}finally{locked.current=false;setBusy(false);}
 };
 const facets=new Map((filter==='all'?data?.tags??[]:[]).map(t=>[t.label,t.count]));
 if(showAuto)for(const t of tagCounts(automatic.filter(r=>supports(r,filter)).map(r=>r.tags)))facets.set(t.label,(facets.get(t.label)??0)+t.count);
 if(tag&&!facets.has(tag))facets.set(tag,0);
 const tags=[...facets].map(([label,count])=>({label,count})).sort((a,b)=>
  Number(a.label===unclassified)-Number(b.label===unclassified)||b.count-a.count);
 const rows=filter==='all'?data?.entries??[]:[];
 const message=error||home.error;
 function openKnowledge(term:string){
  setOrbit(false);setPersonal(true);setView('all');setFilter('all');setTag('');setQuery(term);setFocus(term);
  review.read(term);home.refresh();
 }
 const first=home.empty&&!connected;
 return <section className="settings-block ontology-settings">
  <div className="ontology-heading">
   <h2><BookOpen size={19}/>知识本体</h2>
   {!editor&&<button className="secondary" aria-haspopup="dialog" disabled={busy} onClick={()=>expand(undefined,explore?'':tag,explore?mode:'topics')}><Orbit size={16}/>本体星云</button>}
  </div>
  {data&&!data.shared&&!editor&&<OntologySources key={sourcePanel} source={source}
    initiallyOpen={sourcePanel>0} onConnect={onConnect}/>}
  {connected&&!editor&&<div className="kg-tabs" role="group" aria-label="知识本体视图">
   <button aria-pressed={explore} disabled={busy} onClick={()=>{setPersonal(false);review.read('');}}>关系图谱</button>
   <button aria-pressed={personal} onClick={()=>setPersonal(true)}>知识与口径</button>
   {explore&&<span>拖动旋转，滚轮缩放，点击查看来源</span>}
  </div>}
  {explore&&<OntologyExplorer summary={summary!} open={expand} mode={mode} setMode={setMode}/>}
  {orbit&&<NebulaDialog onClose={()=>setOrbit(false)} onSources={()=>{setOrbit(false);setSourcePanel(n=>n+1);}} onKnowledge={openKnowledge}
   source={source} initialView={location.view} initialTag={location.tag} initialNode={location.node}/>}
  {!connected&&source.reading&&!personal&&<SettingsLoading/>}
  <fieldset className="ontology-main" hidden={explore||(!connected&&source.reading&&!personal)} disabled={busy} aria-busy={busy||home.loading}>
   {message&&<div className="settings-error" role="alert" ref={alert}><p>{message}</p>
    <button className="secondary" onClick={()=>{setError('');home.refresh();}}>重新读取</button></div>}
   {notice&&<p className="settings-success" role="status">{notice}</p>}
   {!data&&home.loading&&<SettingsLoading/>}
   {edit?<DraftEditor renew={()=>review.read(review.term)} origin={edit} save={change} cancel={()=>setEditor(undefined)}/>:data&&!explore&&<>
    {data.shared&&<p className="form-note">共享知识由管理员审核发布。</p>}
    {first?<div className="ontology-start">
     <h3>{data.shared?'暂无共享知识':source.feeds.some(f=>f.running)?'小 K 正在整理群消息和会议':'让小 K 自动整理知识'}</h3>
     {!data.shared&&<p>{source.feeds.length?'数据源更新后，相关主题和口径线索会自动出现在这里。':'在「数据源」里开启自动更新，已有工作群和会议会一起纳入。'}</p>}
    </div>:<>
    <div className="ontology-tools">
     <SettingsSearch label="搜索主题" value={query} onChange={q=>{setQuery(q.slice(0,120));setFocus('');review.read('');}}/>
     <button className="secondary" aria-label="刷新本体" title="刷新本体" onClick={()=>{home.refresh();source.refresh();}}><RefreshCw size={14}/></button>
    </div>
    <SettingsTabs<HomeView> label="知识状态" value={view} onChange={show} panelGroup="ontology"
     tabs={tabs.filter(t=>!data.shared||t.id!=='pending'&&t.id!=='history')
      .map(t=>({...t,count:(filter!=='all'&&t.id===view?0:data.counts[t.id])+(t.id==='all'||t.id==='evidence'?live.length:0)}))}/>
    {showAuto&&!!summary?.rows.length&&<div className="kg-auto-summary">
     <span>{query||tag||filter!=='all'?'匹配':'小 K 已整理'} {live.length.toLocaleString('zh-CN')} 个主题{filter!=='definition'&&
       <>，其中 {live.filter(r=>r.definitions).length.toLocaleString('zh-CN')} 个含定义线索</>}</span>
     <select aria-label="筛选候选证据" value={filter} onChange={e=>{setFilter(e.target.value as EvidenceFilter);setTag('');review.read('');}}>
      <option value="all">所有线索</option><option value="definition">含定义</option><option value="cross">群聊和会议都提到</option>
     </select>
    </div>}
    <TagFilters tags={tags} selected={tag} select={name=>{setTag(name);review.read('');}}/>
    <div role="tabpanel" id="ontology-panel" aria-labelledby={'ontology-tab-'+view}>
     {home.loading&&!home.appending?<SettingsLoading/>:rows.map(entry=>'candidate' in entry?
      <article className="ontology-row" key={entry.candidate.id}>
       <div className="ontology-tools"><strong>{entry.candidate.term}</strong><DomainLabels tags={entry.tags}/>
        {entry.candidate.conflict&&<em>多种口径</em>}
        <small>{entry.candidate.sources.map(s=>sources[s]).join('、')} · {entry.candidate.count} 条 · {date(entry.candidate.occurredAt)}</small></div>
       <Evidence item={entry.candidate}/>
       {!data.shared&&<button className="secondary" onClick={()=>setEditor({domain:entry.domain,candidate:entry.candidate})}>据此起草</button>}
      </article>:<DefinitionRow key={entry.item.id} entry={entry} shared={data.shared} draft={setEditor} change={change}
       expanded={focus===entry.item.term&&focus===query||undefined}/>)}
     {showAuto&&!!live.length&&<AutomaticKnowledge key={JSON.stringify([tag,query,filter])} items={live}
       selected={review.term} preview={review.preview} read={review.read} busy={review.busy} error={review.error} readable={readable}
       draft={p=>setEditor({domain:p.domain,candidate:p.candidates[0]})} expire={review.expire} inspect={ref=>expand(ref,'','topics')}/>}
     {!home.loading&&!rows.length&&(!showAuto||!live.length)&&<p className="ontology-empty">
      {query||tag||filter!=='all'?'当前筛选没有匹配的记录。':empty[view]}</p>}
     {data.limited&&<p className="form-note">共享知识仅显示部分结果。</p>}
     {filter==='all'&&data.next!==undefined&&<button className="secondary" disabled={home.loading} onClick={()=>void home.more()}>加载更多记录</button>}
    </div>
    </>}
    {!data.shared&&<div className="ontology-manage">
     <button className="text-link" onClick={()=>setEditor({domain:data.domain})}><Plus size={14}/>新建定义</button>
     <span className="form-note">候选证据仅供核对，审核发布后才成为正式口径。</span>
    </div>}
   </>}
  </fieldset>
 </section>;
}
