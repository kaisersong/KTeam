import {useRef,useState} from 'react';
import {LoaderCircle,Pencil,Send,X} from 'lucide-react';
import {dailyReplyTextLimit,replacedReplySalutation,type DailyQuickReply,type DailyReplyReceipt} from '../../../src/protocol/assistant-daily-card';
import {api} from './api';
import {ProductLogo} from './product-logo';

type Draft={choice:number;text:string;addressRevision:number;editedSalutation?:string};

export function AssistantQuickReply({messageId,reply,onReceipt}:{onReceipt?:(key:string,receipt:DailyReplyReceipt)=>void;messageId:string;reply:DailyQuickReply}){
 const locked=useRef(false);
 const [pending,setPending]=useState<number>();
 const [result,setResult]=useState<DailyReplyReceipt>();
 const [error,setError]=useState('');
 const [draft,setDraft]=useState<Draft>();
 const address=reply.address;
 const receipt=reply.receipt?.status==='sent'?reply.receipt:result??reply.receipt;
 const busy=pending!==undefined;
 const prepared=reply.prepared;
 const candidates=prepared&&'choices' in prepared?prepared.choices.map((text,index)=>({
  text:address?.nickname&&!text.startsWith(address.nickname+'，')?address.nickname+'，'+text:text,
  choice:reply.choices[index]===undefined?0:index,personal:true,
 })):reply.choices.map((text,choice)=>({text,choice,personal:false}));
 async function send(choice:number,edit?:Draft){
  if(locked.current||receipt)return;
  locked.current=true;setPending(choice);setError('');
  try{
   const sent=await api.sendDailyReply({messageId,itemId:reply.itemId,choice,
    ...(address?{addressRevision:edit?.addressRevision??address.revision}:{}),...(edit?{editedText:edit.text,editedSalutation:edit.editedSalutation}:{})});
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
 if(!receipt&&!draft&&!busy&&!error&&prepared?.state==='continued')
  return <div className="assistant-quick-reply">
   <p className="quick-reply-drafting" role="status">你后来在这段单聊中发过消息，已收起旧建议。</p>
  </div>;
 return <div className="assistant-quick-reply" role="group" aria-label={'快捷回复 · '+reply.recipient}>
  <div className="quick-reply-title">
   <p className="quick-reply-recipient">{reply.recipient.startsWith('云之家')&&<ProductLogo product="yzj" kind="connector" size={15}/>}{reply.recipient}</p>
   {!draft&&!receipt&&!error&&prepared&&prepared.state!=='continued'&&<span className="quick-reply-drafting" role="status">
    {prepared.state==='ready'?(prepared.styleApplied?'已按你的风格起草':'已起草，个人风格样本不足'):prepared.state==='drafting'?'正在起草回复…':
     prepared.state==='unknown'?(prepared.timeout?'起草超时，未重试。可改写本机建议。':'起草结果待核实，未重试。可改写本机建议。'):'模型草稿未通过核对，已显示本机建议。'}
   </span>}
  </div>
  {receipt?<div role="status"><strong>{receipt.status==='sent'?'已发送':'发送结果待核对'}</strong><p>{receipt.text}</p>
   {receipt.status==='unconfirmed'&&<p>请到云之家查看这条消息。</p>}</div>:
   draft?<form className="quick-reply-editor" onSubmit={e=>{e.preventDefault();if(draft.text.trim()&&!error)void send(draft.choice,draft);}}>
    <label>改写回复<textarea autoFocus rows={3} maxLength={dailyReplyTextLimit} value={draft.text} disabled={busy}
     onChange={e=>{
      const text=e.target.value;
      const editedSalutation=address?.nickname?(replacedReplySalutation(draft.text,text)??replacedReplySalutation(reply.choices[draft.choice]!,text)??draft.editedSalutation):undefined;
      setDraft({...draft,text,editedSalutation});
     }}/></label>
    <div className="quick-reply-controls">
     <button type="button" className="quick-reply-icon" data-hint="取消改写" aria-label="取消改写" disabled={busy} onClick={()=>setDraft(undefined)}><X size={16} aria-hidden="true"/></button>
     <button type="submit" className="quick-reply-icon quick-reply-submit" data-hint="发送改写后的回复" aria-label="发送改写后的回复"
      aria-busy={pending!==undefined} disabled={busy||!draft.text.trim()||!!error}>{pending!==undefined?<LoaderCircle size={16} aria-hidden="true"/>:<Send size={16} aria-hidden="true"/>}</button>
    </div>
   </form>:candidates.map(({text,choice,personal})=><div key={text} className="quick-reply-choice">
    <p className="quick-reply-text">{text}</p>
    <button type="button" className="quick-reply-icon quick-reply-submit" data-hint="发送" disabled={busy||!!error} aria-busy={pending===choice}
     aria-label={'发送给'+reply.recipient+'：'+text} onClick={()=>void send(choice,personal?{text,choice,addressRevision:address?.revision??0}:undefined)}>
     {pending===choice?<LoaderCircle size={16} aria-hidden="true"/>:<Send size={16} aria-hidden="true"/>}
    </button>
    <button className="quick-reply-icon" type="button" data-hint="改写" disabled={busy||!!error} aria-label={'改写：'+text}
     onClick={()=>setDraft({choice,text,addressRevision:address?.revision??0})}><Pencil size={16} aria-hidden="true"/></button>
   </div>)}
  {error&&!receipt&&<p role="alert">{error}</p>}
 </div>;
}
