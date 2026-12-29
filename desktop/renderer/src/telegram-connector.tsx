import {ProductLogo} from './product-logo';
import {useEffect,useRef,useState} from 'react';
import type {} from './api';
import type {TelegramStatus} from '../../../src/service/telegram/telegram-connector.js';

const errors:Record<string,string>={
 telegram_invalid_input:'请检查 Bot Token 或回复正文。正文最多 4096 个字符。',
 telegram_invalid_token:'Bot Token 无效，请检查后重试。',
 telegram_revoked:'Bot Token 已失效，请用新 Token 重新连接。',
 telegram_network:'无法连接 Telegram，请检查网络后重试。',
 telegram_poll_conflict:'Bot 正由其他客户端长轮询，或配置了 Webhook。解除占用后重试。',
 telegram_store_error:'KTeam 无法读写加密存储，请检查系统凭据存储和数据目录。',
 telegram_busy:'已有操作正在进行。',
 telegram_changed:'连接已变化，请刷新会话后重试。',
 telegram_send_rejected:'Telegram 未接受这条回复。',
 telegram_send_unknown:'发送结果未知。请先核对 Telegram 原会话，KTeam 不会自动重发。',
};

export function TelegramConnectorSettings(){
 const desktop=window.kteam;
 const [data,setData]=useState<TelegramStatus>();
 const [selection,setSelection]=useState<{revision:string;chatId:number}>();
 const [draft,setDraft]=useState('');
 const [review,setReview]=useState<{revision:string;chatId:number;title:string;threadId?:number;messageId:number;text:string;requestId:string}>();
 const [busy,setBusy]=useState('');
 const [error,setError]=useState('');
 const [notice,setNotice]=useState('');
 const token=useRef<HTMLInputElement>(null);
 const requestVersion=useRef(0);
 const active=useRef('');
 const alive=useRef(false);
 const showError=(reason:unknown)=>errors[(reason as Error)?.message]??'Telegram 操作失败，请重试。';
 useEffect(()=>{
  alive.current=true;
  return ()=>{alive.current=false;};
 },[]);
 useEffect(()=>{
  if(!desktop)return;
  let stopped=false;
  let timer:ReturnType<typeof setTimeout>;
  const poll=async()=>{
   const version=requestVersion.current;
   try {
    const result=await desktop.telegramConnector({action:'status',chatId:selection?.chatId});
    if(!stopped&&version===requestVersion.current&&'phase' in result)setData(result);
   } catch(reason){
    if(!stopped&&version===requestVersion.current)setError(showError(reason));
   }
   if(!stopped)timer=setTimeout(poll,1000);
  };
  void poll();
  return ()=>{stopped=true;clearTimeout(timer);};
 },[desktop,selection]);
 async function perform(action:string,input:object={}){
  if(!desktop||(active.current&&action!=='cancel'))return;
  const version=++requestVersion.current;
  active.current=action;
  setBusy(action);
  setError('');
  setNotice('');
  try {
   const result=await desktop.telegramConnector({action,...input});
   if(!alive.current||version!==requestVersion.current)return;
   if('phase' in result)setData(result);
   return result;
  } catch(reason){
   if(alive.current&&version===requestVersion.current)setError(showError(reason));
  } finally {
   if(version===requestVersion.current){active.current='';if(alive.current)setBusy('');}
  }
 }
 if(!desktop)return null;
 const chat=selection?.revision===data?.bot?.revision ? data?.conversations.find(row=>row.chatId===selection?.chatId):undefined;
 const approval=review&&review.revision===data?.bot?.revision?review:undefined;
 return <section className="settings-block">
  <h2><ProductLogo product="telegram" size={21}/>Telegram Bot</h2>
  <p className="settings-description">在 Telegram 向 @BotFather 创建 Bot，然后将 Bot Token 粘贴到 KTeam。支持私聊文本。</p>
  <p role="status">{data?.phase==='connected'?'已连接 · @'+data.bot?.username:data?.phase==='reconnecting'?'重新连接中 · @'+data.bot?.username:data?.phase==='connecting'||busy==='connect'?'正在验证 Bot Token…':'未连接'}</p>
  {(error||data?.error)&&<p className="settings-error" role="alert">{error||errors[data?.error??'']}</p>}
  {notice&&<p role="status">{notice}</p>}
  {!data?.bot ? <form className="model-config-form" onSubmit={event=>{
   event.preventDefault();
   if(!token.current||active.current)return;
   const secret=token.current.value;
   token.current.value='';
   void perform('connect',{token:secret});
  }}>
   <label>Bot Token<input ref={token} type="password" autoComplete="off" spellCheck={false} required disabled={!!busy||data?.phase==='connecting'}/></label>
   <div className="integration-buttons"><button className="primary" disabled={!!busy||data?.phase==='connecting'}>连接 Telegram</button>
   {(busy==='connect'||data?.phase==='connecting')&&<button type="button" className="secondary" onClick={()=>void perform('cancel')}>取消连接</button>}</div>
  </form> : <>
   <button type="button" className="secondary" disabled={!!busy} onClick={()=>void perform('disconnect',{revision:data.bot?.revision}).then(result=>{
    if(result){setSelection(undefined);setDraft('');setReview(undefined);}
   })}>断开连接</button>
   <h3>Telegram 会话</h3>
   {!data.conversations.length&&<p className="settings-description">收到私聊文本后，会话会显示在这里。</p>}
   {data.conversations.map(row=><button type="button" key={row.chatId} className="settings-member" disabled={!!busy} aria-pressed={chat?.chatId===row.chatId}
    onClick={()=>{setSelection({revision:data.bot!.revision,chatId:row.chatId});setDraft('');setReview(undefined);setNotice('');}}>
    <span><strong>{row.title}</strong><small>会话 {row.chatId}</small></span>
   </button>)}
   {chat&&<article className="integration-card">
    <h3>{chat.title}</h3>
    {data.messages.filter(message=>message.chatId===chat.chatId).map(message=><div key={message.messageId}>
     <small>{message.outgoing?'KTeam':message.title} · {new Date(message.date*1000).toLocaleString()}</small>
     <div className="mail-preview-body">{message.text}</div>
    </div>)}
    <form className="model-config-form" onSubmit={event=>{
     event.preventDefault();
     const target=[...data.messages].reverse().find(message=>message.chatId===chat.chatId&&!message.outgoing);
     if(data.bot&&target&&draft.trim())setReview({revision:data.bot.revision,chatId:chat.chatId,title:target.title,threadId:target.threadId,messageId:target.messageId,text:draft,requestId:crypto.randomUUID()});
    }}>
     <label>回复正文<textarea required maxLength={8192} value={draft} disabled={!!busy||!!approval} onChange={event=>setDraft(event.target.value)}/></label>
     <button className="primary" disabled={!!busy||!!approval||!draft.trim()||[...draft].length>4096}>审阅回复</button>
    </form>
    {approval&&<section aria-label="发送审批">
     <h4>发送审批</h4>
     <p>收件会话 {approval.title}（{approval.chatId}{approval.threadId ? `，话题 ${approval.threadId}` : ''}）</p>
     <div className="mail-preview-body">{approval.text}</div>
     <div className="integration-buttons">
      <button type="button" className="secondary" disabled={!!busy} onClick={()=>setReview(undefined)}>返回编辑</button>
      <button type="button" className="primary" disabled={!!busy} onClick={()=>{
       const {title,threadId,...input}=approval;
       void perform('reply',input).then(result=>{
        if(result&&'outcome' in result&&result.outcome==='accepted'){setDraft('');setReview(undefined);setNotice('Telegram 已接收回复。');}
       });
      }}>打开系统发送确认</button>
     </div>
    </section>}
   </article>}
  </>}
 </section>;
}
