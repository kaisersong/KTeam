import type {AgendaWorkspace} from '../../../../../src/protocol/official-plugins';
import {Agenda} from './agenda';
import type {PluginNavigation} from './index';
import {Modal} from '../../components';
import {AttentionWorkbench} from '../../attention-workbench';
import {ProductLogo} from '../../product-logo';
import {useCallback,useEffect,useRef,useState} from 'react';
import {api,explain} from '../../api';
import {AssistantWatches} from '../../assistant-watch';
import {AssistantWatchPrompts} from '../../assistant-watch-prompts';
import type {WatchPrompt,WatchProposal} from '../../../../../src/protocol/assistant-watch';
import {Check,ChevronRight,Reply} from 'lucide-react';
import {messagePriorities,dailyBriefDeliveryLabels,dailyCoverageDescription,dailyPresetIds,dailyPresets,type DailyPreset,type DailyPresetSelection,type DailyBriefDelivery,type AssistantConnectorSetup} from '../../../../../src/protocol/assistant-daily-types';
import type {DailyConfiguration,DailyCoverage,DailyItem,DailySource} from '../../../../../src/protocol/assistant-daily';

const slots=['morning','midday','evening'] as const;
const slotLabel={morning:'早报',midday:'午报',evening:'晚报'};
function SourceLogo({source}:{source:DailySource}){
 if(source.kind==='news')return null;
 const product=source.kind.startsWith('yzj-')?'yzj':source.provider;
 return <ProductLogo product={product} kind={source.kind==='mail'?'mail':'connector'} size={15}/>;
}
const kindLabel={mail:'邮件','yzj-message':'云之家消息','yzj-calendar':'云之家日程','yzj-doc':'云之家知识库',news:'公开资讯','enterprise-message':'企业消息','enterprise-calendar':'企业日程'};
const key=(source:DailySource)=>JSON.stringify([source.kind,source.account,source.id]);
const format=(at:number,timeZone?:string)=>new Intl.DateTimeFormat('zh-CN',{timeZone,dateStyle:'short',timeStyle:'short'}).format(at);
interface Draft {
 id:string; previousRevision:number; config:DailyConfiguration; skips:string[]; preset?:DailyPreset;
 change:{sourceKinds?:DailySource['kind'][];removeSourceKinds?:DailySource['kind'][];skipToday?:keyof typeof slotLabel};
}
interface Plan {
 config:DailyConfiguration|null;
 revision:number;
 draft?:Draft;
 connectorSetup?:AssistantConnectorSetup;
 yzjNeedsLogin?:boolean;
 watchPrompts?:WatchPrompt[];
 watchProposal?:WatchProposal;
 next?:{slot:keyof typeof slotLabel;next:number}|null;
}
interface Today extends Plan {
 items:DailyItem[];
 coverage:DailyCoverage[];
 briefs:{id:string;slot:keyof typeof slotLabel;day:string;at:number;items:DailyItem[];coverage:DailyCoverage[];missed?:boolean;delivery?:DailyBriefDelivery}[];
}
function describePlan(config:DailyConfiguration) {
 if(config.paused)return '每日工作已暂停';
 const schedule=slots.flatMap(slot=>config.schedule[slot]?[slotLabel[slot]+' '+config.schedule[slot]]:[]);
 return schedule.length?schedule.join(' · '):'未设置简报时段';
}

