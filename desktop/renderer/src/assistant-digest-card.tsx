import {useEffect,useId,useRef,useState,type ReactNode} from 'react';
import {ArrowRight,CalendarClock,CalendarSearch,CalendarDays,Check,ChevronDown,CornerDownRight,MessageCircle,RotateCcw} from 'lucide-react';
import type {AssistantDailyCard,DailyReplyReceipt,DailyCardUpdates,DailyCardAttentionItem,DailyQuickReply} from '../../../src/protocol/assistant-daily-card';
import {completedAttentionLabel,completedReminderPreview,dailyMessageHeader,isDailyReplyHint,needsDailyReplyTarget} from '../../../src/protocol/assistant-daily-card';
import {A2uiArtifactRenderer} from '../../core-ui/renderer/src/components/a2ui/A2uiArtifactRenderer';
import {api} from './api';
import {AssistantQuickReply} from './assistant-quick-reply';
import {Markdown} from './Markdown';

type Props={onUpdate:(update:DailyCardUpdates)=>void;messageId:string;card:AssistantDailyCard;text:string;onOpen:()=>void;onDraft:()=>void};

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
 const prefix=dailyMessageHeader(row.detail);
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

function CompletedReminder({status,subject,rows,undo,error,children}:{status:string;subject:string;rows:DailyCardAttentionItem[];undo?:ReactNode;error:string;children:ReactNode}){
 const [open,setOpen]=useState(false);
 const preview=completedReminderPreview(rows);
 const id=useId();
 return <section className="assistant-digest-card completed-reminder" aria-label="已完成的消息提醒">
  <div className="completed-reminder-heading">
   <button type="button" className="completed-reminder-toggle" aria-expanded={open} aria-controls={id} onClick={()=>setOpen(!open)}>
    <MessageCircle size={16} strokeWidth={1.7} aria-hidden="true"/>
    <strong>{subject}</strong><span className="completed-reminder-status"><Check size={11} aria-hidden="true"/>{status}</span>
    <ChevronDown className="completed-reminder-chevron" size={14} aria-hidden="true"/>
   </button>
   {undo}
  </div>
  {!open&&preview&&(preview.message||preview.reply)&&<dl className="completed-reminder-preview">
   {preview.message&&<><dt>原消息</dt><dd><span>{rows.length>1&&preview.contact+'：'}{preview.message}</span></dd></>}
   {preview.reply&&<><dt>我回复</dt><dd className="completed-reminder-reply">
    <CornerDownRight size={13} strokeWidth={1.6} aria-hidden="true"/><span>{preview.reply}</span>
   </dd></>}
  </dl>}
  {error&&<p role="alert" className="flow-error">{error}</p>}
  <div id={id} hidden={!open}>{open&&children}</div>
 </section>;
}

