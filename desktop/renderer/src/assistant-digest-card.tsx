import {useEffect,useId,useRef,useState} from 'react';
import {ArrowRight,CalendarClock,CalendarSearch,CalendarDays,Check,ChevronDown,RotateCcw} from 'lucide-react';
import type {AssistantDailyCard,DailyReplyReceipt,DailyAttentionState,DailyCardAttentionItem,DailyQuickReply} from '../../../src/protocol/assistant-daily-card';
import {isDailyReplyHint,needsDailyReplyTarget} from '../../../src/protocol/assistant-daily-card';
import {A2uiArtifactRenderer} from '../../core-ui/renderer/src/components/a2ui/A2uiArtifactRenderer';
import {api} from './api';
import {AssistantQuickReply} from './assistant-quick-reply';
import {Markdown} from './Markdown';

type Props={onReceipt?:(key:string,receipt:DailyReplyReceipt)=>void;messageId:string;card:AssistantDailyCard;text:string;onOpen:()=>void;onDraft:()=>void};

function CardMessageText({messageId,row,preview=true}:{messageId:string;row:DailyCardAttentionItem;preview?:boolean}){
 const id=useId();
 const [expanded,setExpanded]=useState(false);
 const [attempt,setAttempt]=useState(0);
 const [original,setOriginal]=useState<{text:string;redacted:boolean}>();
 const [failed,setFailed]=useState(false);
 useEffect(()=>{
  if(!expanded)return;
  let current=true;
  void api.dailyWorkOriginal({messageId,itemId:row.id}).then(result=>{
   if(current)setOriginal(result);
  }).catch(()=>{if(current)setFailed(true);});
  return ()=>{current=false;};
 },[expanded,attempt,messageId,row.id]);
 const reset=()=>{setOriginal(undefined);setFailed(false);};
 const prefix=row.detail.match(/^.*? · .*? · /u)?.[0]??'';
 return <div className="brief-message">
  {preview&&!(expanded&&original)&&<p>{row.detail}{row.expandable?'…':''}</p>}
  {row.expandable&&<>
   <div id={id} hidden={!expanded} aria-busy={expanded&&!original&&!failed}>
    {expanded&&(original?<><p className="brief-message-full">{preview&&prefix}{original.text}</p>
     {original.redacted&&<small>敏感凭据已隐藏</small>}</>:failed?<p role="status">暂时无法读取这条原消息。<button className="text-button" onClick={()=>{reset();setAttempt(n=>n+1);}}>重试</button></p>:<p role="status">正在读取原消息…</p>)}
   </div>
   <button type="button" className="brief-message-toggle" aria-controls={id} aria-expanded={expanded} onClick={()=>{reset();setExpanded(!expanded);}}>
    {expanded?'收起全文':'展开完整消息'}<ChevronDown size={13} aria-hidden="true"/>
   </button>
  </>}
 </div>;
}