export function AssistantDailyPlan({onPlan,onConnect,onApplied,onOpenSetup,conversation=false,showConfirmed=false}:{onPlan:()=>void;onConnect?:(connector:keyof AssistantConnectorSetup)=>void;onApplied?:()=>void;onOpenSetup?:()=>void;conversation?:boolean;showConfirmed?:boolean}){
 const [data,setData]=useState<Plan>();
 const [loadError,setLoadError]=useState('');
 const [choiceError,setChoiceError]=useState('');
 const [showChoices,setShowChoices]=useState(false);
 const [choosing,setChoosing]=useState<DailyPresetSelection['preset']>();
 const request=useRef(0);
 const load=useCallback(async()=>{
  const id=++request.current;
  try{
   const plan=await api.dailyWorkPlan();
   if(id===request.current){setData(plan);setLoadError('');}
  }catch(e){if(id===request.current)setLoadError(explain(e));}
 },[]);
 useEffect(()=>{
  void load();
  const timer=setInterval(()=>void load(),3000);
  return ()=>{clearInterval(timer);request.current++;};
 },[load]);
 if(!data)return loadError?<p className="settings-error" role="alert">{loadError}</p>:null;
 const choose=async(preset:DailyPresetSelection['preset'])=>{
  if(choosing)return;
  setChoosing(preset);setChoiceError('');
  try{
   const plan=await api.chooseDailyWorkPreset({preset,expectedRevision:data.revision,expectedDraftId:data.draft?.id??null});
   request.current++;
   setData(current=>({...plan,connectorSetup:current?.connectorSetup}));
   setShowChoices(false);
  }catch(e){setChoiceError(explain(e));void load();}
  finally{setChoosing(undefined);}
 };
 const setup=data.connectorSetup;
 const connect=onConnect&&(setup?.enterprise||setup?.mail)&&!data.yzjNeedsLogin?<aside className="assistant-daily-actions" aria-label="小 K 的连接引导">
  <span>连接后，就可以把{setup.enterprise&&setup.mail?'群消息、日程和邮件':setup.enterprise?'群消息和日程':'待处理邮件'}加进简报。</span>
  {setup.enterprise&&<button type="button" className="secondary" onClick={()=>onConnect('enterprise')}>连接企业通讯</button>}
  {setup.mail&&<button type="button" className="secondary" onClick={()=>onConnect('mail')}>连接邮箱</button>}
 </aside>:null;
 const guide=<>{data.yzjNeedsLogin?<aside className="assistant-daily-actions" aria-label="云之家连接提醒">
  <span>云之家需要重新登录，小 K 暂时无法读取已选来源。</span>
  {onConnect&&<button type="button" className="secondary" onClick={()=>onConnect('enterprise')}>前往登录</button>}
 </aside>:connect}
  {conversation&&<AssistantWatchPrompts proposal={data.watchProposal} prompts={data.watchPrompts} onUpdate={load}/>}
 </>;
 if(conversation)return <>{guide}{data.draft&&<button type="button" className="secondary" onClick={onOpenSetup}>查看待确认的简报安排<ChevronRight size={15}/></button>}</>;
 if(showChoices||!data.config&&!data.draft)return <>{guide}<section className="proposal-card assistant-daily-choices" aria-label="选择每日工作方案">
  <h3>选一个简报安排</h3>
  {!data.config&&<p>默认在周一到周五运行。选好后可以添加读取来源。</p>}
  <div className="assistant-daily-choice-list">{dailyPresetIds.map(id=>{
   const option=dailyPresets[id],selected=data.draft?.preset===id;
   return <button type="button" key={id} disabled={Boolean(choosing)} aria-pressed={selected} onClick={()=>void choose(id)}>
    <span><strong>{option.label}</strong><small>{option.detail}</small></span>
    {selected?<Check size={17} aria-hidden="true"/>:<ChevronRight size={17} aria-hidden="true"/>}
   </button>;
  })}</div>
  {choiceError&&<p className="settings-error" role="alert">{choiceError}</p>}
  <div className="assistant-daily-actions">
   {data.draft&&<button type="button" className="secondary" onClick={()=>setShowChoices(false)}>返回待确认方案</button>}
   {data.config&&!data.draft&&<button type="button" className="secondary" onClick={()=>setShowChoices(false)}>取消</button>}
   <button type="button" className="secondary" onClick={()=>{setShowChoices(false);onPlan();}}>在对话中自定义</button>
  </div>
 </section></>;
 if(data.draft)return <>{guide}<DraftCard key={data.draft.id} draft={data.draft} previous={data.config} onChoose={()=>setShowChoices(true)} onSaved={()=>{void load();onApplied?.();}}/></>;
 if(!data.config||!showConfirmed)return guide;
 return <>{guide}<div className="assistant-daily-plan-receipt">
  <strong>{describePlan(data.config)}</strong>
  <button type="button" className="secondary" disabled={Boolean(choosing)} onClick={()=>void choose('sources')}>{data.config.sources.length?'调整读取来源':'选择读取来源'}</button>
  {!data.config.sources.length&&<span>当前未设置读取来源。</span>}
  {choiceError&&<p role="alert">{choiceError}</p>}
  {data.next&&<span>下次{slotLabel[data.next.slot]} {format(data.next.next,data.config.timeZone)}</span>}
  {data.config.schedule.evening&&<button type="button" className="secondary" disabled={Boolean(choosing)} onClick={()=>void choose(data.config?.earlyMeetingBefore?'stop-early-meetings':'early-meetings')}>{data.config.earlyMeetingBefore?'关闭次日早会提醒':'开启次日 10:00 前会议提醒'}</button>}
  <button className="secondary" onClick={()=>setShowChoices(true)}>更换简报安排</button>
  <button className="secondary" onClick={onPlan}>在对话中调整</button>
 </div></>;
}

