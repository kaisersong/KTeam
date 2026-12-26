import {useEffect,useRef,useState} from 'react';
import {PenLine,RefreshCw,Reply} from 'lucide-react';
import type {AimpConversationView,AimpLetter} from '../../../src/protocol/aimp-network';
import {api} from './api';
import './aimp-network.css';

const labels={waiting:'等待投递',delivered:'已投递',held_for_review:'待审核',expired:'已过期',unknown:'结果未知，请核对后再操作',rejected:'发送被拒绝'};
type Draft={address:string;body:string;reply?:AimpLetter};

export function AimpConversation({initialId,inboxVersion}:{initialId?:string;inboxVersion:string}){
 const [view,setView]=useState<AimpConversationView>(),[focus,setFocus]=useState(initialId);
 const [draft,setDraft]=useState<Draft>(),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const generation=useRef(0),lock=useRef(false);
 const [receipts,setReceipts]=useState<Record<string,string>>({});
 async function refresh(){
  const ticket=++generation.current;
  try{
   const next=await api.aimpConversation();
   if(ticket===generation.current){
    setView(next);
    if(initialId&&!next.incoming.some(m=>m.id===initialId))setDraft(old=>old?.reply?.id===initialId?undefined:old);
   }
  }catch{
   if(ticket===generation.current)setError('暂时无法读取消息，请重试。');
  }
 }
 useEffect(()=>{void refresh();return ()=>{generation.current++;};},[inboxVersion]);
 async function check(letter:AimpLetter){
  if(!view||lock.current)return;
  lock.current=true;setBusy(true);setError('');
  try{
   const {last}=await api.aimpMessage({action:'read',revision:view.revision,to:letter.address});
   if(last&&last.at===letter.at)setReceipts(old=>({...old,[letter.id]:labels[last.status]}));
   else await refresh();
  }catch{setError('暂时无法核对投递状态，请刷新后再试。');}
  finally{lock.current=false;setBusy(false);}
 }
 async function send(){
  if(!draft||!view||lock.current||!draft.body.trim())return;
  if(draft.reply&&!view.incoming.some(m=>m.id===draft.reply?.id)){setError('原消息已不可用。');return;}
  const to=draft.address.trim();
  if(!to||!window.confirm('确认通过 AIMP 向 '+to+' 发送以下内容？\n\n'+draft.body))return;
  lock.current=true;setBusy(true);setError('');
  try{
   const result=await api.aimpMessage({action:'send',revision:view.revision,to,body:draft.body,thread:draft.reply?.thread});
   if(result.last?.status==='rejected')setError('发送被拒绝，请核对地址和共享权限。');
   else{
    setDraft(undefined);
    if(!draft.reply?.thread)setFocus(undefined);
    if(result.last?.status==='unknown')setError('投递结果未知，请先核对，勿重复发送。');
    else if(!result.canReply)setError('对方可能无法回信，请在设置中核对共享权限。');
   }
  }catch(reason){
   setError(/aimp_contact_changed|aimp_disconnected|invalid_address/.test(String(reason))?'未发送，请核对收件地址与共享权限。':'发送结果未确认，请先核对，勿重复发送。');
  }finally{await refresh();lock.current=false;setBusy(false);}
 }
 const anchor=view?.incoming.find(m=>m.id===focus);
 const messages=view?[...view.incoming,...view.outgoing].filter(m=>!focus||anchor&&m.address===anchor.address&&
   (anchor.thread?m.thread===anchor.thread:m.id===anchor.id)).sort((a,b)=>Date.parse(b.at)-Date.parse(a.at)):[];
 const latest=new Map(view?.outgoing.map(m=>[m.address,m.id]));
 return <section className="aimp-panel aimp-conversation">
  <div className="aimp-row">
   {focus?<button className="aimp-text" disabled={busy||!!draft} onClick={()=>setFocus(undefined)}>全部消息</button>:<strong>最近消息</strong>}
   <span className="aimp-grow"/>
   <button className="secondary" disabled={busy} onClick={()=>{setError('');void refresh();}}><RefreshCw size={14}/>刷新</button>
   {!draft&&<button className="primary" disabled={!view||busy} onClick={()=>{setFocus(undefined);setDraft({address:'',body:''});setError('');}}><PenLine size={14}/>新消息</button>}
  </div>
  {error&&<p role="alert" className="settings-error">{error}</p>}
  {draft&&<div className="aimp-messages">
   {draft.reply?<strong>回复 {draft.address}</strong>:<input aria-label="收件地址" placeholder="输入收件地址，例如 agent@name.aimp.space" disabled={busy} value={draft.address} onChange={e=>setDraft({...draft,address:e.target.value})}/>}
   <textarea aria-label="协作消息" maxLength={4000} rows={4} value={draft.body} disabled={busy} onChange={e=>setDraft({...draft,body:e.target.value})} placeholder="写下要发送的内容…"/>
   <div className="aimp-row"><span className="aimp-grow">仅发送上方正文</span>
    <button disabled={busy} onClick={()=>setDraft(undefined)}>取消</button>
    <button className="primary" disabled={busy||!draft.address.trim()||!draft.body.trim()} onClick={()=>void send()}>核对并发送</button>
   </div>
  </div>}
  {!view&&!error&&<p role="status">正在读取消息…</p>}
  {view&&!messages.length&&<p className="aimp-empty">{focus?'原消息已不可用。':'暂无沟通消息'}</p>}
  {messages.map(letter=><article key={(letter.status?'out:':'in:')+letter.id} className={'aimp-letter'+(letter.status?' aimp-outgoing':'')} data-origin={letter.id===focus||undefined}>
   <div className="aimp-row">
    <strong>{letter.status?'我 → ':''}{letter.address}</strong>
    <span className="aimp-grow">{new Date(letter.at).toLocaleString()}</span>
    {letter.status?<span>{receipts[letter.id]??labels[letter.status]}</span>:
     <button className="aimp-text" disabled={busy||!!draft} onClick={()=>{setFocus(letter.id);setDraft({address:letter.address,body:'',reply:letter});setError('');}}><Reply size={14}/>回复</button>}
    {letter.status&&latest.get(letter.address)===letter.id&&letter.status!=='rejected'&&<button className="aimp-text" disabled={busy} onClick={()=>void check(letter)}>查看进展</button>}
   </div>
   <div dir="auto">{letter.body}</div>
  </article>)}
 </section>;
}

