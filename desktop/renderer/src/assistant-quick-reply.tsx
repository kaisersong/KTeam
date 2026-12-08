import {useRef,useState} from 'react';
import {Send} from 'lucide-react';
import type {DailyQuickReply,DailyReplyReceipt} from '../../../src/protocol/assistant-daily-card';
import {api} from './api';

export function AssistantQuickReply({messageId,reply}:{messageId:string;reply:DailyQuickReply}){
 const locked=useRef(false);
 const [pending,setPending]=useState<number>();
 const [result,setResult]=useState<DailyReplyReceipt>();
 const [error,setError]=useState('');
 const receipt=reply.receipt?.status==='sent'?reply.receipt:result??reply.receipt;
 async function send(choice:number){
  if(locked.current||receipt)return;
  locked.current=true;
  setPending(choice);
  setError('');
  try{
   setResult(await api.sendDailyReply({messageId,itemId:reply.itemId,choice}));
  }catch(error){
   const code=error instanceof Error?error.message:String(error);
   if(/daily_reply_changed|daily_source_unavailable|assistant_scope_required|yzj_login_required/.test(code)){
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
  <p className="quick-reply-recipient">{reply.recipient}</p>
  {receipt?<div role="status"><strong>{receipt.status==='sent'?'已发送':'发送结果待核对'}</strong><p>{receipt.text}</p>
   {receipt.status==='unconfirmed'&&<p>请到云之家查看这条消息。</p>}</div>:
   reply.choices.map((text,index)=><button key={text} type="button" disabled={pending!==undefined||!!error}
    aria-label={'发送给'+reply.recipient+'：'+text} onClick={()=>void send(index)}>
    <span>{text}</span><span className="quick-reply-send"><Send size={13} aria-hidden="true"/>{pending===index?'发送中…':'发送'}</span>
   </button>)}
  {error&&!receipt&&<p role="alert">{error}</p>}
 </div>;
}
