import {useCallback,useEffect,useLayoutEffect,useMemo,useRef,useState} from 'react';
import {BookOpen,ChevronDown,Orbit,Plus,RefreshCw,ScanLine,Tags,Workflow} from 'lucide-react';
import type {HomePage,HomeView} from '../../../src/ontology/home';
import {tagCounts,unclassified} from '../../../src/ontology/domain-tags';
import type {OntologyScan} from '../../semantic-api';
import {api,explain} from './api';
import {SettingsLoading,SettingsSearch,SettingsTabs} from './settings-shared';
import {TopicPanel,lostSource,matchesTopic} from './ontology-topic';
import {DraftEditor,DefinitionRow,DomainLabels,ScanForm,Evidence,sources,date,type Origin,type Change} from './ontology-forms';
import {useOntologyHome} from './ontology-home';
import {previewTags} from './ontology-map';
import {NebulaDialog} from './nebula-dialog';
import {useRelations} from './ontology-relations';
import {OntologyExplorer} from './ontology-explorer';
import {OntologySources} from './ontology-sources';
import './ontology-settings.css';
import './ontology-relations.css';

type Preview=Awaited<ReturnType<typeof api.previewOntology>>&{domain:string;from:string;to:string};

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

export function OntologySettings({startEvidence=false,initialTerm='',onConnect}:{startEvidence?:boolean;initialTerm?:string;onConnect?:()=>void}){
 const [orbit,setOrbit]=useState(false),[scanning,setScanning]=useState(startEvidence);
 const [personal,setPersonal]=useState(!!initialTerm||startEvidence);
 const [location,setLocation]=useState<{node?:string;tag?:string}>({});
 const expand=useCallback((node?:string,tag?:string)=>{setLocation({node,tag});setOrbit(true);},[]);
 const [preview,setPreview]=useState<Preview>(),[crossOnly,setCrossOnly]=useState(false);
 const [view,setView]=useState<HomeView>('all');
 const [tag,setTag]=useState(''),[query,setQuery]=useState(initialTerm),[editor,setEditor]=useState<Origin>();
 const [focus,setFocus]=useState(initialTerm);
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const home=useOntologyHome(view,query,tag);
 const {data}=home;
 const source=useRelations(!!data&&!data.shared);
 const connected=!!data&&!data.shared&&!!source.graph?.links.length;
 const explore=connected&&!personal&&!editor;
 const locked=useRef(false),mounted=useRef(false),alert=useRef<HTMLDivElement>(null);
 const rangeRef=useRef<OntologyScan|undefined>(undefined),previewRef=useRef<Preview|undefined>(undefined);
 const labels=useMemo(()=>preview?previewTags(preview):undefined,[preview]);

 function release(value:Preview){
  void api.clearOntologyPreview({domain:value.domain,previewId:value.previewId}).catch(e=>{
   if(mounted.current&&!previewRef.current&&!lostSource(e))setError(explain(e));
  });
 }
 function clear(value:Preview,message?:string){
  if(previewRef.current!==value)return;
  previewRef.current=undefined;
  setOrbit(false);setPreview(undefined);setCrossOnly(false);setTag('');
  setEditor(old=>old?.candidate&&value.candidates.includes(old.candidate)
   ?{domain:old.domain,expiredId:old.candidate.id}:old);
  if(message)setNotice(message);
  release(value);
 }
 useLayoutEffect(()=>{
  mounted.current=true;
  return ()=>{
   mounted.current=false;
   if(previewRef.current)release(previewRef.current);
   previewRef.current=undefined;
  };
 },[]);
 useEffect(()=>{
  if(!preview)return;
  const expiry=window.setTimeout(()=>clear(preview,'预览已过期，请重新读取云之家。'),30*60*1000);
  return ()=>window.clearTimeout(expiry);
 },[preview]);
 useEffect(()=>{if(error||home.error)alert.current?.scrollIntoView({block:'nearest'});},[error,home.error]);
 useLayoutEffect(()=>{
  if(home.lostAccess&&previewRef.current)clear(previewRef.current);
 },[home.lostAccess]);

 async function run(work:()=>Promise<void>){
  if(locked.current)return;
  locked.current=true;setBusy(true);setError('');setNotice('');
  try{await work();}catch(e){
   if(lostSource(e)&&previewRef.current)clear(previewRef.current);
   setError(explain(e));
  }finally{locked.current=false;setBusy(false);}
 }
 function show(next:HomeView){
  setView(next);setTag('');setCrossOnly(false);
 }
 const change:Change=input=>void run(async()=>{
  await api.changeOntology(input);
  setEditor(undefined);setQuery('');
  show(input.action==='publish'?'current':input.action==='reject'?'history':'pending');
  setNotice(({draft:'草稿已保存',submit:'已提交审核',reject:'已驳回',publish:'已发布，按生效日期使用'})[input.action]);
  home.refresh();
 });
 const scan=(range:OntologyScan)=>void run(async()=>{
  if(previewRef.current)clear(previewRef.current);
  setQuery('');show('evidence');setNotice('正在读取云之家…');
  rangeRef.current=range;
  try{
   const result=await api.previewOntology(range);
   if(!result.previewId)throw Error('ontology_source_changed');
   const next={...result,domain:range.domain,from:range.from,to:range.to};
   if(!mounted.current){release(next);return;}
   previewRef.current=next;
   setPreview(next);setScanning(false);
   if(editor?.expiredId){
    const match=result.candidates.find(c=>c.id===editor.expiredId);
    if(!match)throw Error('ontology_source_changed');
    setEditor({domain:range.domain,candidate:match});
   }
  }finally{setNotice('');}
 });

 const fromCloud=preview?.candidates.filter(item=>matchesTopic(item.term,query)&&
  (!crossOnly||item.sources.includes('meeting')&&item.sources.includes('message')))??[];
 const live=fromCloud.filter(item=>!tag||labels?.get(item.term)?.includes(tag));
 const showLive=view==='all'||view==='evidence';
 const facets=new Map((crossOnly?[]:data?.tags??[]).map(t=>[t.label,t.count]));
 if(showLive)for(const t of tagCounts(fromCloud.map(c=>labels?.get(c.term)??[])))facets.set(t.label,(facets.get(t.label)??0)+t.count);
 if(tag&&!facets.has(tag))facets.set(tag,0);
 const tags=[...facets].map(([label,count])=>({label,count})).sort((a,b)=>
  Number(a.label===unclassified)-Number(b.label===unclassified)||b.count-a.count);
 const rows=crossOnly?[]:data?.entries??[];
 const message=error||home.error;
 const first=home.empty&&!preview;
 const openScan=()=>{setOrbit(false);setPersonal(true);setScanning(true);};
 function openKnowledge(term:string){
  setOrbit(false);setPersonal(true);setScanning(false);show('all');setQuery(term);setFocus(term);home.refresh();
 }
 return <section className="settings-block ontology-settings">
  <div className="ontology-heading">
   <h2><BookOpen size={19}/>知识本体</h2>
   {!editor&&<button className="secondary" aria-haspopup="dialog" disabled={busy} onClick={()=>expand(undefined,explore?'':tag)}><Orbit size={16}/>本体星云</button>}
  </div>
  {!connected&&<p className="settings-description">小 K 自动整理主题与关系，并标注领域。</p>}
  {data&&!data.shared&&!editor&&<OntologySources source={source} onConnect={onConnect}/>}
  {connected&&!editor&&<div className="kg-tabs" role="group" aria-label="知识本体视图">
   <button aria-pressed={explore} disabled={busy} onClick={()=>setPersonal(false)}>关系图谱</button>
   <button aria-pressed={personal} onClick={()=>setPersonal(true)}>知识与口径</button>
   {explore&&<span>拖动旋转，滚轮缩放，点击查看来源</span>}
  </div>}
  {explore&&<OntologyExplorer data={source.graph!} open={expand}/>}
  {orbit&&<NebulaDialog onClose={()=>setOrbit(false)} onScan={openScan} onKnowledge={openKnowledge}
   source={source} initialTag={location.tag} initialNode={location.node}
   preview={explore?undefined:preview} labels={explore?undefined:labels} onExpired={e=>{if(preview)clear(preview,explain(e));}}/>}
  {!connected&&source.reading&&!personal&&<SettingsLoading/>}
  <fieldset className="ontology-main" hidden={explore||(!connected&&source.reading&&!personal)} disabled={busy} aria-busy={busy||home.loading}>
   {message&&<div className="settings-error" role="alert" ref={alert}><p>{message}</p>
    <button className="secondary" onClick={()=>{setError('');home.refresh();}}>重新读取</button></div>}
   {notice&&<p className="settings-success" role="status">{notice}</p>}
   {!data&&home.loading&&<SettingsLoading/>}
   {editor?<DraftEditor renew={()=>{if(rangeRef.current)scan(rangeRef.current);}} origin={editor} save={change} cancel={()=>setEditor(undefined)}/>:data&&<>
    {data.shared&&<p className="form-note">共享知识由管理员审核发布。预览仅同步匿名来源标识，不上传群消息或会议原文。</p>}
    {first?!scanning&&<div className="ontology-start">
     <Workflow size={32} strokeWidth={1.5} aria-hidden/>
     <h3>{connected?'从证据中整理口径':'从群聊和会议开始'}</h3>
     <p>{connected?'选取一段群聊或会议，核对原文后再决定是否起草定义。':'展开「数据源」可开启自动更新。也可以选取范围临时预览。'}</p>
     <button className="primary" onClick={openScan}><ScanLine size={15}/>从云之家提取</button>
    </div>:<div className="ontology-tools">
     <SettingsSearch label="搜索主题" value={query} onChange={q=>{setQuery(q.slice(0,120));setFocus('');}}/>
     <button className="secondary" aria-label="刷新本体" title="刷新本体" onClick={home.refresh}><RefreshCw size={14}/></button>
     <button className="primary" aria-expanded={scanning} onClick={()=>scanning?setScanning(false):openScan()}><ScanLine size={15}/>从云之家提取</button>
    </div>}
    {scanning&&<ScanForm domain={data.domain} scan={scan} close={()=>setScanning(false)}/>}
    {!first&&<>
    {preview&&<div className="ontology-preview">
     <div role="status">
      <p>{preview.from} 至 {preview.to} · {preview.summary.messages} 条群消息 · {preview.summary.meetings} 场会议 · {preview.summary.minutes} 条纪要</p>
      <p>共 {preview.total} 个候选主题。{preview.total>preview.candidates.length&&<>列表仅显示前 {preview.candidates.length} 个。</>}
       {preview.partial&&'仅覆盖部分来源，请缩小范围再核对。'}{preview.nebulaLimited&&'关系较多，请缩小范围后查看星云。'}</p>
     </div>
     {showLive&&!!preview.summary.links&&<label className="ontology-check"><input type="checkbox" checked={crossOnly}
      onChange={e=>{setCrossOnly(e.target.checked);setTag('');}}/>只看群聊和会议都提到的主题（{preview.summary.links}）</label>}
     <button className="text-link" onClick={()=>clear(preview)}>清除预览</button>
    </div>}
    <SettingsTabs<HomeView> label="知识状态" value={view} onChange={show} panelGroup="ontology"
     tabs={tabs.filter(t=>!data.shared||t.id!=='pending'&&t.id!=='history')
      .map(t=>({...t,count:(crossOnly&&t.id===view?0:data.counts[t.id])+(t.id==='all'||t.id==='evidence'?live.length:0)}))}/>
    <TagFilters tags={tags} selected={tag} select={setTag}/>
    <div role="tabpanel" id="ontology-panel" aria-labelledby={'ontology-tab-'+view}>
     {showLive&&preview&&live.map(item=><article className="ontology-row" key={item.id}>
      <div className="ontology-tools"><strong>{item.term}</strong><DomainLabels tags={labels?.get(item.term)??[]}/>
       {item.conflict&&<em>多种口径</em>}
       <small>{item.sources.map(s=>sources[s]).join('、')} · {item.count} 条 · {date(item.occurredAt)}</small></div>
      <TopicPanel key={preview.previewId} topic={{domain:preview.domain,previewId:preview.previewId,term:item.term}}
       expire={e=>clear(preview,explain(e))} draft={data.shared?undefined:()=>setEditor({candidate:item,domain:preview.domain})}><Evidence item={item}/></TopicPanel>
     </article>)}
     {home.loading&&!home.appending?<SettingsLoading/>:rows.map(entry=>'candidate' in entry?
      <article className="ontology-row" key={entry.candidate.id}>
       <div className="ontology-tools"><strong>{entry.candidate.term}</strong><DomainLabels tags={entry.tags}/>
        {entry.candidate.conflict&&<em>多种口径</em>}
        <small>{entry.candidate.sources.map(s=>sources[s]).join('、')} · {entry.candidate.count} 条 · {date(entry.candidate.occurredAt)}</small></div>
       <Evidence item={entry.candidate}/>
       {!data.shared&&<button className="secondary" onClick={()=>setEditor({domain:entry.domain,candidate:entry.candidate})}>据此起草</button>}
      </article>:<DefinitionRow key={entry.item.id} entry={entry} shared={data.shared} draft={setEditor} change={change}
       expanded={focus===entry.item.term&&focus===query||undefined}/>)}
     {!home.loading&&!rows.length&&(!showLive||!live.length)&&<p className="ontology-empty">
      {query||tag||crossOnly?'当前筛选没有匹配的记录。':empty[view]}</p>}
     {data.limited&&<p className="form-note">共享知识仅显示部分结果。</p>}
     {!crossOnly&&data.next!==undefined&&<button className="secondary" disabled={home.loading} onClick={()=>void home.more()}>加载更多记录</button>}
    </div>
    </>}
    {!data.shared&&!scanning&&<div className="ontology-manage">
     <button className="text-link" onClick={()=>setEditor({domain:data.domain})}><Plus size={14}/>新建定义</button>
     {!first&&<span className="form-note">候选证据仅供核对，审核发布后才成为正式口径。</span>}
    </div>}
   </>}
  </fieldset>
 </section>;
}