export function AssistantDigestCard({messageId,card,text,onOpen,onDraft,onUpdate}:Props){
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
 const attention=(brief?.attention??[]).map(row=>{
  const reply=row.reply??(!row.continued?restored?.[row.id]:undefined);
  if(reply?.prepared?.state==='continued')return {...row,reply,label:row.label.replace(/待回复$/u,'已接话')};
  return reply===row.reply?row:{...row,reply};
 });
 const remaining=attention.filter(row=>!completedAttentionLabel(row)).length;
 const complete=!!brief&&attention.length>0&&remaining===0&&!brief.agenda.length&&!brief.notes.length;
 const onReceipt=(key:string,receipt:DailyReplyReceipt)=>{
  // A restored legacy reply can still be absent from the original conversation window.
  if(restored)setRecovery({messageId,replies:Object.fromEntries(Object.entries(restored).map(([id,reply])=>[id,reply.key===key?{...reply,receipt}:reply]))});
  onUpdate({replyReceipts:{[key]:receipt}});
 };
 const act=async(row:DailyCardAttentionItem)=>{
  if(pendingRef.current)return;
  pendingRef.current=true;
  setPending(row.id);
  setError('');
  const state=row.state;
  try{
   const receipt=await api.setDailyAttention({messageId,itemId:row.id,handled:!state.handled,expectedRevision:state.revision});
   onUpdate({attentionStates:{[row.id]:receipt.state}});
   if(receipt.conflict)setError('这项状态已更新，请核对后再操作。');
  }catch{
   setError('处理状态暂未确认。可以重试或重新打开会话核对。');
  }finally{
   pendingRef.current=false;
   setPending(undefined);
  }
 };
 const reviewButton=(row:DailyCardAttentionItem)=>{
  const {handled}=row.state;
  if(!handled&&row.reply?.receipt?.status==='sent')return null;
  return <button type="button" className={'brief-review'+(handled?' brief-review--done':'')}
   disabled={pending!==undefined} onClick={()=>void act(row)}
   aria-label={(handled?'撤销处理 ':'标为已处理 ')+row.title+' '+row.label}>
   {handled?<RotateCcw size={14} aria-hidden="true"/>:<Check size={14} aria-hidden="true"/>}
   {pending===row.id?'保存中…':handled?'撤销':'标为已处理'}
  </button>;
 };
 const rich=brief&&!label;
 const detail=<section className={'assistant-digest-card'+(label?' assistant-digest-card--schedule':'')+(invitation?' assistant-digest-card--invitation':'')+(rich?' assistant-digest-card--brief':'')} aria-label={label??'小 K 简报'}>
  {label&&<header><Icon size={16} aria-hidden="true"/>{label}{invitation&&!attention.some(row=>row.reply)&&<span className="assistant-invitation-status">参会待确认</span>}</header>}
  {rich?<div className="brief-body">
   {!complete&&<h3>{brief.title}</h3>}
   {(brief.agenda.length>0||remaining>0)&&<div className="brief-counts">
    {brief.agenda.length>0&&<div><span><CalendarDays size={14} aria-hidden="true"/>日程</span><strong>{brief.agenda.length}</strong></div>}
    {remaining>0&&<div className="brief-counts-attention">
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
    {!complete&&<h4>{remaining?'需要关注':'已处理事项'}</h4>}
    <ul className="brief-attention">
     {attention.map(row=>{
      const status=completedAttentionLabel(row);
      const needsTarget=needsDailyReplyTarget(row);
      const notes=row.reply||needsTarget?row.next.filter(value=>!isDailyReplyHint(value)):row.next;
      const body=<>
       <div className="brief-item-detail"><CardMessageText key={row.id} messageId={messageId} row={row}/>{notes.map((value,index)=><p key={index}>{value}</p>)}
        {!status&&needsTarget&&<p>{card.restoreReplies&&!restored?'正在核对原消息…':'暂时无法核对这条消息的发送目标，请到云之家原会话回复。'}</p>}</div>
       {status&&row.reply?.receipt&&<AssistantQuickReply onReceipt={onReceipt} messageId={messageId} reply={row.reply}/>}
      </>;
      return <li key={row.id} className={status?'brief-attention--done':''}>
       {complete&&attention.length===1?<div className="completed-reminder-detail">{body}</div>:<details open={row.reply&&!status?true:undefined}>
        <summary><span className={row.urgent&&!status?'brief-warning':'brief-status'}>{status??row.label}</span>
         <strong>{row.title}</strong><ChevronDown size={15} className="brief-chevron" aria-hidden="true"/>
        </summary>
        {body}
       </details>}
       {(!complete||attention.length>1)&&reviewButton(row)}
       {row.reply&&!status&&<AssistantQuickReply onReceipt={onReceipt} key={row.reply.version} messageId={messageId} reply={row.reply}/>}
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
  {!rich&&attention.map(row=>row.reply&&(!row.state.handled||row.reply.receipt)&&<AssistantQuickReply onReceipt={onReceipt} key={row.reply.version} messageId={messageId} reply={row.reply}/>)}
  <footer>
   {card.calendarCheckDraft
    ? <button type="button" className="secondary assistant-card-action" onClick={onDraft}><CalendarSearch size={15} aria-hidden="true"/>{card.confirmMeetingDate?'确认会议日期':invitation?'核对我的日程':'准备日历核对'}<ArrowRight size={14} aria-hidden="true"/></button>
    : <button type="button" className="secondary assistant-card-action" onClick={onOpen}>查看简报<ArrowRight size={14} aria-hidden="true"/></button>}
   {!rich&&(!complete||attention.length>1)&&attention.map(row=><span key={row.id} className="brief-review-inline">
    {row.state.handled&&<span role="status">已处理</span>}{reviewButton(row)}
   </span>)}  </footer>
  {!complete&&error&&<p className="flow-error" role="alert">{error}</p>}
  {(invitation||card.showOriginal||rich)&&<details className="assistant-invitation-original">
   <summary>{rich?'查看文字简报':'查看通知详情'}</summary><div><Markdown text={text}/></div>
  </details>}
 </section>;
 if(!complete)return detail;
 const single=attention.length===1?attention[0]:undefined;
 const status=single?completedAttentionLabel(single)!:attention.every(row=>row.reply?.receipt?.status==='sent')?'已回复':'已处理';
 return <CompletedReminder status={status} rows={attention} subject={single?.title??attention.length+' 项'} error={error}
  undo={single?.state.handled?reviewButton(single):undefined}>{detail}</CompletedReminder>;
}