function DraftCard({draft,previous,onSaved,onChoose}:{draft:Draft;previous:DailyConfiguration|null;onSaved:()=>void;onChoose:()=>void}){
 const [selected,setSelected]=useState<DailySource[]>(draft.config.sources);
 const [available,setAvailable]=useState<DailySource[]>([]);
 const [topic,setTopic]=useState('');
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [enterpriseLoaded,setEnterpriseLoaded]=useState(false);
 const [enterpriseAvailable,setEnterpriseAvailable]=useState(false);
 const visible=[...new Map([...selected,...available].map(source=>[key(source),source])).values()];
 const act=async(action:()=>Promise<void>)=>{setError('');setBusy(true);try{await action();}catch(e){setError(explain(e));}finally{setBusy(false);}};
 function toggle(source:DailySource){
  setSelected(items=>items.some(item=>key(item)===key(source))?items.filter(item=>key(item)!==key(source)):[...items,source]);
 }
 return <section className="proposal-card assistant-daily-card" aria-label="每日工作方案">
  <h3>{draft.preset?dailyPresets[draft.preset].label:"每日工作方案"}</h3>
  {previous&&<p>当前 · {describePlan(previous)}</p>}
  <p>确认后 · {describePlan(draft.config)}</p>
  <p>{draft.config.timeZone} · 周{draft.config.weekdays.join('、')}</p>
  {draft.config.earlyMeetingBefore&&draft.config.schedule.evening&&<p>每天 {draft.config.schedule.evening} 检查次日 {draft.config.earlyMeetingBefore} 前的会议。</p>}
  {!draft.config.earlyMeetingBefore&&previous?.earlyMeetingBefore&&<p>关闭次日早会提醒。</p>}
  {draft.config.middayUrgentOnly&&<p>午报只显示紧急事项</p>}
  {draft.change.skipToday&&<p>今日跳过{slotLabel[draft.change.skipToday]}</p>}
  {draft.change.sourceKinds?.length!==undefined&&draft.change.sourceKinds.length>0&&<p>待选择来源 · {draft.change.sourceKinds.map(kind=>kindLabel[kind]).join('、')}</p>}
  {!!draft.change.removeSourceKinds?.length&&<p>停用后台读取 · {draft.change.removeSourceKinds.map(kind=>kindLabel[kind]).join('、')}</p>}
  <details open={!draft.preset||undefined}>
   <summary>读取来源{selected.length?' · 已选 '+selected.length+' 项':' · 尚未选择'}</summary>
  <fieldset disabled={busy}>
   <legend>允许后台读取的来源</legend>
   {visible.map(source=><label key={key(source)}><input type="checkbox" checked={selected.some(value=>key(value)===key(source))} onChange={()=>toggle(source)}/><SourceLogo source={source}/>{kindLabel[source.kind]} · {source.label}</label>)}
  </fieldset>
  <div className="assistant-daily-actions">
   <button className="secondary" disabled={busy} onClick={()=>void act(async()=>{const data=await api.dailyWorkSources(false);setAvailable(items=>[...items.filter(source=>source.kind!=='mail'),...data.sources]);if(!data.sources.length)setError('还没有连接邮箱。');})}>选择邮箱</button>
   <button className="secondary" disabled={busy} onClick={()=>void act(async()=>{const data=await api.dailyWorkSources(true);setAvailable(items=>[...items.filter(source=>source.kind==='news'),...data.sources]);setEnterpriseAvailable(data.sources.some((source:DailySource)=>source.provider||source.kind.startsWith('yzj-')));setEnterpriseLoaded(true);})}>选择企业应用来源</button>
  </div>
  {enterpriseLoaded&&!enterpriseAvailable&&<p role="status">暂时无法读取企业应用来源。可先确认其他来源。</p>}
  <form className="assistant-daily-actions" onSubmit={event=>{event.preventDefault();if(topic.trim())void act(async()=>{const result=await api.dailyWorkNews({topic:topic.trim()});setSelected(items=>[...items.filter(item=>key(item)!==key(result.source)),result.source]);setTopic('');});}}>
    <input aria-label="可用于公开搜索的关键词" placeholder="可公开搜索的资讯关键词" maxLength={160} value={topic} onChange={event=>setTopic(event.target.value)}/>
    <button className="secondary" disabled={busy||!topic.trim()} type="submit">添加订阅</button>
  </form>
  </details>
  {error&&<p className="settings-error" role="alert">{error}</p>}
  <div className="assistant-daily-actions">
   <button type="button" className="secondary" disabled={busy} onClick={onChoose}>换个方案</button>
   <button type="button" className="primary" disabled={busy} onClick={()=>void act(async()=>{await api.confirmDailyWork({id:draft.id,expectedRevision:draft.previousRevision,sources:selected});onSaved();})}>确认并应用</button>
  </div>
 </section>;
}

