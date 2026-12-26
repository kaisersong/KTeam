import {PermissionRow} from './aimp-permission';
import type {AimpAct,NetworkView,PermissionChange,Tier} from '../../../src/protocol/aimp-network';
import {useEffect,useRef,useState} from 'react';
import {Avatar,Composer} from './components';
import type {AimpConversationView,AimpLetter} from '../../../src/protocol/aimp-network';
import {aimpTimeline} from './aimp-timeline';
import {api} from './api';
import './aimp-network.css';

const labels={waiting:'等待投递',delivered:'已投递',held_for_review:'待审核',expired:'已过期',unknown:'结果未知，请核对后再操作',rejected:'发送被拒绝'};
const needs:Record<AimpAct,Tier>={chat:'L1',propose:'L2',deliver:'L2',request:'L3'};
type Draft={act:AimpAct;address:string;body:string;reply?:AimpLetter};

export function useAimpMessages(active:boolean,inboxVersion:string,unread:string[],read:(id:string)=>Promise<void>){
 const [view,setView]=useState<AimpConversationView>();
 const [target,jump]=useState<{id:string}>();
 const [focus,setFocus]=useState('');
 const [draft,setDraft]=useState<Draft>(),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const [network,setNetwork]=useState<NetworkView>();
 const grants=network?.status==='connected'?network.directory?.contacts.flatMap(c=>c.grants??[])??[]:[];
 const recipient=grants.find(g=>!g.mine&&g.address===draft?.address.trim());
 const blocked=!!draft&&(!recipient||recipient.tier<needs[draft.act]);
 const permissionBusy=useRef(false);
 async function loadAccess(change?:PermissionChange){
  if(permissionBusy.current){if(change)setError('正在核对权限，请稍后再次确认。');return;}
  permissionBusy.current=true;
  if(change){setBusy(true);setError('');}
  try{
   const next=change&&network?await api.changeAimpNetwork({action:'permission',change,revision:network.revision}):await api.aimpNetwork();
   setNetwork(next);
   if(change)await refresh();
  }catch{
   if(change)setError('权限变更未确认，请刷新核对。');
  }finally{permissionBusy.current=false;if(change)setBusy(false);}
 }
 useEffect(()=>{
  if(!active)return;
  void loadAccess();
  const timer=setInterval(()=>{if(document.visibilityState==='visible'&&!lock.current)void loadAccess();},draft?8000:30000);
  return ()=>clearInterval(timer);
 },[active,!!draft,inboxVersion]);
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
  if(blocked){setError('请先核对收件地址和协作权限。');return;}
  if(draft.reply&&!view.incoming.some(m=>m.id===draft.reply?.id)){setError('原消息已不可用。');return;}
  const to=draft.address.trim();
  const kind={chat:'消息',propose:'任务提案',deliver:'交付',request:'执行请求（需对方审批）'}[draft.act];
  if(!to||!window.confirm('确认通过 AIMP 向 '+to+' 发送'+kind+'？\n\n'+draft.body))return;
  lock.current=true;setBusy(true);setError('');
  try{
   const result=await api.aimpMessage({action:'send',act:draft.act,revision:network?.revision??view.revision,to,body:draft.body,thread:draft.reply?.thread});
   if(result.last?.status==='rejected')setError('发送被拒绝，请核对地址和共享权限。');
   else{
    setDraft(undefined);
    setFocus('');
    if(result.last?.status==='unknown')setError('投递结果未知，请先核对，勿重复发送。');
    else if(!result.canReply)setError('对方可能无法回信，请在设置中核对共享权限。');
   }
  }catch(reason){
   setError(/aimp_contact_changed|aimp_disconnected|invalid_address/.test(String(reason))?'未发送，请核对收件地址与共享权限。':'发送结果未确认，请先核对，勿重复发送。');
  }finally{await refresh();lock.current=false;setBusy(false);void loadAccess();}
 }
 const latest=new Map(view?.outgoing.map(m=>[m.address,m.id]));
 function start(reply?:AimpLetter){
  if(draft||busy)return;
  setError('');setDraft({act:'chat',address:reply?.address??'',body:'',reply});
  requestAnimationFrame(()=>document.querySelector<HTMLElement>('.aimp-recipient input, .composer textarea')?.focus());
 }
 function rows(items:{message:{createdAt?:string}}[]){
  const slots=Array.from({length:items.length+1},()=>[] as React.ReactNode[]);
  if(!active||!view)return slots;
  for(const {index,id,m} of aimpTimeline(items,view)){
   slots[index].push(<article key={id} id={id} className={'message-row aimp-message '+(m.status?'from-user':'from-bot')} data-origin={!m.status&&focus===m.id||undefined}>
    <Avatar name={m.status?'我':m.address} human={!!m.status}/>
    <div className="message-content">
     <div className="message-byline"><strong>{m.status?'我 → ':''}{m.address}</strong>{m.act&&m.act!=='chat'&&<span>{{deliver:'交付 · L2',propose:'任务提案 · L2',request:'执行请求 · 需审批'}[m.act]}</span>}<time>{new Date(m.at).toLocaleString()}</time></div>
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
   {recipient&&<PermissionRow key={recipient.address+recipient.request?.id+recipient.request?.status+draft.act} grant={recipient} busy={busy} need={needs[draft.act]} change={change=>void loadAccess(change)}/>}
   <div className="aimp-recipient">
    <select aria-label="消息类型" disabled={busy} value={draft.act} onChange={e=>{setDraft({...draft,act:e.target.value as AimpAct});setError('');}}>
     <option value="chat">沟通 · L1</option><option value="propose">任务提案 · L2</option><option value="deliver">交付 · L2</option><option value="request">执行请求 · L3</option>
    </select>
    <strong>AIMP {draft.reply?'回复':'发给'}</strong>
    {draft.reply?<span>{draft.address}</span>:<input aria-label="收件地址" list="aimp-addresses" placeholder="输入对方 Agent 地址" disabled={busy} value={draft.address} onChange={e=>setDraft({...draft,address:e.target.value})}/>}
    <datalist id="aimp-addresses">{grants.filter(g=>!g.mine).map(g=><option key={g.address} value={g.address}>{g.tier}</option>)}</datalist>
    <button className="text-button" disabled={busy} onClick={()=>{void loadAccess();void refresh();}}>刷新权限</button>
    <button className="text-button" disabled={busy} onClick={()=>setDraft(undefined)}>取消外发</button>
   </div>
   {!!draft.address.trim()&&!recipient&&<div className="pending-note">尚未核实收件地址，请检查对方是否已共享此 Agent。</div>}
   <Composer key="aimp" contextKey="aimp" sendShortcut={shortcut} value={draft.body} setValue={body=>setDraft({...draft,body})} onSend={()=>void send()} busy={busy||!view} attachmentsBusy={blocked||!draft.address.trim()} placeholder="写给外部 Agent，发送前将确认收件人和正文…"/>
  </>;
 }
 return {rows,composer,jump,start,disabled:!!draft||busy||!view,
  warning:active&&<>{grants.filter(g=>g.mine&&g.request?.status==='pending').map(g=><PermissionRow key={g.request?.id} grant={g} busy={busy} change={change=>void loadAccess(change)}/>)}{error&&<div role="alert" className="pending-note">{error}<button disabled={busy} onClick={()=>{setError('');void refresh();}}>刷新</button></div>}</>};
}

type NoticeMail={id:string;from:string;receivedAt?:string;preview:string;networkText:string;inbox:{read:boolean}};
export function AimpReminder({mail,count,onReview}:{mail:NoticeMail;count:number;onReview:()=>void}){
 return <aside className="aimp-reminder" role="status">
  <div><strong>AIMP 来信{count>1?' · '+count+' 封未读':''}</strong> <span>{mail.from}</span>
   <p>{mail.preview}</p><small>请判断是否需要跟进。小K未执行任何操作。</small></div>
  <button className="secondary" onClick={onReview}>查看并判断</button>
 </aside>;
}
