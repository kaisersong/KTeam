import React,{useId,useLayoutEffect,useRef,useState} from 'react';
import {ChevronDown,ChevronUp,MessageCircleQuestion,Send} from 'lucide-react';
import type {EvidenceTimeline} from '../../../src/ontology/types';
export {matchesTopic} from '../../../src/ontology/domain-tags';
import type {OntologyTopic} from '../../semantic-api';
import {api,explain} from './api';

type Reply=Awaited<ReturnType<typeof api.askOntology>>;
const beijing=new Intl.DateTimeFormat('zh-CN',{
 timeZone:'Asia/Shanghai',year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23',
});
export const lostSource=(e:unknown)=>['ontology_source_changed','ontology_topic_missing','ontology_group_unverified',
 'ontology_access_denied','ontology_account_changed','ontology_connector_required','ontology_revision_conflict',
 'yzj_login_required'].includes(e instanceof Error?e.message:String(e));

export function Timeline({timeline}:{timeline:EvidenceTimeline}){
 const notices=new Set(timeline.warnings);
 if(timeline.partial)notices.add('时间线仅覆盖部分来源。可在「查看全部关系」中浏览其余记录。');
 if(timeline.retrieval){
  const {linked,checked,supplemented}=timeline.retrieval;
  notices.add('已从 '+linked.toLocaleString('zh-CN')+' 条关联记录中核对 '+checked+' 条原文'+
   (supplemented?'，其中 '+supplemented+' 条用于补充子问题的证据。':'。'));
 }else if(timeline.omitted>0)notices.add('另有 '+timeline.omitted+' 条证据未列入本次时间线。');
 return <section className="ontology-timeline" aria-label={timeline.term+'的证据时间线'}>
  <header>证据时间线 · {timeline.entries.length} 条 <span>北京时间</span></header>
  {!!notices.size&&<div role="status" className="ontology-note">{[...notices].map(text=><p key={text}>{text}</p>)}</div>}
  {timeline.official?.map((item,i)=><blockquote key={item.id}>
   <strong>[K{i+1}] {item.term} · {item.status==='certified'?'已认证':'已发布'} · 版本 {item.version}</strong>
   <p>{item.definition}</p>
   <small>生效于 {beijing.format(item.validFrom)}{item.validUntil?' 至 '+beijing.format(item.validUntil):''} · {item.source.steward}</small>
  </blockquote>)}
  <ol>{timeline.entries.map(entry=><li key={entry.ref}>
   <div className="ontology-event">
    <strong>{entry.stage}</strong>
    <time dateTime={new Date(entry.occurredAt).toISOString()}>{beijing.format(entry.occurredAt)}</time>
    <span>{entry.source==='meeting'?'会议日程':'群消息'} [{entry.ref}]</span>
   </div>
   <p>{entry.excerpt}</p>
  </li>)}</ol>
 </section>;
}

export function TopicAnswer({answer,invalidRefs}:Pick<Reply,'answer'|'invalidRefs'>){
 return <div className="ontology-answer" role="status">
  <strong>小K的回答</strong>
  {invalidRefs.length>0&&<p className="ontology-note">以下引用未能核对，请勿据此下结论。{invalidRefs.map(ref=>'['+ref+']').join('、')}</p>}
  {!invalidRefs.length&&!/\[\s*[GHK]\d+/i.test(answer)&&<p className="ontology-note">回答没有指明可核对的来源编号，请查看时间线。</p>}
  <p>{answer}</p>
 </div>;
}

// One instance per preview and candidate. A late reply cannot migrate to a different topic.
export function TopicPanel({topic,expire,draft,children}:{
 topic:OntologyTopic;expire:(error:unknown)=>void;draft?:(()=>void)|undefined;children:React.ReactNode;
}){
 const [open,setOpen]=useState<'timeline'|'question'>();
 const [timeline,setTimeline]=useState<EvidenceTimeline>(),[reply,setReply]=useState<Reply>();
 const [question,setQuestion]=useState(''),[error,setError]=useState('');
 const [pending,setPending]=useState<'reading'|'asking'>();
 const active=useRef(false),locked=useRef(false),id=useId();
 useLayoutEffect(()=>{active.current=true;return()=>{active.current=false;};},[]);
 async function request(mode:'reading'|'asking'){
  if(locked.current||mode==='asking'&&(!timeline?.entries.length||!question.trim()))return;
  locked.current=true;setPending(mode);setError('');setReply(undefined);
  try{
   const result=mode==='asking'?await api.askOntology({...topic,question:question.trim()}):undefined;
   const next=result?result.timeline:await api.ontologyTimeline(topic);
   if(!active.current)return;
   if(next.term!==topic.term||!next.entries.length)throw Error('ontology_topic_missing');
   setTimeline(next);setReply(result);
  }catch(e){
   if(!active.current)return;
   if(lostSource(e))expire(e);
   else setError(explain(e));
  }finally{
   locked.current=false;
   if(active.current)setPending(undefined);
  }
 }
 function toggle(target:'timeline'|'question'){
  if(locked.current)return;
  if(open&&target==='timeline'){setOpen(undefined);return;}
  if(open==='question'){setOpen('timeline');return;}
  setOpen(target);
  if(!timeline)void request('reading');
 }
 return <>
  {!open&&children}
  <div className="ontology-tools ontology-topic-actions">
   <button type="button" className="secondary" aria-expanded={!!open} aria-controls={id}
    disabled={!!pending} onClick={()=>toggle('timeline')}>
    {open?<ChevronUp size={15}/>:<ChevronDown size={15}/>}{open?'收起时间线':'查看时间线'}
   </button>
   <button type="button" className="secondary" aria-expanded={open==='question'} aria-controls={id+'-composer'}
    disabled={!!pending} onClick={()=>toggle('question')}>
    <MessageCircleQuestion size={15}/>{open==='question'?'收起提问':'问小K'}
   </button>
   {draft&&<button type="button" className="text-link" disabled={!!pending} onClick={draft}>据此起草</button>}
  </div>
  {open&&<div id={id} aria-busy={!!pending}>
   {pending==='reading'&&<p role="status">正在核对证据来源…</p>}
   {error&&<div role="alert" className="settings-error">{error}
    {!timeline&&<div><button className="secondary" disabled={!!pending} onClick={()=>void request('reading')}>重新读取时间线</button></div>}
   </div>}
   {timeline&&<Timeline timeline={timeline}/>}
   {timeline&&open==='question'&&<div className="ontology-question" id={id+'-composer'}>
    <label htmlFor={id+'-question'}>针对“{topic.term}”提问</label>
    <textarea id={id+'-question'} value={question} maxLength={1000} rows={3} disabled={!!pending}
     placeholder="这个主题有哪些进展？哪些事项仍待确认？" aria-describedby={id+'-privacy'}
     onChange={e=>{setQuestion(e.target.value);setReply(undefined);setError('');}}/>
    <div className="ontology-send">
     <p className="form-note" id={id+'-privacy'}>点击发送会将本主题的证据摘录、相关正式口径和问题交给小K绑定的模型，可能使用云端服务。问答不写入会话。</p>
     <button type="button" className="primary" disabled={!!pending||!question.trim()||!!reply}
      onClick={()=>void request('asking')}><Send size={14}/>{pending==='asking'?'小K正在回答…':'发送给小K'}</button>
    </div>
    {reply&&<TopicAnswer {...reply}/>}
   </div>}
  </div>}
 </>;
}