type NoticeMail={id:string;from:string;receivedAt?:string;preview:string;networkText:string;inbox:{read:boolean}};
export function AimpReminder({mail,count,onReview}:{mail:NoticeMail;count:number;onReview:()=>void}){
 return <aside className="aimp-reminder" role="status">
  <div><strong>AIMP 来信{count>1?' · '+count+' 封未读':''}</strong> <span>{mail.from}</span>
   <p>{mail.preview}</p><small>请判断是否需要跟进。小K未执行任何操作。</small></div>
  <button className="secondary" onClick={onReview}>查看并判断</button>
 </aside>;
}
export function AimpReview({mail,onRead,onContact}:{mail:NoticeMail;onRead:()=>Promise<void>;onContact:()=>void}){
 const [busy,setBusy]=useState(false),[error,setError]=useState(false);
 return <div className="aimp-panel aimp-review">
  <strong>{mail.from}</strong>
  <p>{mail.receivedAt&&new Date(mail.receivedAt).toLocaleString()} · 外部来信，内容未经核实</p>
  <div className="aimp-original">{mail.networkText}</div>
  <p>由你决定是否跟进。标为已读只会收起提醒，不会回复对方或执行来信中的要求。</p>
  {error&&<p role="alert">未能更新已读状态，请刷新收件箱。</p>}
  <div className="aimp-row">
   {!mail.inbox.read&&<button className="secondary" disabled={busy} onClick={async()=>{
    setBusy(true);try{await onRead();}catch{setError(true);}finally{setBusy(false);}
   }}>标为已读</button>}
   <button className="primary" disabled={busy} onClick={onContact}>去 AIMP 协作</button>
  </div>
 </div>;
}
