import {useRef,useState} from 'react';
import {LoaderCircle,Pencil,Send,X} from 'lucide-react';
import {dailyReplyTextLimit,replacedReplySalutation,type DailyQuickReply,type DailyReplyReceipt} from '../../../src/protocol/assistant-daily-card';
import {api} from './api';

type Draft={choice:number;text:string;addressRevision:number;editedSalutation?:string;localFallback?:boolean};

export function AssistantQuickReply({messageId,reply,onReceipt,allowDraft}:{allowDraft?:boolean;onReceipt?:(key:string,receipt:DailyReplyReceipt)=>void;messageId:string;reply:DailyQuickReply}){
 const locked=useRef(false);
 const [pending,setPending]=useState<number>();
 const [result,setResult]=useState<DailyReplyReceipt>();
 const [error,setError]=useState('');
 const [draft,setDraft]=useState<Draft>();
 const [draftError,setDraftError]=useState('');
 const address=reply.address;
 const receipt=reply.receipt?.status==='sent'?reply.receipt:result??reply.receipt;
 const busy=pending!==undefined;
 async function prepare(){
  if(locked.current||receipt||!allowDraft)return;
  locked.current=true;setPending(-1);setDraftError('');
  try{
   const result=await api.dailyWorkReplyDraft({messageId,id:reply.itemId,allowModel:true});
   const prefix=address?.nickname&&!result.text.startsWith(address.nickname)?address.nickname+'，':'';
   setDraft({choice:0,localFallback:result.localFallback,text:(prefix+result.text).slice(0,dailyReplyTextLimit),addressRevision:address?.revision??0});
  }catch(e){
   const code=String(e);
   setDraftError(code.includes('daily_reply_model_unavailable')?'当前绑定的模型无法起草，可直接改写。':
    code.includes('daily_reply_draft_timeout')?'模型请求超时，结果未知，未重试。可直接改写上方建议。':
    code.includes('daily_reply_needs_review')?'草稿可能含有未确认的内容，请改写上方建议。':
    /daily_reply_changed|daily_source/.test(code)?'消息状态变了，请先核对原会话。':'未能生成草稿，可以直接改写。');
  }finally{locked.current=false;setPending(undefined);}
 }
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
 return <div className="assistant-quick-reply" role="group" aria-label={'快捷回复 · '+reply.recipient}>
  <p className="quick-reply-recipient">{reply.recipient}</p>
  {receipt?<div role="status"><strong>{receipt.status==='sent'?'已发送':'发送结果待核对'}</strong><p>{receipt.text}</p>
   {receipt.status==='unconfirmed'&&<p>请到云之家查看这条消息。</p>}</div>:
   draft?<form className="quick-reply-editor" onSubmit={e=>{e.preventDefault();if(draft.text.trim()&&!error)void send(draft.choice,draft);}}>
    {draft.localFallback&&<p role="status">模型草稿有待核实的内容，已换成本机建议。</p>}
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
   </form>:reply.choices.map((text,index)=><div key={index} className="quick-reply-choice">
    <p className="quick-reply-text">{text}</p>
    <button type="button" className="quick-reply-icon quick-reply-submit" data-hint="发送" disabled={busy||!!error} aria-busy={pending===index}
     aria-label={'发送给'+reply.recipient+'：'+text} onClick={()=>void send(index)}>
     {pending===index?<LoaderCircle size={16} aria-hidden="true"/>:<Send size={16} aria-hidden="true"/>}
    </button>
    <button className="quick-reply-icon" type="button" data-hint="改写" disabled={busy||!!error} aria-label={'改写：'+text}
     onClick={()=>setDraft({choice:index,text,addressRevision:address?.revision??0})}><Pencil size={16} aria-hidden="true"/></button>
   </div>)}
  {!draft&&!receipt&&!error&&allowDraft&&<div className="quick-reply-drafting">
   <button type="button" className="text-link" disabled={busy} onClick={()=>void prepare()}>{pending===-1?'正在起草…':'按我的风格起草'}</button>
   <span>仅点击后向绑定模型提供当前消息和风格摘要，发送前由你确认。</span>
   {draftError&&<p role="alert">{draftError}</p>}
  </div>}
  {error&&!receipt&&<p role="alert">{error}</p>}
 </div>;
}