function AssistantDailyToday({destinations,onTask,onPlan,onOpen,workspace}:{
 workspace?:AgendaWorkspace;onOpen:PluginNavigation['onOpen'];destinations:{roomId:string;title:string}[];onTask:(roomId:string,text:string)=>void;onPlan:()=>void}){
 const [active,select]=useState(0);
 const [watchReference,setWatchReference]=useState<string>();
 const watch=(id:string)=>{
  setWatchReference(id);
  if(workspace)select(workspace.tabs.findIndex(tab=>tab.blocks.some(block=>block.kind==='watches')));
 };
 const [task,setTask]=useState<DailyItem>();
 const [reply,setReply]=useState<{item:DailyItem;text:string|null;localFallback?:boolean}>();
 const [destination,setDestination]=useState('');
 const [view,setView]=useState<Today>();
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [original,setOriginal]=useState<{subject:string;body:string}>();
 const act=useCallback(async(action:()=>Promise<void>)=>{setBusy(true);setError('');try{await action();}catch(e){setError(explain(e));}finally{setBusy(false);}},[]);
 const reload=useCallback(()=>void act(async()=>setView(await api.dailyWorkToday())),[act]);
 useEffect(reload,[reload]);
 const prepareTask=(item:DailyItem)=>{
  setTask(item);
  setDestination('');
 };
 const loadOriginal=(id:string)=>void act(async()=>{const result=await api.dailyWorkOriginal({id});if(result.mail)setOriginal(result.mail);else if(result.url)await api.openWebLink({url:result.url});else setError('这个来源没有提供可打开的原文链接。');});
 const timeZone=view?.config?.timeZone;
 const unseen=view?.coverage.filter(row=>row.state!=='ok')??[];
 function list(items:DailyItem[]){
  return <ul className="assistant-daily-items">{items.map(item=><li key={item.id}>
   <div><strong>{item.title}</strong><small><SourceLogo source={item.source}/>{item.source.label}{(!workspace||workspace.fields.includes('deadline'))&&item.deadline?' · '+format(item.deadline,timeZone):''}</small>
    {(!workspace||workspace.fields.includes('reason'))&&item.messageReview&&<small>{messagePriorities[item.messageReview.priority]} · {item.messageReview.reason}</small>}
    {(!workspace||workspace.fields.includes('detail'))&&<p>{item.detail}</p>}</div>
   <div className="assistant-daily-actions">
    {(item.url||item.source.kind==='mail')&&<button className="secondary" disabled={busy} onClick={()=>loadOriginal(item.id)}>看原文</button>}
    {(item.source.kind==='mail'||item.source.kind==='yzj-message'&&item.originalId)&&<button className="secondary daily-reply-action" disabled={busy} onClick={()=>setReply({item,text:item.source.kind==='yzj-message'&&!item.suggestedReplies?.length?'':null})}><Reply size={14} aria-hidden="true"/>准备回复</button>}
    {item.source.kind==='yzj-message'&&item.originalId&&<button className="secondary" disabled={busy} onClick={()=>watch(item.id)}>请小 K 盯这件事</button>}
    {destinations.length>0&&<button className="secondary" disabled={busy} onClick={()=>prepareTask(item)}>转任务</button>}
    {view?.items.some(row=>row.id===item.id)&&<button className="secondary" disabled={busy} onClick={()=>void act(async()=>setView(await api.snoozeDailyWork({id:item.id})))}>一小时后再看</button>}
   </div>
  </li>)}</ul>;
 }
 const settings=<>
  <AssistantDailyPlan showConfirmed onPlan={onPlan} onApplied={reload}/>
  {view?.config&&<div className="assistant-daily-actions">
   <button className="secondary" disabled={busy||view.config.paused} onClick={()=>void act(async()=>{setOriginal(undefined);setView(await api.refreshDailyWork());})}>运行一次</button>
  </div>}
 </>;
 const watches=<AssistantWatches reference={watchReference} onClearReference={()=>setWatchReference(undefined)}/>;
 const feedback=<>
  {error&&<p className="settings-error" role="alert">{error}</p>}
  {unseen.length>0&&<details><summary>有 {unseen.length} 个来源未查完</summary><ul>{unseen.map(row=><li key={key(row.source)}><SourceLogo source={row.source}/>{row.source.label} · {dailyCoverageDescription(row)}{row.checkedAt?' · '+format(row.checkedAt,timeZone):''}</li>)}</ul></details>}
  {reply&&<section className="proposal-card">
   <h3>回复草稿</h3><p>{reply.item.title} · <SourceLogo source={reply.item.source}/>{reply.item.source.label}</p>
   {reply.localFallback&&<p role="status">模型草稿有待核实的内容，已换成本机建议。</p>}
   {reply.text===null&&reply.item.suggestedReplies?.length?<div className="daily-local-replies">
    <strong>可选回复</strong>{reply.item.suggestedReplies.map(text=><button type="button" key={text} className="secondary" disabled={busy} onClick={()=>setReply({...reply,text})}>{text}</button>)}
   </div>:null}
   {reply.text===null?<p>{reply.item.source.kind==='mail'?'生成草稿时，小 K 会把裁剪后的邮件主题和正文交给绑定模型。':'可选择建议改写，也可以直接输入回复。'}</p>:<textarea aria-label="编辑回复草稿" value={reply.text} onChange={event=>setReply({...reply,text:event.target.value})}/>}
   <div className="assistant-daily-actions">
    <button className="secondary" disabled={busy} onClick={()=>setReply(undefined)}>关闭</button>
    {reply.text===null?reply.item.source.kind==='yzj-message'?<button className="secondary" onClick={()=>setReply({...reply,text:''})}>自己写</button>:<button className="primary" disabled={busy} onClick={()=>void act(async()=>setReply({...reply,...await api.dailyWorkReplyDraft({id:reply.item.id,allowModel:true})}))}>允许并生成草稿</button>:<button className="primary" disabled={!reply.text.trim()||busy} onClick={()=>void act(async()=>{await navigator.clipboard.writeText(reply.text!);})}>复制草稿</button>}
   </div>
  </section>}
  {task&&<section className="proposal-card">
   <h3>转任务</h3><p>{task.title}</p>
   <label>选择接手会话 <select value={destination} onChange={event=>setDestination(event.target.value)}>
    <option value="">请选择</option>{destinations.map(room=><option key={room.roomId} value={room.roomId}>{room.title}</option>)}
   </select></label>
   <div className="assistant-daily-actions">
    <button className="secondary" onClick={()=>setTask(undefined)}>取消</button>
    <button className="primary" disabled={!destination} onClick={()=>onTask(destination,[
     '请跟进事项「'+task.title+'」。',
     '来源：'+kindLabel[task.source.kind]+' · '+task.source.label,
     ...(task.url?[task.url]:[]),
     '完成时请回报已核实的结果及仍待确认的事项。',
    ].join('\n'))}>在会话中编辑</button>
   </div>
  </section>}
  {original&&<section className="proposal-card"><h3>{original.subject}</h3><pre>{original.body}</pre><button className="secondary" onClick={()=>setOriginal(undefined)}>关闭原文</button></section>}
 </>;
 const history=(slot?:keyof typeof slotLabel)=>{
  const records=view?.briefs.filter(brief=>!slot||brief.slot===slot);
  if(!records?.length)return view?<p className="muted">这一时段还没有简报。</p>:null;
  return records.map(brief=><details key={brief.id}><summary>{brief.day} {slotLabel[brief.slot]}{brief.missed?' · 已错过':brief.delivery?' · '+dailyBriefDeliveryLabels[brief.delivery]:''}</summary>{brief.items.length?list(brief.items):<p>{brief.missed?'本期没有补投。':brief.coverage.some(row=>row.state!=='unavailable')?'已核对的范围内没有新增事项。':'本期没有可确认的来源结果。'}</p>}{brief.coverage.length>0&&<ul>{brief.coverage.map(row=><li key={key(row.source)}><SourceLogo source={row.source}/>{row.source.label} · {dailyCoverageDescription(row)} · 起点 {format(row.from,timeZone)}</li>)}</ul>}</details>);
 };
 if(workspace)return <div className="assistant-daily-today">
  <Agenda {...{workspace,active,select,feedback,list,history,settings,watches}} hasPlan={!!view?.config}
   items={view?.items} team={<AttentionWorkbench onOpen={onOpen}/>}/>
 </div>;
 return <div className="assistant-daily-today">
  {settings}{watches}{feedback}
  {view?.items.some(item=>item.urgent)&&<section><h3>需要你处理</h3>{list(view.items.filter(item=>item.urgent).slice(0,3))}{view.items.filter(item=>item.urgent).length>3&&<details><summary>还有 {view.items.filter(item=>item.urgent).length-3} 项需要处理</summary>{list(view.items.filter(item=>item.urgent).slice(3))}</details>}</section>}
  {!!view?.items.some(item=>!item.urgent)&&<section><h3>接下来的安排和关注事项</h3>{list(view.items.filter(item=>!item.urgent))}</section>}
  {!!view?.briefs.length&&<section><h3>简报</h3>{history()}</section>}
 </div>;
}

export function BriefDialog({rooms,onClose,onPlan,onTask,onOpen,workspace}:{workspace?:AgendaWorkspace}&Pick<PluginNavigation,'rooms'|'onClose'|'onPlan'|'onTask'|'onOpen'>){
 return <Modal title="简报" onClose={onClose} className={workspace?'op-brief':undefined}>
  <AssistantDailyToday workspace={workspace} onOpen={onOpen} onPlan={onPlan} destinations={rooms.filter(item=>item.kind==='group'||item.kind==='direct')} onTask={onTask}/>
  {!workspace&&<details className="assistant-team-attention"><summary>团队事项</summary><AttentionWorkbench onOpen={onOpen}/></details>}
 </Modal>;
}
