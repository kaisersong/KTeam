import {useCallback,useEffect,useRef,useState} from 'react';
import {Activity,ArrowDownRight,BarChart3,CalendarDays,CheckCheck,ChevronDown,Cpu,Database,LockKeyhole,Maximize2,Minimize2,Pause,Play,X,
 RefreshCw,Settings2,Sparkles,Trash2,UsersRound} from 'lucide-react';
import {closedCount,insightRanges,quality,type InsightControl,type InsightRange,type WorkOrigin} from '../../../../src/protocol/work-insights';
import {api} from '../api';
import {Collaboration,Participants,Purposes} from './usage';
import {UsageTrend,type Plot} from './trend';
import {ResultsTable,Overlay} from './results';
import {at,coverage,number,rangeNames,stamp,tokens,total,type View} from './format';
import './work-insights.css';

type Action=InsightControl['action'];
function notice(error:unknown,fallback:string){
 return String(error).includes('client_upgrade_required')
  ?'统计数据与当前版本不兼容，请更新 KTeam 后再打开工作回顾。':fallback;
}
const controls={
 enable:['开启统计','从现在起，只在本机累计分类数量和用量。不会记录消息、任务或请求明细，也不会补算过去的工作。删除会话后汇总仍会保留，可在此单独清空。'],
 resume:['从现在继续','此前的统计会保留，中断期间不补算。从现在开始统计新工作和请求，原先封存的结果不再更正。'],
 pause:['暂停统计','已累计的数据会保留。暂停期间和跨越暂停的工作不再计入，之后可以从新的起点继续。'],
 clear:['清空统计','这会删除这台电脑上的全部工作回顾统计并关闭统计。操作无法撤销。原工作、消息、文件、调用预算和未读状态均保留。'],
} as const;
function hidePeers(view:View):View{
 const {received,sent,accepted,rejected,uncertain}=view.activities;
 return {...view,peerNamesUntil:undefined,peers:[{kind:'unknown',name:'全部往来',received,sent,accepted,rejected,uncertain}]};
}
function flagText(v:View){
 const labels=[];
 if(v.state==='paused')labels.push('已暂停，显示暂停前的结果');
 else if(v.state==='frozen')labels.push('统计已中断，请先检查本机时间与存储');
 if(v.flags&quality.crash)labels.push('上次意外退出，部分数据可能缺失');
 if(v.flags&quality.clock)labels.push('检测到系统时间回退');
 if(v.flags&quality.storage)labels.push('有统计未能写入');
 if(v.flags&quality.gap)labels.push('部分记录可能缺失');
 if(v.state==='running'&&v.flags&quality.paused)labels.push('区间内含中断，已保留封存结果');
 if(v.flags&quality.corrected)labels.push('含后续更正');
 if(v.flags&quality.merged)labels.push('部分历史已合并到其他，名称和个数可能不全');
 if(v.flags&quality.identity)labels.push('已失效的授权归入未识别');
 return labels.join('。');
}
function Overview({view}:{view:View}){
 const [origin,choose]=useState<WorkOrigin>();
 const [plot,change]=useState<Plot>('tokens');
 const summary=total(view.work);
 const proactive=total(view.work.filter(r=>r.origin==='proactive'));
 const u=view.usage;
 const jump=(id:string)=>{
  const target=document.getElementById(id);
  target?.focus({preventScroll:true});target?.scrollIntoView({block:'start'});
 };
 const work=(source?:WorkOrigin)=>{choose(source);jump('wi-work');};
 const chart=(next:Plot)=>{change(next);jump('wi-trend');};
 const members=view.agents.filter(r=>r.kind==='named').length;
 const models=view.models.filter(r=>r.kind==='named').length;
 const note=flagText(view);
 return <>
  {note&&<p role="status" className="wi-alert">{note}。</p>}
  <div className="wi-totals">
   <button onClick={()=>work()}><span><CheckCheck/>已结事项</span>
    <strong>{number(closedCount(summary))}<em>件</em></strong>
    <small>成功 {number(summary.success)} · 部分 {number(summary.partial)} · 失败 {number(summary.failed)}</small>
   </button>
   <button onClick={()=>work('proactive')}><span><Sparkles/>小K主动交付</span>
    <strong>{number(proactive.success)}<em>件</em></strong>
    <small>已确认送达，计入已结事项</small>
   </button>
   <button onClick={()=>chart('requests')}><span><Activity/>AI 请求</span>
    <strong>{number(u.requests)}<em>次</em></strong><small>含重试 {number(u.retries)} 次</small>
   </button>
   <button onClick={()=>chart('tokens')}><span><Cpu/>已报告 Token</span>
    <strong>{number(tokens(u))}</strong>
    <small>用量回报 {coverage(u.reported,u.requests)}</small>
   </button>
  </div>
  <div className="wi-quick">
   <span>另有 {number(summary.unverified)} 件待核实 · {number(summary.cancelled)} 件取消</span>
   <button className="wi-link" onClick={()=>jump('wi-participants')}><UsersRound/>
    可识别 {number(members)} 个 Agent · {number(models)} 个模型 <ArrowDownRight/>
   </button>
  </div>
  <Collaboration view={view}/>
  <ResultsTable key={origin??'any'} view={view} origin={origin} choose={choose}/>
  <UsageTrend view={view} plot={plot} choose={change}/>
  <Purposes view={view}/>
  <Participants view={view}/>
  <details className="wi-panel wi-method">
   <summary>统计范围与数据说明<ChevronDown/></summary>
   <p>工作按结论日累计，覆盖本人提交且有交付凭据的工作、可核对的群讨论、已开始的计划任务，以及小K送达的主动提醒。子步骤、静默检查与通知副本不会增加已结数。审批等待、缺少唯一凭据的工作暂不统计。</p>
   <p>小K主动交付按已确认送达的团队提醒计数。历史版本已累计的简报和提醒仍保留。通知副本和未确认的尝试不计入。其他协作只计本人已验收的跨设备独立文件检查。AIMP 联合交付单列。</p>
   <p>一次工作可能涉及多轮执行和多次请求。请求按发起日累计。已报告 Token 是输入与输出之和，包括已命中的输入。输入 {number(u.reported?u.input:null)}，输出 {number(u.reported?u.output:null)}。有 {number(u.requests-u.reported)} 次缺少完整回报，含在途和异常请求。</p>
   <p>不计连接测试、预热、网页工具请求或独立音视频采样。外接 Agent 的内部调用、离线向量计算和其他设备直接发起的推理未覆盖。服务商内部重试可能不可见。AIMP 仅含本机可验证的实时来信、业务外发与联合交付。跨服务意外退出可能少计。</p>
   <p>统计从 {at(view.since,view.zone)} 开始，仅保留最近 366 天的日统计和启用以来的累计。删除会话不会改变历史汇总。统计不分享、不同步，也不会发给模型。</p>
  </details>
 </>;
}

