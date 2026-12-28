import {NebulaDialog} from './nebula-dialog';
import React,{useEffect,useLayoutEffect,useRef,useState} from 'react';
import {BookOpen,Plus,RefreshCw} from 'lucide-react';
import type {Candidate,Definition,Metric,PackItem} from '../../../src/ontology/types';
import type {OntologyChange,OntologyScan} from '../../semantic-api';
import {api,explain} from './api';
import {SettingField,SettingsLoading,SettingsSearch,SettingsTabs} from './settings-shared';
import {TopicPanel,lostSource,matchesTopic} from './ontology-topic';
import './ontology-settings.css';

const kinds={Concept:'概念',Metric:'指标',Rule:'规则',Page:'知识页',Term:'术语',Class:'类',Property:'属性',Relationship:'关系',SourceMapping:'数据映射',TypedPage:'结构化知识页',Decision:'决策'};
const labels={decided:'已定案',draft:'草稿',review:'待审核',published:'已发布',certified:'已认证',deprecated:'已停用',rejected:'已驳回',superseded:'已替代'};
const sources:Record<string,string>={meeting:'会议',message:'群消息',document:'文档',manual:'手工录入',ossie:'结构导入'};
const metrics=[['formula','计算公式'],['grain','统计粒度'],['timeBasis','时间口径'],['filters','过滤条件'],['unit','单位'],['owner','负责人']] as const;
const day=86_400_000;
const date=(at:number)=>new Date(Math.min(8.64e15,at+8*3600_000)).toISOString().split('T')[0];
const midnight=(s:string)=>Date.parse(s+'T00:00:00+08:00');
const active=(item:Definition)=>item.status==='draft'||item.status==='review';
type Listing=Awaited<ReturnType<typeof api.ontologyList>>;
type Preview=Awaited<ReturnType<typeof api.previewOntology>>&{from:string;to:string};
type Origin={candidate?:Candidate;base?:PackItem;expired?:boolean};
type Change=(input:OntologyChange)=>void;
type Tab='pending'|'current'|'evidence'|'history';

const relations:Record<string,string>={mentions:'提及',defines:'定义',discusses:'讨论',decision_hint:'决策线索',commitment_hint:'承诺线索'};
function Evidence({item}:{item:Candidate}){
 return <div className="ontology-examples">{(item.examples?.length?item.examples:[item]).slice(0,3).map((example,index)=>
  <blockquote key={index}>
   <small>{sources[example.source]} · {date(example.occurredAt)} · {relations[example.relation]}</small>
   <p>{example.excerpt}</p>
  </blockquote>)}</div>;
}

