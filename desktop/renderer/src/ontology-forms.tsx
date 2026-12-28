import React,{useState} from 'react';
import type {Candidate,Definition,Metric,PackItem} from '../../../src/ontology/types';
import type {OntologyChange,OntologyScan} from '../../semantic-api';
import type {KnowledgeEntry} from '../../../src/ontology/home';
import {api,explain} from './api';
import {SettingField,SettingsSearch} from './settings-shared';
import {matchesTopic} from './ontology-topic';

const kinds={Concept:'概念',Metric:'指标',Rule:'规则',Page:'知识页',Term:'术语',Class:'类',Property:'属性',Relationship:'关系',SourceMapping:'数据映射',TypedPage:'结构化知识页'};
const labels={decided:'已定案',draft:'草稿',review:'待审核',published:'已发布',certified:'已认证',deprecated:'已停用',rejected:'已驳回',superseded:'已替代'};
export const sources:Record<string,string>={meeting:'会议',message:'群消息',document:'文档',manual:'手工录入',ossie:'结构导入'};
const metrics=[['formula','计算公式'],['grain','统计粒度'],['timeBasis','时间口径'],['filters','过滤条件'],['unit','单位'],['owner','负责人']] as const;
const day=86_400_000;
export const date=(at:number)=>new Date(Math.min(8.64e15,at+8*3600_000)).toISOString().split('T')[0];
const midnight=(s:string)=>Date.parse(s+'T00:00:00+08:00');
const active=(item:Definition)=>item.status==='draft'||item.status==='review';
export type Origin={domain:string;candidate?:Candidate;base?:PackItem;expiredId?:string};
export type Change=(input:Exclude<OntologyChange,{action:'create'}>)=>void;

const relations:Record<string,string>={mentions:'提及',defines:'定义',discusses:'讨论',decision_hint:'决策线索',commitment_hint:'承诺线索'};
export function Evidence({item}:{item:Candidate}){
 return <div className="ontology-examples">{(item.examples?.length?item.examples:[item]).slice(0,3).map((example,index)=>
  <blockquote key={index}>
   <small>{sources[example.source]} · {date(example.occurredAt)} · {relations[example.relation]}</small>
   <p>{example.excerpt}</p>
  </blockquote>)}</div>;
}

export function DraftEditor({origin,save,cancel,renew}:{origin:Origin;save:Change;cancel:()=>void;renew:()=>void}){
 const {candidate,base,domain}=origin;
 const [kind,setKind]=useState<Definition['kind']>(candidate?.kind??(base?.kind==='Decision'?undefined:base?.kind)??'Concept');
 if(origin.expiredId)return <div className="ontology-editor">
  <p>来源预览已失效，重新核对后再起草。</p>
  <div className="integration-buttons"><button type="button" className="primary" onClick={renew}>按原范围重新预览</button>
   <button type="button" className="secondary" onClick={cancel}>取消</button></div>
 </div>;
 const submit=(event:React.FormEvent<HTMLFormElement>)=>{
  event.preventDefault();
  const data=new FormData(event.currentTarget);
  const read=(key:string)=>String(data.get(key)??'').trim();
  const metric=kind==='Metric'?Object.fromEntries(metrics.map(([key])=>[key,read(key)])) as Metric:undefined;
  save({action:'draft',domain,kind,term:read('term'),definition:read('definition'),metric,evidence:candidate?.id});
 };
 return <form onSubmit={submit} className="ontology-editor">
  <h3>{base?'起草新版本':'新建定义'}</h3>
  {candidate&&<><p className="form-note">{candidate.conflict?'来源之间有冲突，已保留不同说法。请先核对适用范围。':'小K已提取来源，草稿仅供核对。'}发布后，授权的智能体可以读取定义。</p>
   <Evidence item={candidate}/></>}
  <div className="ontology-grid">
   <SettingField label="名称"><input name="term" autoFocus={!candidate&&!base} required maxLength={80} readOnly={!!(candidate||base)} defaultValue={candidate?.term??base?.term}/></SettingField>
   <SettingField label="类型"><select value={kind} disabled={!!base} onChange={e=>setKind(e.target.value as typeof kind)}>{Object.entries(kinds).map(([id,label])=><option key={id} value={id}>{label}</option>)}</select></SettingField>
  </div>
  <SettingField label="定义"><textarea key={candidate?.id} name="definition" required autoFocus={!!(candidate||base)} rows={4} maxLength={2000} defaultValue={base?.definition??candidate?.suggestion}/></SettingField>
  {kind==='Metric'&&<div className="ontology-grid">{metrics.map(([key,label])=>
   <SettingField key={key} label={label}><input required name={key} defaultValue={base?.metric?.[key]} maxLength={key==='formula'?1000:200}/></SettingField>)}</div>}
  <div className="integration-buttons"><button className="primary">保存草稿</button><button className="secondary" type="button" onClick={cancel}>取消</button></div>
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

export function ScanForm({domain,scan,close}:{domain:string;scan:(range:OntologyScan)=>void;close:()=>void}){
 const [meetings,setMeetings]=useState(false),[groupIds,setGroupIds]=useState<string[]>([]);
 return <form className="ontology-editor" onSubmit={event=>{
  event.preventDefault();
  const data=new FormData(event.currentTarget);
  scan({domain,groupIds,meetings,from:String(data.get('from')),to:String(data.get('to'))});
 }}>
  <h3>从云之家提取</h3>
  <p className="form-note">仅按所选范围读取。预览摘录不入库。起草、提交和发布时会重新核验来源，预览 30 分钟后失效。日期按北京时间计算，最多 180 天。</p>
  <div className="ontology-grid">
   <SettingField label="开始日期"><input required type="date" name="from" defaultValue={date(Date.now()-6*day)}/></SettingField>
   <SettingField label="结束日期"><input required type="date" name="to" defaultValue={date(Date.now())}/></SettingField>
  </div>
  <GroupPicker domain={domain} selected={groupIds} setSelected={setGroupIds}/>
  <div className="integration-buttons">
   <label className="ontology-check"><input type="checkbox" checked={meetings} onChange={e=>setMeetings(e.target.checked)}/>读取会议和纪要</label>
   <button className="primary" disabled={!(meetings||groupIds.length)||groupIds.length>5}>提取并自动归类</button>
   <button type="button" className="secondary" onClick={close}>收起</button>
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

export function DomainLabels({tags}:{tags:string[]}){
 return <span className="ontology-labels" aria-label="自动领域标签">{tags.map(name=><span key={name}>{name}</span>)}</span>;
}

export function DefinitionRow({entry,shared,change,draft,expanded}:{
 entry:KnowledgeEntry;shared:boolean;change:Change;draft:(source:Origin)=>void;expanded?:boolean;
}){
 const {domain,item,current,tags,conflict,evidence:candidate}=entry;
 const formal='source' in item;
 const revision=formal?entry.revision:item;
 return <details className="ontology-row" open={expanded}>
  <summary>
   <strong>{item.term}</strong><DomainLabels tags={tags}/>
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
  {formal&&item.decision?.reason&&<p>定案理由　{item.decision.reason}</p>}
  {!shared&&item.kind!=='Decision'&&(formal?<button className="secondary" onClick={()=>draft({base:item,domain})}>起草新版本</button>:<>
   {active(item)&&<Review domain={domain} item={item} current={current} change={change}/>}
  </>)}
 </details>;
}
