import {useEffect,useRef,useState} from 'react';
import {Avatar,Composer} from './components';
import type {AimpConversationView,AimpLetter} from '../../../src/protocol/aimp-network';
import {aimpTimeline} from './aimp-timeline';
import {api} from './api';
import './aimp-network.css';

const labels={waiting:'等待投递',delivered:'已投递',held_for_review:'待审核',expired:'已过期',unknown:'结果未知，请核对后再操作',rejected:'发送被拒绝'};
type Draft={address:string;body:string;reply?:AimpLetter};

export function useAimpMessages(active:boolean,inboxVersion:string,unread:string[],read:(id:string)=>Promise<void>){
 const [view,setView]=useState<AimpConversationView>();
 const [target,jump]=useState<{id:string}>();
 const [focus,setFocus]=useState('');
 const [draft,setDraft]=useState<Draft>(),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const generation=useRef(0),lock=useRef(false);
 const [receipts,setReceipts]=useState<Record<string,string>>({});
 async function refresh(){
  const ticket=++generation.current;
  try{
   const next=await api.aimpConversation();
   if(ticket===generation.current){
    setView(next);
   }
  }catch{
   if(ticket===generation.current){setView(undefined);setError('暂时无法读取消息，请重试。');}
  }
 }
 useEffect(()=>{
  if(active)void refresh();
  else {setView(undefined);setFocus('');}
  return ()=>{generation.current++;};
 },[active,inboxVersion]);
 useEffect(()=>{
  if(!active||!target||!view)return;
  const frame=requestAnimationFrame(()=>{
   const row=document.getElementById('aimp-in-'+target.id);
   if(row){row.scrollIntoView({block:'center'});setFocus(target.id);}
   else setError('原消息已不可用，请刷新后重试。');
   jump(undefined);
  });
  return ()=>cancelAnimationFrame(frame);
 },[active,target,view]);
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
    setFocus('');
    if(result.last?.status==='unknown')setError('投递结果未知，请先核对，勿重复发送。');
    else if(!result.canReply)setError('对方可能无法回信，请在设置中核对共享权限。');
   }
  }catch(reason){
   setError(/aimp_contact_changed|aimp_disconnected|invalid_address/.test(String(reason))?'未发送，请核对收件地址与共享权限。':'发送结果未确认，请先核对，勿重复发送。');
  }finally{await refresh();lock.current=false;setBusy(false);}
 }
 const latest=new Map(view?.outgoing.map(m=>[m.address,m.id]));
 function start(reply?:AimpLetter){
  if(draft||busy)return;
  setError('');setDraft({address:reply?.address??'',body:'',reply});
  requestAnimationFrame(()=>document.querySelector<HTMLElement>('.aimp-recipient input, .composer textarea')?.focus());
 }
 function rows(items:{message:{createdAt?:string}}[]){
  const slots=Array.from({length:items.length+1},()=>[] as React.ReactNode[]);
  if(!active||!view)return slots;
  for(const {index,id,m} of aimpTimeline(items,view)){
   slots[index].push(<article key={id} id={id} className={'message-row aimp-message '+(m.status?'from-user':'from-bot')} data-origin={!m.status&&focus===m.id||undefined}>
    <Avatar name={m.status?'我':m.address} human={!!m.status}/>
    <div className="message-content">
     <div className="message-byline"><strong>{m.status?'我 → ':''}{m.address}</strong><time>{new Date(m.at).toLocaleString()}</time></div>
     <div className="message-text" dir="auto">{m.body}</div>
     <div className="aimp-actions">
      {m.status?<><span>AIMP · {receipts[m.id]??labels[m.status]}</span>
       {latest.get(m.address)===m.id&&m.status!=='rejected'&&<button className="text-button" disabled={busy} onClick={()=>void check(m)}>查看进展</button>}</>
      :<><span>AIMP 外部来信 · 未执行</span>
       {unread.includes(m.id)&&<button className="text-button" disabled={busy} onClick={async()=>{
        try{await read(m.id);}catch{setError('未能更新已读状态，请重试。');}
       }}>标为已读</button>}
       <button className="text-button" disabled={busy||!!draft} onClick={()=>start(m)}>回复</button></>}
     </div>
    </div>
   </article>);
  }
  return slots;
 }
 function composer(shortcut?:'enter'|'modifier-enter'){
  if(!active||!draft)return null;
  return <>
   <div className="aimp-recipient">
    <strong>AIMP {draft.reply?'回复':'发给'}</strong>
    {draft.reply?<span>{draft.address}</span>:<input aria-label="收件地址" placeholder="输入对方 Agent 地址" disabled={busy} value={draft.address} onChange={e=>setDraft({...draft,address:e.target.value})}/>}
    <button className="text-button" disabled={busy} onClick={()=>setDraft(undefined)}>取消外发</button>
   </div>
   <Composer key="aimp" contextKey="aimp" sendShortcut={shortcut} value={draft.body} setValue={body=>setDraft({...draft,body})} onSend={()=>void send()} busy={busy||!view} attachmentsBusy={!draft.address.trim()} placeholder="写给外部 Agent，发送前将确认收件人和正文…"/>
  </>;
 }
 return {rows,composer,jump,start,disabled:!!draft||busy||!view,
  warning:active&&error&&<div role="alert" className="pending-note">{error}<button disabled={busy} onClick={()=>{setError('');void refresh();}}>刷新</button></div>};
}

type NoticeMail={id:string;from:string;receivedAt?:string;preview:string;networkText:string;inbox:{read:boolean}};
export function AimpReminder({mail,count,onReview}:{mail:NoticeMail;count:number;onReview:()=>void}){
 return <aside className="aimp-reminder" role="status">
  <div><strong>AIMP 来信{count>1?' · '+count+' 封未读':''}</strong> <span>{mail.from}</span>
   <p>{mail.preview}</p><small>请判断是否需要跟进。小K未执行任何操作。</small></div>
  <button className="secondary" onClick={onReview}>查看并判断</button>
 </aside>;
}