export function AssistantDigestCard({messageId,card,text,onOpen,onDraft,onReceipt}:Props){
 const [states,setStates]=useState<Record<string,DailyAttentionState>>({});
 const [pending,setPending]=useState<string>();
 const pendingRef=useRef(false);
 const [error,setError]=useState('');
 const invitation=card.kind==='meeting-invitation';
 const label=invitation?'会议邀请':card.kind==='schedule-change'?'日程变更':undefined;
 const Icon=invitation?CalendarDays:CalendarClock;
 const brief=card.brief;
 const [recovery,setRecovery]=useState<{messageId:string;replies:Record<string,DailyQuickReply>}>();
 useEffect(()=>{
  if(!card.restoreReplies)return;
  let active=true;
  void api.restoreDailyReplies({messageId}).then(({replies})=>{
   if(active)setRecovery({messageId,replies});
  }).catch(()=>{if(active)setRecovery({messageId,replies:{}});});
  return ()=>{active=false;};
 },[messageId,card.restoreReplies]);
 const restored=recovery?.messageId===messageId?recovery.replies:undefined;
 const attention=(brief?.attention??[]).map(row=>!row.reply&&restored?.[row.id]?{...row,reply:restored[row.id]}:row);
 const stateFor=(row:DailyCardAttentionItem)=>(states[row.id]?.revision??-1)>row.state.revision?states[row.id]!:row.state;
 const remaining=attention.filter(row=>!stateFor(row).handled).length;
 const act=async(row:DailyCardAttentionItem)=>{
  if(pendingRef.current)return;
  pendingRef.current=true;
  setPending(row.id);
  setError('');
  const state=stateFor(row);
  try{
   const receipt=await api.setDailyAttention({messageId,itemId:row.id,handled:!state.handled,expectedRevision:state.revision});
   setStates(current=>({...current,[row.id]:receipt.state}));
   if(receipt.conflict)setError('这项状态已更新，请核对后再操作。');
  }catch{
   setError('处理状态暂未确认。可以重试或重新打开会话核对。');
  }finally{
   pendingRef.current=false;
   setPending(undefined);
  }
 };
 const reviewButton=(row:DailyCardAttentionItem)=>{
  const {handled}=stateFor(row);
  return <button type="button" className={'brief-review'+(handled?' brief-review--done':'')}
   disabled={pending!==undefined} onClick={()=>void act(row)}
   aria-label={(handled?'撤销处理 ':'标为已处理 ')+row.title+' '+row.label}>
   {handled?<RotateCcw size={14} aria-hidden="true"/>:<Check size={14} aria-hidden="true"/>}
   {pending===row.id?'保存中…':handled?'撤销':'标为已处理'}
  </button>;
 };
 const rich=brief&&!label;
 return <section className={'assistant-digest-card'+(label?' assistant-digest-card--schedule':'')+(invitation?' assistant-digest-card--invitation':'')+(rich?' assistant-digest-card--brief':'')} aria-label={label??'小 K 简报'}>
  {label&&<header><Icon size={16} aria-hidden="true"/>{label}{invitation&&!attention.some(row=>row.reply)&&<span className="assistant-invitation-status">参会待确认</span>}</header>}
  {rich?<div className="brief-body">
   <h3>{brief.title}</h3>
   {(brief.agenda.length>0||attention.length>0)&&<div className="brief-counts">
    {brief.agenda.length>0&&<div><span><CalendarDays size={14} aria-hidden="true"/>日程</span><strong>{brief.agenda.length}</strong></div>}
    {attention.length>0&&<div className={remaining?'brief-counts-attention':''}>
     <span><CalendarClock size={14} aria-hidden="true"/>待处理</span><strong aria-live="polite">{remaining}</strong>
    </div>}
   </div>}
   {brief.agenda.length>0&&<section className="brief-section">
    <h4>日程安排</h4>
    <ol className="brief-agenda">
     {brief.agenda.map(row=><li key={row.id}><details open={row.reply?true:undefined}>
      <summary><span className="brief-time">{row.start}</span><strong>{row.title}</strong>
       {row.conflict&&<span className="brief-warning">有冲突</span>}<ChevronDown size={15} className="brief-chevron" aria-hidden="true"/>
      </summary>
      <div className="brief-agenda-detail">{row.end&&<p>{row.start} 至 {row.end}</p>}{row.detail&&<p>{row.detail}</p>}
       {!row.end&&!row.detail&&<p>开始时间 {row.start}</p>}
      </div>
     </details>{row.reply&&<AssistantQuickReply onReceipt={onReceipt} key={row.reply.version} messageId={messageId} reply={row.reply}/>}</li>)}
    </ol>
   </section>}
   {attention.length>0&&<section className="brief-section">
    <h4>需要关注</h4>
    <ul className="brief-attention">
     {attention.map(row=>{
      const handled=stateFor(row).handled;
      const sent=row.reply?.receipt?.status==='sent';
      const needsTarget=needsDailyReplyTarget(row);
      const notes=row.reply||needsTarget?row.next.filter(value=>!isDailyReplyHint(value)):row.next;
      return <li key={row.id} className={handled?'brief-attention--done':''}>
       <details open={row.reply&&!handled?true:undefined}>
        <summary><span className={row.urgent&&!handled&&!sent?'brief-warning':'brief-status'}>{handled?'已处理':sent?'已回复':row.label}</span>
         <strong>{row.title}</strong><ChevronDown size={15} className="brief-chevron" aria-hidden="true"/>
        </summary>
        <div className="brief-item-detail"><CardMessageText key={row.id} messageId={messageId} row={row}/>{notes.map((value,index)=><p key={index}>{value}</p>)}
         {!handled&&needsTarget&&<p>{card.restoreReplies&&!restored?'正在核对原消息…':'暂时无法核对这条消息的发送目标，请到云之家原会话回复。'}</p>}</div>
       </details>
       {reviewButton(row)}
       {row.reply&&(!handled||row.reply.receipt)&&<AssistantQuickReply onReceipt={onReceipt} key={row.reply.version} messageId={messageId} reply={row.reply}/>}
      </li>;
     })}
    </ul>
   </section>}
   {brief.notes.length>0&&<section className="brief-section">
    <h4>其他更新</h4>
    <ul className="brief-notes">{brief.notes.map(({label:titleLabel,title},index)=><li key={index}><span>{titleLabel}</span>{title}</li>)}</ul>
   </section>}
   {brief.coverage.length>0&&<p className="brief-coverage">{brief.coverage.join(' · ')}</p>}
  </div>:<A2uiArtifactRenderer artifactContent={card.content} artifactRef={{key:card.artifactId,artifactId:card.artifactId}}
   fallback={<Markdown text={text}/>}/>}
  {!rich&&attention.filter(row=>row.expandable).map(row=><CardMessageText key={row.id} messageId={messageId} row={row} preview={false}/>)}
  {!rich&&attention.map(row=>row.reply&&(!stateFor(row).handled||row.reply.receipt)&&<AssistantQuickReply onReceipt={onReceipt} key={row.reply.version} messageId={messageId} reply={row.reply}/>)}
  <footer>
   {card.calendarCheckDraft
    ? <button type="button" className="secondary assistant-card-action" onClick={onDraft}><CalendarSearch size={15} aria-hidden="true"/>{card.confirmMeetingDate?'确认会议日期':invitation?'核对我的日程':'准备日历核对'}<ArrowRight size={14} aria-hidden="true"/></button>
    : <button type="button" className="secondary assistant-card-action" onClick={onOpen}>查看简报<ArrowRight size={14} aria-hidden="true"/></button>}
   {!rich&&attention.map(row=><span key={row.id} className="brief-review-inline">
    {stateFor(row).handled&&<span role="status">已处理</span>}{reviewButton(row)}
   </span>)}  </footer>
  {error&&<p className="flow-error" role="alert">{error}</p>}
  {(invitation||card.showOriginal||rich)&&<details className="assistant-invitation-original">
   <summary>{rich?'查看文字简报':'查看通知详情'}</summary><div><Markdown text={text}/></div>
  </details>}
 </section>;
}