export function WorkInsightsPage({onClose}:{onClose:()=>void}){
 const [expanded,expand]=useState(false);
 const page=useRef<HTMLElement>(null);
 useEffect(()=>{page.current?.focus({preventScroll:true});},[]);
 const label=expanded?'还原工作回顾':'展开工作回顾';
 return <section ref={page} tabIndex={-1} className="wi-page" data-expanded={expanded} aria-label="工作回顾"
  onKeyDown={event=>{
   if(event.key!=='Escape'||event.defaultPrevented||event.nativeEvent.isComposing)return;
   event.preventDefault();event.stopPropagation();
   if(expanded)expand(false);else onClose();
  }}>
  <header className="wi-top drag">
   <h1><BarChart3 size={20}/>工作回顾</h1>
   <button className="icon-button" aria-label={label} title={label} aria-pressed={expanded}
    onClick={()=>expand(!expanded)}>{expanded?<Minimize2 size={16}/>:<Maximize2 size={16}/>}</button>
   <button className="icon-button" aria-label="关闭工作回顾" title="关闭工作回顾" onClick={onClose}><X size={18}/></button>
  </header>
  <WorkInsights/>
 </section>;
}

function WorkInsights(){
 const [range,setRange]=useState<InsightRange>('week');
 const [view,setView]=useState<View>();
 const [error,fail]=useState(''),[busy,working]=useState(false);
 const [menu,manage]=useState(false),[action,ask]=useState<Action>();
 const seq=useRef(0);
 const load=useCallback(async()=>{
  const ticket=++seq.current;
  working(true);fail('');manage(false);ask(undefined);
  try{
   const result=await api.workInsights(range);
   if(ticket===seq.current){
    const expired=result.peers.some(row=>row.kind==='named')&&!(Number(result.peerNamesUntil)>Date.now());
    setView(expired?hidePeers(result):result);
   }
  }catch(error){
   if(ticket===seq.current){
    setView(undefined);fail(notice(error,'暂时无法读取工作回顾，请检查本机服务后重试。'));
   }
  }
  finally{if(ticket===seq.current)working(false);}
 },[range]);
 useEffect(()=>{
  const hide=()=>{seq.current++;setView(undefined);manage(false);ask(undefined);working(false);};
  const visible=()=>{if(document.hidden)hide();else void load();};
  const focus=()=>{if(!document.hidden)void load();};
  visible();
  window.addEventListener('blur',hide);window.addEventListener('focus',focus);
  document.addEventListener('visibilitychange',visible);
  return ()=>{seq.current++;window.removeEventListener('blur',hide);window.removeEventListener('focus',focus);
   document.removeEventListener('visibilitychange',visible);};
 },[load]);
 useEffect(()=>{
  if(!view?.peerNamesUntil)return;
  const hide=()=>setView(current=>current===view?hidePeers(view):current);
  const timer=window.setTimeout(hide,Math.max(0,Math.min(view.peerNamesUntil-Date.now(),60_000)));
  const off=api.onAimpChanged?.(hide);
  return ()=>{window.clearTimeout(timer);off?.();};
 },[view]);
 const update=async()=>{
  if(!action||!view||busy)return;
  const ticket=++seq.current;
  working(true);fail('');
  try{
   await api.changeWorkInsights({...stamp(view),action,confirmed:true});
   if(ticket===seq.current){setView(undefined);await load();}
  }catch(error){
   if(ticket===seq.current){
    ask(undefined);setView(undefined);working(false);
    fail(notice(error,'操作结果尚未确认，请重新读取统计状态。'));
   }
  }
 };
 const data=view?.range===range?view:undefined;
 return <div className="wi" aria-busy={busy}>
  {error?<p className="wi-alert" role="alert">{error} <button className="wi-link" onClick={()=>void load()}>重新读取</button></p>:
   !data?<div className="wi-empty" role="status">{busy?'读取工作回顾…':'返回窗口以查看个人统计'}</div>:
   data.state==='off'?<div className="wi-panel wi-welcome">
    <BarChart3 size={36}/>
    <h2>开启本机统计</h2>
    <p>查看做完了哪些事、小K主动交付了多少，以及用过的 Agent、模型和 Token。</p>
    <p><LockKeyhole/>只在本机保留汇总。开启后开始统计，不读取历史会话补算。</p>
    <button className="wi-action" onClick={()=>ask('enable')}>开启工作回顾</button>
   </div>:<>
    <div className="wi-toolbar">
     <div className="wi-options" role="group" aria-label="统计时间">
      {insightRanges.map(key=><button key={key} aria-pressed={range===key} onClick={()=>{if(range!==key){setView(undefined);setRange(key);}}}>{rangeNames[key]}</button>)}
     </div>
     <div className="wi-actions">
      <button disabled={busy} onClick={()=>void load()}><RefreshCw className={busy?'spinner':''}/>刷新</button>
      <button aria-expanded={menu} onClick={()=>manage(!menu)}><Settings2/>管理统计</button>
     </div>
    </div>
    <div className="wi-period"><span><CalendarDays/>{data.first}{data.first===data.last?'':' 至 '+data.last}</span>
     <span>{data.zone} · 截至 {at(data.asOf,data.zone)}</span></div>
    {menu&&<div className="wi-controls">
     <span><Database/>本机汇总 · {data.state==='running'?'统计中':data.state==='paused'?'已暂停':'已中断'}</span>
     {data.state==='running'?<button onClick={()=>ask('pause')}><Pause/>暂停统计</button>:
      <button onClick={()=>ask('resume')}><Play/>从现在继续</button>}
     <button className="wi-danger" onClick={()=>ask('clear')}><Trash2/>清空统计</button>
    </div>}
    <Overview view={data} key={data.range+data.generation}/>
   </>}
  {action&&data&&<Overlay title={controls[action][0]} close={()=>{if(!busy)ask(undefined);}}>
   <p>{controls[action][1]}</p>
   <footer><button autoFocus onClick={()=>ask(undefined)} disabled={busy}>取消</button>
    <button className={'wi-action'+(action==='clear'?' wi-remove':'')} disabled={busy} onClick={()=>void update()}>{controls[action][0]}</button>
   </footer>
  </Overlay>}
 </div>;
}