function DraftEditor({domain,origin,save,cancel,renew}:{domain:string;origin:Origin;save:Change;cancel:()=>void;renew:()=>void}){
 const {candidate,base}=origin;
 const [kind,setKind]=useState<Definition['kind']>(candidate?.kind??(base?.kind==='Decision'?undefined:base?.kind)??'Concept');
 const submit=(event:React.FormEvent<HTMLFormElement>)=>{
  event.preventDefault();
  const data=new FormData(event.currentTarget);
  const read=(key:string)=>String(data.get(key)??'').trim();
  const metric=kind==='Metric'?Object.fromEntries(metrics.map(([key])=>[key,read(key)])) as Metric:undefined;
  save({action:'draft',domain,kind,term:read('term'),definition:read('definition'),metric,evidence:candidate?.id});
 };
 return <form onSubmit={submit} className="ontology-editor">
  <h3>{base?'起草新版本':'新建定义'}</h3>
  {origin.expired&&<button type="button" className="secondary" onClick={renew}>按原范围重新预览</button>}
  {candidate&&!origin.expired&&<><p className="form-note">{candidate.conflict?'来源之间有冲突，已保留不同说法。请先核对适用范围。':'小K已提取来源，草稿仅供核对。'}发布后，授权的智能体可以读取定义。</p>
   <Evidence item={candidate}/></>}
  <div className="ontology-grid">
   <SettingField label="名称"><input name="term" autoFocus={!candidate&&!base} required maxLength={80} readOnly={!!(candidate||base)} defaultValue={candidate?.term??base?.term}/></SettingField>
   <SettingField label="类型"><select value={kind} disabled={!!base} onChange={e=>setKind(e.target.value as typeof kind)}>{Object.entries(kinds).filter(([id])=>id!=='Decision').map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></SettingField>
  </div>
  <SettingField label="定义"><textarea key={origin.expired?'expired':candidate?.id} name="definition" required autoFocus={!!(candidate||base)} rows={4} maxLength={2000} defaultValue={base?.definition??candidate?.suggestion}/></SettingField>
  {kind==='Metric'&&<div className="ontology-grid">{metrics.map(([key,label])=>
   <SettingField key={key} label={label}><input required name={key} defaultValue={base?.metric?.[key]} maxLength={key==='formula'?1000:200}/></SettingField>)}</div>}
  <div className="integration-buttons"><button className="primary" disabled={origin.expired}>保存草稿</button><button className="secondary" type="button" onClick={cancel}>取消</button></div>
 </form>;
}

function GroupPicker({domain,selected,setSelected}:{domain:string;selected:string[];setSelected:(ids:string[])=>void}){
 const [groups,setGroups]=useState<{id:string;name:string}[]>(),[query,setQuery]=useState('');
 const [busy,setBusy]=useState(false),[error,setError]=useState('');
 async function read(){
  setBusy(true);setError('');setSelected([]);setGroups(undefined);setQuery('');
  try{setGroups((await api.ontologyGroups({domain})).groups);}catch(e){setError(explain(e));}finally{setBusy(false);}
 }
 const filtered=groups?.filter(g=>matchesTopic(g.name,query));
 return <div className="ontology-groups">
  <div className="ontology-tools">
   <button type="button" className="secondary" disabled={busy} onClick={()=>void read()}>{busy?'正在读取…':groups?'刷新群列表':'选择工作群'}</button>
   <span className="form-note">已选 {selected.length} / 5 个群。仅查会议可留空。</span>
  </div>
  {error&&<p role="alert" className="settings-error">{error}</p>}
  {groups&&<>
   <SettingsSearch label="搜索最近的工作群" value={query} onChange={setQuery}/>
   <div className="ontology-options">{filtered?.length?filtered.map(group=>{
    const checked=selected.includes(group.id);
    return <label key={group.id} className="ontology-check">
     <input type="checkbox" checked={checked} disabled={!checked&&selected.length>=5}
      onChange={()=>setSelected(checked?selected.filter(id=>id!==group.id):[...selected,group.id])}/>{group.name}
    </label>;
   }):<p className="form-note">没有匹配的工作群。</p>}</div>
  </>}
  {!!selected.length&&<div className="ontology-tools">{selected.map(id=><button key={id} type="button" className="text-link"
   onClick={()=>setSelected(selected.filter(value=>value!==id))}>{groups?.find(g=>g.id===id)?.name??id} ×</button>)}</div>}
 </div>;
}

function ScanForm({domain,scan}:{domain:string;scan:(range:OntologyScan)=>void}){
 const [meetings,setMeetings]=useState(false),[groupIds,setGroupIds]=useState<string[]>([]);
 return <form className="ontology-editor" onSubmit={event=>{
  event.preventDefault();
  const data=new FormData(event.currentTarget);
  scan({domain,groupIds,meetings,from:String(data.get('from')),to:String(data.get('to'))});
 }}>
  <h3>从云之家提取候选</h3>
  <p className="form-note">仅按所选范围读取。预览摘录不入库。起草、提交和发布时会重新核验来源，预览 30 分钟后失效。日期按北京时间计算，最多 180 天。</p>
  <div className="ontology-grid">
   <SettingField label="开始日期"><input required type="date" name="from" defaultValue={date(Date.now()-6*day)}/></SettingField>
   <SettingField label="结束日期"><input required type="date" name="to" defaultValue={date(Date.now())}/></SettingField>
  </div>
  <GroupPicker domain={domain} selected={groupIds} setSelected={setGroupIds}/>
  <div className="integration-buttons">
   <label className="ontology-check"><input type="checkbox" checked={meetings} onChange={e=>setMeetings(e.target.checked)}/>读取会议和纪要</label>
   <button className="primary" disabled={!(meetings||groupIds.length)||groupIds.length>5}>开始预览</button>
  </div>
 </form>;
}

function Review({item,domain,current,change}:{item:Definition;domain:string;current?:PackItem;change:Change}){
 const [reason,setReason]=useState(''),[start,setStart]=useState(''),[end,setEnd]=useState('');
 const certify=item.kind==='Metric'&&item.status==='review';
 const target={domain,id:item.id,revision:item.revision};
 const publish=()=>change({action:'publish',...target,reason,...(certify?{validFrom:midnight(start),validUntil:midnight(end)+day}:{})});
 return <>
  {current&&<div className="ontology-compare">
   <strong>现行版本 v{current.version}</strong>
   <p>{current.definition}</p>
   {current.metric&&<MetricView value={current.metric}/>}
   <p className="form-note">请核对差异。新版本生效后将替代现行定义。</p>
  </div>}
  {certify&&<div className="ontology-grid">
   <SettingField label="生效日（北京时间）"><input type="date" value={start} onChange={e=>setStart(e.target.value)}/></SettingField>
   <SettingField label="最后有效日（含当天）"><input type="date" min={start} value={end} onChange={e=>setEnd(e.target.value)}/></SettingField>
  </div>}
  <SettingField label={item.status==='review'?'审核意见':'驳回原因'}><input value={reason} maxLength={1000} onChange={e=>setReason(e.target.value)} placeholder={item.status==='review'?'发布或驳回时请说明原因':'提交审核时请留空'}/></SettingField>
  <div className="integration-buttons">
   {item.status==='draft'?<button className="primary" disabled={!!reason.trim()} onClick={()=>change({action:'submit',...target})}>提交审核</button>:
    <button className="primary" onClick={publish} disabled={!reason.trim()||certify&&(!start||!end||end<start)}>{certify?'认证并发布':'确认发布'}</button>}
   <button className="secondary" disabled={!reason.trim()} onClick={()=>change({action:'reject',...target,reason})}>驳回</button>
  </div>
 </>;
}

function MetricView({value}:{value:Metric}){
 return <dl>{metrics.map(([key,label])=><React.Fragment key={key}><dt>{label}</dt><dd>{value[key]}</dd></React.Fragment>)}</dl>;
}

function DefinitionRow({item,list,domain,change,draft,evidence}:{item:Definition|PackItem;list:Listing;domain:string;change:Change;draft:(source:Origin)=>void;evidence:Candidate[]}){
 const formal='source' in item;
 const revision=formal?list.items.find(i=>i.id===item.source.approval):item;
 const candidate=evidence.find(e=>e.id===revision?.evidence);
 const conflict=candidate?.conflict||(formal?item.conflict:active(item)&&list.items.some(i=>i.id!==item.id&&i.concept===item.concept&&active(i)));
 return <details className="ontology-row">
  <summary>
   <strong>{item.term}</strong>
   {conflict&&<em>口径待核对</em>}
   {formal&&item.stale&&<em>来源已变化</em>}
   <small>{item.kind==='Decision'?'决策':kinds[item.kind]} · {labels[item.status]}{item.version>0&&(!('author' in item)||!active(item))?' · v'+item.version:''}</small>
  </summary>
  <p>{item.definition}</p>
  {item.metric&&<MetricView value={item.metric}/>}
  {item.validFrom&&<p className="form-note">生效日 {date(item.validFrom)}{item.validUntil?' · 最后有效日 '+date(item.validUntil-1):''}</p>}
  {revision&&<p className="form-note">{revision.author.startsWith('agent:')?'智能体提议':'人工起草'} · {date(revision.recordedAt)}{revision.evidence?' · 已关联来源':''}</p>}
  {revision?.reason&&<p>审核意见　{revision.reason}</p>}
  {candidate&&<Evidence item={candidate}/>}
  {!list.shared&&item.kind!=='Decision'&&(formal?<button className="secondary" onClick={()=>draft({base:item})}>起草新版本</button>:<>
   {active(item)&&<Review domain={domain} item={item} current={list.current.find(i=>i.id===item.concept)} change={change}/>}
  </>)}
 </details>;
}

function DomainPanel({domain,startEvidence}:{domain:string;startEvidence:boolean}){
 const [orbit,setOrbit]=useState(false);
 const [list,setList]=useState<Listing>(),[preview,setPreview]=useState<Preview>();
 const [crossOnly,setCrossOnly]=useState(false);
 const rangeRef=useRef<OntologyScan|undefined>(undefined);
 const [tab,setTab]=useState<Tab>(startEvidence?'evidence':'pending'),[query,setQuery]=useState(''),[editor,setEditor]=useState<Origin>();
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const locked=useRef(false),alert=useRef<HTMLDivElement>(null);
 const mounted=useRef(false),previewRef=useRef<Preview|undefined>(undefined);
 function release(value:Preview){
  void api.clearOntologyPreview({domain,previewId:value.previewId}).catch(e=>{
   if(mounted.current&&!previewRef.current&&!lostSource(e))setError(explain(e));
  });
 }
 function clear(value:Preview,message?:string){
  if(previewRef.current!==value)return;
  previewRef.current=undefined;
  setOrbit(false);
  setPreview(undefined);
  setCrossOnly(false);
  setEditor(editor=>editor?.candidate&&value.candidates.includes(editor.candidate)
   ?{...editor,expired:true,candidate:{...editor.candidate,excerpt:'',examples:[],suggestion:undefined}}:editor);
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
 useEffect(()=>{if(error)alert.current?.scrollIntoView({block:'nearest'});},[error]);
 async function run(work:()=>Promise<void>){
  if(locked.current)return;
  locked.current=true;setBusy(true);setError('');setNotice('');
  try{await work();}catch(e){
   if(lostSource(e)&&previewRef.current)clear(previewRef.current);
   setError(explain(e));
  }finally{locked.current=false;setBusy(false);}
 }
 const load=async()=>{
  const data=await api.ontologyList({domain});
  if (data.shared && (tab==='pending'||tab==='history')) setTab('current');
  setList(data);
 };
 useEffect(()=>{void run(load);},[]);
 const change:Change=input=>void run(async()=>{
  await api.changeOntology(input);
  setEditor(undefined);setQuery('');
  setTab(input.action==='publish'?'current':input.action==='reject'?'history':'pending');
  setNotice(({create:'',draft:'草稿已保存',submit:'已提交审核',reject:'已驳回',publish:'已发布，按生效日期使用'})[input.action]);
  setList(undefined);
  await load();
 });
 const scan=(range:OntologyScan)=>void run(async()=>{
  if(previewRef.current)clear(previewRef.current);
  setQuery('');setCrossOnly(false);
  setNotice('正在读取云之家…');
  rangeRef.current=range;
  try{
   const result=await api.previewOntology(range);
   if(!result.previewId)throw Error('ontology_source_changed');
   const next={...result,from:range.from,to:range.to};
   if(!mounted.current){release(next);return;}
   previewRef.current=next;
   setPreview(next);
   if(editor?.expired){
    const match=result.candidates.find(c=>c.id===editor.candidate?.id);
    if(!match)throw Error('ontology_source_changed');
    setEditor({candidate:match});
   }
  }finally{setNotice('');}
 });
 const pending=list?.items.filter(active)??[];
 const current=list?.current??[];
 const history=list?.items.filter(i=>!active(i)&&!current.some(c=>c.source.approval===i.id))??[];
 const evidence=[...preview?.candidates??[],...list?.candidates??[]];
 const rows=tab==='evidence'?(crossOnly?evidence.filter(i=>i.sources.includes('meeting')&&i.sources.includes('message')):evidence):tab==='current'?current:tab==='history'?history:pending;
 const filtered=rows.filter(i=>matchesTopic(i.term,query));
 const more=()=>void run(async()=>{
  if(!list)return;
  const offset=Math.max(list.items.length,list.current.length,list.candidates.length);
  const next=await api.ontologyList({domain,offset});
  setList({...list,items:list.items.concat(next.items),current:list.current.concat(next.current),
   candidates:list.candidates.concat(next.candidates),truncated:next.truncated});
 });
 return <fieldset className="ontology-main" disabled={busy} aria-busy={busy}>
  {error&&<div className="settings-error" role="alert" ref={alert}><p>{error}</p><button className="secondary" onClick={()=>void run(load)}>重新读取</button></div>}
  {notice&&<p className="settings-success" role="status">{notice}</p>}
  {!list&&!error&&<SettingsLoading/>}
  {editor?<DraftEditor domain={domain} renew={()=>{if(rangeRef.current)scan(rangeRef.current);}} origin={editor} save={change} cancel={()=>setEditor(undefined)}/>:list&&<>
   <div className="ontology-tools">
    <SettingsSearch label="按名称筛选" value={query} onChange={setQuery}/>
    <button className="secondary" onClick={()=>void run(load)}><RefreshCw size={14}/>刷新</button>
    {!list.shared&&<button className="primary" onClick={()=>setEditor({})}><Plus size={15}/>新建定义</button>}
   </div>
   <SettingsTabs<Tab> label="知识状态" value={tab} onChange={setTab} panelGroup="ontology" tabs={list.shared?[
    {id:'current',label:'当前生效',count:current.length},{id:'evidence',label:'候选证据',count:evidence.length},
   ]:[
    {id:'pending',label:'草稿与审核',count:pending.length},{id:'current',label:'当前生效',count:current.length},
    {id:'evidence',label:'候选证据',count:evidence.length},{id:'history',label:'其他版本',count:history.length},
   ]}/>
   <div role="tabpanel" id="ontology-panel" aria-labelledby={'ontology-tab-'+tab}>
    {tab==='evidence'&&<>
     <div className="ontology-tools">
      <button className="secondary" aria-haspopup="dialog" onClick={()=>setOrbit(true)}>本体星云</button>
      <span className="form-note">{preview?.nebulaLimited?'关系数量超过预览上限，请缩小扫描范围。':preview?.nebula?.links.length?'探索本次预览的主题和来源。':'打开本机快照，或先读取云之家再查看关系。'}</span>
     </div>
     {orbit&&<NebulaDialog onClose={()=>setOrbit(false)} onScan={()=>{setOrbit(false);document.querySelector<HTMLInputElement>('.ontology-editor [name=from]')?.focus();}}
       preview={preview&&{...preview,domain}} onExpired={e=>{setOrbit(false);if(preview)clear(preview,explain(e));}}/>}
     <ScanForm domain={domain} scan={scan}/>
     {preview&&<div className="ontology-tools">
      <div role="status">
       {preview.summary&&<p>{preview.from} 至 {preview.to}，共读取 {preview.summary.messages} 条群消息和 {preview.summary.meetings} 条会议日程，其中 {preview.summary.minutes} 条有纪要。</p>}
       <p>共找到 {preview.total} 个候选主题。{preview.total>preview.candidates.length&&<>仅显示前 {preview.candidates.length} 个。</>}{preview.partial&&'仅覆盖部分来源，请缩小范围再核对。'}</p>
      </div>
      {!!preview.summary?.links&&<label className="ontology-check"><input type="checkbox" checked={crossOnly} onChange={e=>setCrossOnly(e.target.checked)}/>只看群聊和会议都提到的主题（{preview.summary.links}）</label>}
      <button className="text-link" onClick={()=>clear(preview)}>清除预览</button></div>}
    </>}
    {!filtered.length&&<p className="settings-description">{query?'当前列表没有匹配的名称。':({
     pending:'暂无待审核的定义。小K会从文档、消息和会议中自动提取候选证据。',
     current:'已发布且在有效期内的定义会显示在这里。',evidence:'暂无候选证据。',history:'暂无待生效、已替代、停用或驳回的版本。',
    })[tab]}</p>}
    {filtered.map(item=>'excerpt' in item?<article className="ontology-row" key={item.id}>
     <div className="ontology-tools"><strong>{item.term}</strong>{item.conflict&&<em>多种口径</em>}
      <small>{item.sources.map(s=>sources[s]).join('、')} · {item.count} 条 · {date(item.occurredAt)}</small></div>
     {preview?.candidates.includes(item)
      ?<TopicPanel key={preview.previewId} topic={{domain,previewId:preview.previewId,term:item.term}}
        expire={e=>clear(preview,explain(e))} draft={list.shared?undefined:()=>setEditor({candidate:item})}><Evidence item={item}/></TopicPanel>
      :<><Evidence item={item}/><button className="secondary" onClick={()=>setEditor({candidate:item})}>据此起草</button></>}
    </article>:<DefinitionRow key={item.id} item={item} domain={domain} list={list} draft={setEditor} change={change} evidence={evidence}/>)}
    {tab==='pending'&&!pending.length&&!query&&<button className="secondary" onClick={()=>setTab('evidence')}>从云之家预览候选</button>}
    {list.limited&&tab==='current'&&<p className="form-note">此处仅展示前 500 条，可使用命令行按关键词查询更多口径。</p>}
    {list.truncated&&<button className="secondary" onClick={more}>加载更多记录</button>}
   </div>
  </>}
 </fieldset>;
}

export function OntologySettings({startEvidence=false}:{startEvidence?:boolean}){
 const [shared,setShared]=useState(false);
 const [domains,setDomains]=useState<string[]>(),[domain,setDomain]=useState(''),[adding,setAdding]=useState(false);
 const [error,setError]=useState(''),[busy,setBusy]=useState(false);
 async function load(create?:string){
  setBusy(true);setError('');
  try{
   if(create)await api.changeOntology({action:'create',domain:create});
   const data=await api.ontologyDomains();
   setShared(!!data.shared);setDomains(data.domains);setDomain(create??data.domains[0]??'');setAdding(false);
  }catch(e){setError(explain(e));}finally{setBusy(false);}
 }
 useEffect(()=>{void load();},[]);
 return <section className="settings-block ontology-settings">
  <h2><BookOpen size={19}/>知识与口径</h2>
  <p className="settings-description">按业务领域管理概念、规则和指标。群消息和会议只作为证据，审核发布后，授权的智能体才能查询正式定义。</p>
  {error&&<div className="settings-error" role="alert">{error}{!domains&&<button className="secondary" disabled={busy} onClick={()=>void load()}>重新读取</button>}</div>}
  {!domains&&busy&&<SettingsLoading/>}
  {domains&&(adding||!domain?<form className="ontology-editor" onSubmit={e=>{
    e.preventDefault();void load(String(new FormData(e.currentTarget).get('name')));
   }}>
   <h3>{domain?'新建领域':'创建第一个领域'}</h3>
   <SettingField label="领域标识" hint="用小写字母开头，可包含数字和连字符。">
    <input required name="name" autoFocus placeholder="例如 sales" pattern="[a-z][a-z0-9\-]{0,47}" maxLength={48} disabled={busy}/>
   </SettingField>
   <div className="integration-buttons"><button className="primary" disabled={busy}>创建领域</button>{domain&&<button type="button" className="secondary" disabled={busy} onClick={()=>{setAdding(false);setError('');}}>取消</button>}</div>
  </form>:<div className="ontology-tools">
   <select aria-label="业务领域" value={domain} onChange={event=>setDomain(event.target.value)}>{domains.map(name=><option key={name}>{name}</option>)}</select>
   {shared?<span className="form-note">共享领域 · 由管理员审核发布。预览时仅同步匿名来源标识，不上传群消息或会议原文。</span>:
    <button className="text-link" onClick={()=>setAdding(true)}><Plus size={14}/>新建领域</button>}
  </div>)}
  {domain&&!adding&&<DomainPanel key={domain} domain={domain} startEvidence={startEvidence}/>}
 </section>;
}
