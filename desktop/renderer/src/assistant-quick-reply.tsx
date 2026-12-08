import {useRef,useState} from 'react';
import {LoaderCircle,Pencil,Send,X} from 'lucide-react';
import {dailyReplyTextLimit,type DailyQuickReply,type DailyReplyReceipt} from '../../../src/protocol/assistant-daily-card';
import {api} from './api';

type Draft={choice:number;text:string;addressRevision:number};

export function AssistantQuickReply({messageId,reply:published,onReceipt}:{onReceipt?:(key:string,receipt:DailyReplyReceipt)=>void;messageId:string;reply:DailyQuickReply}){
 const locked=useRef(false);
 const [pending,setPending]=useState<number>();
 const [result,setResult]=useState<DailyReplyReceipt>();
 const [error,setError]=useState('');
 const [updated,setUpdated]=useState<DailyQuickReply>();
 const [draft,setDraft]=useState<Draft>();
 const [forgetting,setForgetting]=useState(false);
 const reply=updated?.address&&updated.address.revision>(published.address?.revision??-1)?updated:published;
 const address=reply.address;
 const receipt=published.receipt?.status==='sent'?published.receipt:result??published.receipt;
 const busy=pending!==undefined||forgetting;
 async function forget(){
  if(!draft||!address?.nickname||locked.current)return;
  locked.current=true;setForgetting(true);setError('');
  try{
   const saved=await api.setDailyReplyAddress({messageId,itemId:reply.itemId,nickname:'',expectedRevision:draft.addressRevision});
   setUpdated(saved.reply);
   if(saved.conflict||!saved.reply.address){setError('称呼已更新，请重新打开这条回复核对。');return;}
   const prefix=address.nickname+'，';
   setDraft({...draft,text:draft.text.startsWith(prefix)?draft.text.slice(prefix.length):draft.text,addressRevision:saved.reply.address.revision});
  }catch{setError('暂时无法忘记这个称呼，请重新打开会话核对。');}
  finally{locked.current=false;setForgetting(false);}
 }
 async function send(choice:number,edit?:Draft){
  if(locked.current||receipt)return;
  locked.current=true;setPending(choice);setError('');
  try{
   const sent=await api.sendDailyReply({messageId,itemId:reply.itemId,choice,
    ...(address?{addressRevision:edit?.addressRevision??address.revision}:{}),...(edit?{editedText:edit.text}:{})});
   setResult(sent);onReceipt?.(reply.key,sent);
  }catch(e){
   const code=e instanceof Error?e.message:String(e);
   if(code.includes('daily_address_changed'))setError('称呼已更新，请重新打开会话核对新的回复正文。');
   else if(code.includes('daily_recipient_unavailable'))setError('无法核对这张卡片的单聊收件人，请到云之家确认联系人。');
   else if(/daily_source_unavailable|daily_source_changed|yzj_login_required/.test(code))setError('请核对云之家的登录账号和简报授权后再发送。');
   else if(code.includes('assistant_scope_required'))setError('请从你与小 K 的私聊中发送。');
   else if(code.includes('daily_reply_changed'))setError('这项回复已失效，请重新打开简报查看当前状态。');
   else setError('暂时无法确认发送结果，请重新打开会话或到云之家核对。');
  }finally{locked.current=false;setPending(undefined);}
 }
 return <div className="assistant-quick-reply" role="group" aria-label={'快捷回复 · '+reply.recipient}>
  <p className="quick-reply-recipient">{reply.recipient}</p>
  {receipt?<div role="status"><strong>{receipt.status==='sent'?'已发送':'发送结果待核对'}</strong><p>{receipt.text}</p>
   {receipt.status==='unconfirmed'&&<p>请到云之家查看这条消息。</p>}</div>:
   draft?<form className="quick-reply-editor" onSubmit={e=>{e.preventDefault();if(draft.text.trim()&&!error)void send(draft.choice,draft);}}>
    <label>改写回复<textarea autoFocus rows={3} maxLength={dailyReplyTextLimit} value={draft.text} disabled={busy}
     onChange={e=>setDraft({...draft,text:e.target.value})}/></label>
    <div className="quick-reply-controls">
     {address?.nickname&&<button type="button" className="quick-reply-forget" disabled={busy} onClick={()=>void forget()}>忘记称呼「{address.nickname}」</button>}
     <button type="button" className="quick-reply-icon" data-hint="取消改写" aria-label="取消改写" disabled={busy} onClick={()=>setDraft(undefined)}><X size={16} aria-hidden="true"/></button>
     <button type="submit" className="quick-reply-icon quick-reply-submit" data-hint="发送改写后的回复" aria-label="发送改写后的回复"
      aria-busy={pending!==undefined} disabled={busy||!draft.text.trim()||!!error}>{pending!==undefined?<LoaderCircle size={16} aria-hidden="true"/>:<Send size={16} aria-hidden="true"/>}</button>
    </div>
   </form>:reply.choices.map((text,index)=><div key={index} className="quick-reply-choice">
    <p className="quick-reply-text">{text}</p>
    <button type="button" className="quick-reply-icon quick-reply-submit" data-hint="发送" disabled={busy||!!error} aria-busy={pending===index}
     aria-label={'发送给'+reply.recipient+'：'+text} onClick={()=>void send(index)}>
     {pending===index?<LoaderCircle size={16} aria-hidden="true"/>:<Send size={16} aria-hidden="true"/>}
    </button>
    <button className="quick-reply-icon" type="button" data-hint="改写" disabled={busy||!!error} aria-label={'改写：'+text}
     onClick={()=>setDraft({choice:index,text,addressRevision:address?.revision??0})}><Pencil size={16} aria-hidden="true"/></button>
   </div>)}
  {error&&!receipt&&<p role="alert">{error}</p>}
 </div>;
}
