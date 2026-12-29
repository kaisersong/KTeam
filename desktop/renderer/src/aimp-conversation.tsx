import {collaborationPreview} from './aimp-collab-model';
import {loadAimpDirectory} from './aimp-directory';
import {updateMentionDirectory,type MentionDirectory} from './aimp-mentions';
import {accessFor} from '../../../src/protocol/aimp-task-access';
import {PairDecision} from './aimp-bilateral';
import {PermissionRow} from './aimp-permission';
import type {NetworkView,PermissionChange,Tier} from '../../../src/protocol/aimp-network';
import {useEffect,useLayoutEffect,useRef,useState} from 'react';
import {Avatar,Composer} from './components';
import type {AimpConversationView,AimpLetter} from '../../../src/protocol/aimp-network';
import {AimpDraftCard,needs,type Draft} from './aimp-draft-card';
import {aimpTimeline} from './aimp-timeline';
import {aimpMailLabel,aimpConversationRefreshMs,mergeAimpConversation,permissionError} from './aimp-feedback';
import {api} from './api';
import './aimp-network.css';

function grantsOf(network?:NetworkView){
 return network?.status==='connected'?network.directory?.contacts.flatMap(c=>c.grants??[])??[]:[];
}

export function useAimpMessages(active:boolean,inboxVersion:string,unread:string[],read:(id:string)=>Promise<void>,settingsOpen=false){
 const [view,setView]=useState<AimpConversationView>();
 const [target,jump]=useState<{id:string;outgoing?:boolean}>();
 const [focus,setFocus]=useState('');
 const [draft,setDraft]=useState<Draft>(),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const [review,setReview]=useState<{draft:Draft;revision:string;tier:Tier;route?:string}>();
 const submission=useRef<{draft:Draft;waitId:string}|undefined>(undefined);
 const [cancelled,setCancelled]=useState<Draft>();
 const [checking,setChecking]=useState(false),[offline,setOffline]=useState(false);
 const [network,setNetwork]=useState<NetworkView>();
 const [directory,setDirectory]=useState<MentionDirectory>();
 const grants=grantsOf(network);
 const recipient=grants.find(g=>!g.mine&&g.address===draft?.address.trim());
 const route=accessFor(network,draft?.address.trim());
 const reviewing=!!review&&review.route===route?.signature&&review.draft===draft&&review.revision===network?.revision&&review.tier===recipient?.tier;
 const unavailable=offline||network?.status==='connected'&&!network.directory;
 const issue=!draft?'':unavailable?'暂时无法核对权限，草稿已保留。':
  !network?'正在核对收件人…':network.status!=='connected'?'AIMP 未连接，请在设置中检查账号。':
  !recipient?'对方没有共享这个 Agent，请核对地址。':
  draft.reply&&view&&!view.incoming.some(m=>m.id===draft.reply?.id&&m.address===draft.address&&m.thread===draft.reply.thread)?'原消息已不可用。':
  draft.body.length>4000?'消息超过 4000 字，请缩短后再发送。':'';
 const reference=draft?.reply?.innerId&&!draft.reply.replyTo&&/^evt_r1_[a-f0-9]{32}$/.test(draft.reply.innerId)&&
  (draft.reply.act==='propose'?draft.act==='deliver':draft.reply.act==='chat'&&draft.act==='chat')?draft.reply.innerId:undefined;
 const blocked=!view||!draft||!!issue||!recipient||recipient.tier<needs[draft.act]||(draft.act==='propose'&&!route?.allowed);
 const permissionBusy=useRef(false);
 async function loadAccess(change?:PermissionChange){
  if(permissionBusy.current){if(change)setError('正在核对权限，请稍后再次确认。');return;}
  if(lock.current)return;
  permissionBusy.current=true;setChecking(true);
  if(change){setBusy(true);setError('');}
  try{
   const next=change&&network?await api.changeAimpNetwork({action:'permission',change,revision:network.revision}):await loadAimpDirectory();
   setNetwork(next);setOffline(false);
   const now=Date.now();
   setDirectory(previous=>updateMentionDirectory(previous,next,now));
   setReview(current=>current&&!change&&current.revision===next.revision&&current.route===accessFor(next,current.draft.address)?.signature&&
    grantsOf(next).some(g=>!g.mine&&g.address===current.draft.address&&g.tier===current.tier)?current:undefined);
   if(change)await refresh();
  }catch(reason){
   setOffline(true);setReview(undefined);
   setDirectory({status:'offline'});
   if(change)setError(permissionError(reason));
  }finally{permissionBusy.current=false;setChecking(false);if(change)setBusy(false);}
 }
 // An incoming letter may refresh the current account. Opening settings can
 // change accounts, so do not carry suggestions across that boundary.
 useEffect(()=>{setDirectory(undefined);},[active,settingsOpen]);
 const expires=directory&&'expires' in directory?directory.expires:undefined;
 useEffect(()=>{
  if(!expires)return;
  const timer=setTimeout(()=>setDirectory(current=>current&&'expires' in current&&current.expires===expires?
   {status:'offline'}:current),Math.max(0,expires-Date.now()));
  return ()=>clearTimeout(timer);
 },[expires]);
 useEffect(()=>{
  if(!active)return;
  void loadAccess();
  const timer=setInterval(()=>{if(document.visibilityState==='visible'&&!lock.current)void loadAccess();},draft?8000:30000);
  return ()=>clearInterval(timer);
 },[active,!!draft,inboxVersion,settingsOpen]);
 const generation=useRef(0),lock=useRef(false);
 async function refresh(background=false){
  const ticket=++generation.current;
  try{
   const next=await api.aimpConversation();
   if(ticket===generation.current){
    setView(previous=>mergeAimpConversation(previous,next));
   }
  }catch{
   if(!background&&ticket===generation.current){setView(undefined);setReview(undefined);setError('暂时无法读取消息，请重试。');}
  }
 }
 useEffect(()=>{
  if(active)void refresh();
  else {setView(undefined);setFocus('');setReview(undefined);}
  return ()=>{generation.current++;};
 },[active,inboxVersion,settingsOpen]);
 // An occluded desktop may throttle timers and pause ordinary inbox sync.
 // A host change is a hint only. Never send a message, fetch the external
 // directory, or change a draft in response to this event.
 useEffect(()=>{
  if(!active||!window.kteam?.onAimpChanged)return;
  return api.onAimpChanged?.(()=>{void refresh(true);});
 },[active]);
 // Processing and receipt updates can both arrive without a new inbox ID.
 const refreshMs=active&&view?aimpConversationRefreshMs(view):0;
 useEffect(()=>{
  if(!refreshMs)return;
  let reading=false;
  const poll=()=>{
   if(reading||document.visibilityState!=='visible'||lock.current)return;
   reading=true;
   void refresh(true).finally(()=>{reading=false;});
  };
  const timer=setInterval(poll,refreshMs);
  document.addEventListener('visibilitychange',poll);
  return ()=>{clearInterval(timer);document.removeEventListener('visibilitychange',poll);};
 },[refreshMs]);
 useEffect(()=>{
  if(!active||!target||!view)return;
  const frame=requestAnimationFrame(()=>{
   const row=document.getElementById((target.outgoing?'aimp-out-':'aimp-in-')+target.id);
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
   const {last}=await api.aimpMessage({action:'read',revision:view.revision,to:letter.address,...(letter.reply?{waitId:letter.reply.waitId}:{})});
   // The host persists verified receipts by ID. Its latest row may have
   // changed during this request, so never overlay it on the clicked card.
   await refresh();
   if(last?.id===letter.id&&last.status==='unknown')setError('暂时无法核对投递状态，请刷新后再试。');
  }catch{setError('暂时无法核对投递状态，请刷新后再试。');}
  finally{lock.current=false;setBusy(false);}
 }
 function reveal(){
  const scroll=document.querySelector('.aimp-draft-card')?.closest('.message-scroll');
  if(scroll)scroll.scrollTop=scroll.scrollHeight;
 }
 function edit(){
  setReview(undefined);
  requestAnimationFrame(()=>{
   document.querySelector<HTMLTextAreaElement>('.composer textarea')?.focus({preventScroll:true});
   reveal();
  });
 }
 useLayoutEffect(()=>{if(review)reveal();},[review]);
 function preview(){
  if(!draft||!network||!recipient||!draft.body.trim()||busy||blocked){reveal();return;}
  setReview({draft,revision:network.revision,tier:recipient.tier,route:route?.signature});
 }
 async function send(){
  if(!draft||!reviewing||!review||busy||lock.current||permissionBusy.current||blocked)return;
  const to=draft.address;
  lock.current=true;setBusy(true);setError('');
  try{
   // Allocate once per reviewed draft. An uncertain response can only
   // reopen that wait. Re-rendering or querying progress never sends.
   const canReturn=network?.status==='connected'&&grants.some(g=>g.mine&&g.address===network.address&&
    g.peer===recipient?.peer&&g.tier>=needs[draft.act]);
   const track=!reference&&(draft.act==='propose'||draft.act==='chat'&&canReturn);
   if(track&&submission.current?.draft!==draft)submission.current={draft,waitId:'w_'+crypto.randomUUID().replaceAll('-','')};
   const result=await api.aimpMessage({action:'send',act:draft.act,revision:review.revision,to,body:draft.body,thread:draft.reply?.thread,
    ...(reference?{replyTo:reference}:track?{waitId:submission.current!.waitId}:{})});
   if(result.last?.status==='rejected')setError('发送被拒绝，请核对地址和共享权限。');
   else{
    setDraft(undefined);
    setFocus('');
    if(result.last?.status==='unknown')setError('投递结果未知，请先核对，勿重复发送。');
    else if(!result.canReply)setError('对方可能无法回信，请在设置中核对共享权限。');
   }
  }catch(reason){
   if(String(reason).includes('aimp_reply_unsupported')){setError('原消息已失效或不支持精确回信，未发送。');return;}
   if(String(reason).includes('aimp_permission_required')){setError('未发送，请核对对方的收件权限，以及我向对方共享的回信权限。');return;}
   const known=/aimp_stale|aimp_contact_changed|aimp_permission_required|aimp_disconnected|invalid_address/.test(String(reason));
   setError(known?'未发送，连接或权限已变化，请重新核对。':'发送结果未确认，请先核对，勿重复发送。');
  }finally{setReview(undefined);await refresh();lock.current=false;setBusy(false);void loadAccess();}
 }
 const latest=new Map(view?.outgoing.map(m=>[m.address,m.id]));
 function start(address:string,body:string,revision:string,reply?:AimpLetter){
  if(!active||draft||busy)return false;
  if(network&&revision!==network.revision){setError('连接已变化，正在重新核对，请稍后再选。');void loadAccess();return false;}
  setCancelled(undefined);setError('');setDraft({act:reply?.act==='propose'&&reply.innerId?'deliver':'chat',address,body,reply});edit();
  return true;
 }
 function rows(items:{message:{createdAt?:string}}[]){
  const slots=Array.from({length:items.length+1},()=>[] as React.ReactNode[]);
  if(!active||!view)return slots;
  for(const {index,id,m,receivedDelivery,note,parent} of aimpTimeline(items,view)){
   const preview=collaborationPreview(m);
   slots[index].push(<article key={id} id={id} className={'message-row aimp-message '+(m.status?'from-user':'from-bot')} data-origin={focus===m.id||undefined}>
    <Avatar name={m.status?'我':m.address} human={!!m.status}/>
    <div className="message-content">
     <div className="message-byline"><strong>{m.status?'我 → ':''}{m.address}</strong>{m.act&&m.act!=='chat'&&<span>{{deliver:'交付 · L2',propose:'任务提案 · L2',request:'执行请求 · 需审批'}[m.act]}</span>}<time>{new Date(m.at).toLocaleString()}</time></div>
     <div className="message-text" dir="auto">{preview?<>
      <strong>{preview.title}</strong><div>{preview.text}</div>
      <details className="ac-envelope"><summary>查看原始消息</summary><div className="ac-text" dir="auto">{m.body}</div></details>
     </>:m.body}</div>
     <div className="aimp-actions">
      <span>AIMP · {aimpMailLabel(m,receivedDelivery)}{note?' · '+note:''}</span>
      {parent&&<button className="text-button" onClick={()=>jump({id:parent.id,outgoing:true})}>查看原消息</button>}
      {m.reply?.mail&&view.incoming.some(row=>row.id===m.reply?.mail)&&
       <button className="text-button" onClick={()=>jump({id:m.reply!.mail!})}>查看回信</button>}
      {m.status?<>
       {(m.reply?m.reply.state==='pending'||m.status==='waiting':latest.get(m.address)===m.id)&&m.status!=='rejected'&&
        <button className="text-button" disabled={busy} onClick={()=>void check(m)}>{m.reply?.state==='pending'?'继续查询':'查看进展'}</button>}</>
      :<>
       {unread.includes(m.id)&&<button className="text-button" disabled={busy} onClick={async()=>{
        try{await read(m.id);}catch{setError('未能更新已读状态，请重试。');}
       }}>标为已读</button>}
       <button className="text-button" disabled={busy||!!draft} onClick={()=>start(m.address,'',network?.revision??view.revision,m)}>回复</button></>}
     </div>
    </div>
   </article>);
  }
  return slots;
 }
 function retry(){
  setError('');void loadAccess();void refresh();
 }
 function cards(restore:(body:string)=>void,hasLocalDraft:boolean){
  if(!active)return null;
  return <>
   {network?.status==='connected'&&network.directory?.contacts.flatMap(c=>c.bilateral??[])
    .filter(p=>p.status==='pending'&&(p.recipient===network.handle||p.to===draft?.address))
    .map(p=><article className="aimp-access-card" aria-label="双向协作权限申请" key={p.id}>
     <PairDecision pair={p} self={network.handle} busy={busy||checking} change={change=>void loadAccess(change)}/>
    </article>)}
   {grants.filter(g=>g.mine&&g.request?.status==='pending').map(g=>
    <article className="aimp-access-card" aria-label="收到的权限申请" key={g.request?.id}>
     <PermissionRow grant={g} busy={busy||checking} change={change=>void loadAccess(change)}/>
    </article>)}
   {error&&<div role="alert" className="aimp-card-note">{error}<button type="button" disabled={busy||checking} onClick={retry}>重新核对</button></div>}
   {cancelled&&<div role="status" className="aimp-card-note">已取消外发
    <button type="button" disabled={busy} onClick={()=>{setDraft(cancelled);setCancelled(undefined);edit();}}>恢复草稿</button>
    <button type="button" onClick={()=>setCancelled(undefined)}>关闭</button>
   </div>}
   {draft&&<AimpDraftCard draft={draft} grant={recipient} route={route} busy={busy} checking={checking}
    review={reviewing&&!blocked} issue={issue} onRetry={unavailable?retry:undefined} onEdit={edit}
    onAct={act=>{setReview(undefined);setDraft({...draft,act});setError('');}}
    onChange={change=>void loadAccess(change)} onConfirm={()=>void send()}
    onCancel={()=>{
     if(draft.reply||hasLocalDraft){if(draft.body.trim())setCancelled(draft);}
     else restore(draft.body);
     setReview(undefined);setDraft(undefined);setError('');
    }}/>}
  </>;
 }
 function composer(shortcut?:'enter'|'modifier-enter'){
  if(!active||!draft)return null;
  return <>
   <Composer key="aimp" contextKey="aimp" sendShortcut={shortcut} value={draft.body}
    setValue={body=>{setReview(undefined);setDraft({...draft,body});}}
    onSend={preview} busy={busy} submitLabel="核对外发内容"
    placeholder="撰写外发消息…"/>
   <small className="composer-hint aimp-draft-hint">
    <button type="button" title="定位外发卡片" onClick={reveal}>{draft.reply?'回复':'发给'} {draft.address} · {reviewing?'在卡片中确认发送':blocked?'查看外发卡片':(shortcut==='modifier-enter'?'⌘ / Ctrl + Enter':'Enter')+' 核对内容'}</button>
   </small>
  </>;
 }
 return {rows,cards,composer,jump,start,composing:active&&!!draft,
  mentions:{directory,checking,refresh:()=>void loadAccess()}};
}
