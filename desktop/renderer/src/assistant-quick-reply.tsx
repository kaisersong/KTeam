import {useRef,useState} from 'react';
import {Send} from 'lucide-react';
import type {DailyQuickReply,DailyReplyReceipt} from '../../../src/protocol/assistant-daily-card';
import {api} from './api';

export function AssistantQuickReply({messageId,reply:published}:{messageId:string;reply:DailyQuickReply}){
 const locked=useRef(false);
 const [pending,setPending]=useState<number>();
 const [result,setResult]=useState<DailyReplyReceipt>();
 const [error,setError]=useState('');
 const [updated,setUpdated]=useState<DailyQuickReply>();
 const [editor,setEditor]=useState<{value:string;revision:number}>();
 const [saving,setSaving]=useState(false);
 const [nameError,setNameError]=useState('');
 const reply=updated?.address&&(updated.address.revision>(published.address?.revision??-1))?updated:published;
 const address=reply.address;
 const receipt=published.receipt?.status==='sent'?published.receipt:result??published.receipt;
 async function saveAddress(nickname:string,revision:number){
  if(!address||locked.current)return;
  locked.current=true;
  setSaving(true);
  setNameError('');
  try{
   const saved=await api.setDailyReplyAddress({messageId,itemId:reply.itemId,nickname,expectedRevision:revision});
   setUpdated(saved.reply);
   setEditor(undefined);
   setError('');
   if(saved.conflict)setNameError('称呼已在别处更新，请核对当前称呼。');
  }catch(e){
   setNameError(String(e).includes('daily_address_invalid')?'请输入 32 字以内的单行称呼。':'暂时无法保存称呼，请重新打开会话核对。');
  }finally{locked.current=false;setSaving(false);}
 }
 async function send(choice:number){
  if(locked.current||receipt)return;
  locked.current=true;
  setPending(choice);
  setError('');
  try{
   setResult(await api.sendDailyReply({messageId,itemId:reply.itemId,choice,...(address?{addressRevision:address.revision}:{})}));
  }catch(error){
   const code=error instanceof Error?error.message:String(error);
   if(code.includes('daily_address_changed')){
    setError('称呼已更新，请重新打开会话核对新的回复正文。');
   }else if(/daily_reply_changed|daily_source_unavailable|assistant_scope_required|yzj_login_required/.test(code)){
    setError('原消息、日程或账号已变化，请刷新简报后再回复。');
   }else{
    setError('暂时无法确认发送结果，请重新打开会话或到云之家核对。');
   }
  }finally{
   locked.current=false;
   setPending(undefined);
  }
 }
 return <div className="assistant-quick-reply" role="group" aria-label={'快捷回复 · '+reply.recipient}>
  <div className="quick-reply-heading"><p className="quick-reply-recipient">{reply.recipient}</p>
   {address&&<button className="quick-reply-edit" type="button" disabled={saving||pending!==undefined}
    aria-expanded={!!editor} onClick={()=>{setNameError('');setEditor(editor?undefined:{value:address.nickname??address.suggestion??'',revision:address.revision});}}>
    {address.nickname?'称呼：'+address.nickname:'设置称呼'}
   </button>}
  </div>
  {address&&editor&&<form className="quick-reply-address" onSubmit={e=>{e.preventDefault();void saveAddress(editor.value,editor.revision);}}>
   <label>我对{address.name}的称呼<input autoFocus disabled={saving} maxLength={32} value={editor.value} placeholder="输入平时使用的称呼"
    onChange={e=>setEditor({...editor,value:e.target.value})}/></label>
   <div><button type="submit" disabled={saving}>保存称呼</button>
    {address.nickname&&<button type="button" disabled={saving} onClick={()=>void saveAddress('',editor.revision)}>忘记称呼</button>}
    <button type="button" disabled={saving} onClick={()=>setEditor(undefined)}>取消</button></div>
  </form>}
  {address?.suggestion&&!editor&&!address.nickname&&<button className="quick-reply-hint" type="button" disabled={saving||pending!==undefined}
   onClick={()=>void saveAddress(address.suggestion!,address.revision)}>记住我叫对方“{address.suggestion}”</button>}
  {nameError&&<p role="alert">{nameError}</p>}
  {receipt?<div role="status"><strong>{receipt.status==='sent'?'已发送':'发送结果待核对'}</strong><p>{receipt.text}</p>
   {receipt.status==='unconfirmed'&&<p>请到云之家查看这条消息。</p>}</div>:
   reply.choices.map((text,index)=><button key={text} type="button" disabled={pending!==undefined||saving||!!editor||!!error}
    aria-label={'发送给'+reply.recipient+'：'+text} onClick={()=>void send(index)}>
    <span>{text}</span><span className="quick-reply-send"><Send size={13} aria-hidden="true"/>{pending===index?'发送中…':'发送'}</span>
   </button>)}
  {error&&!receipt&&<p role="alert">{error}</p>}
 </div>;
}
