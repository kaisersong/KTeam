import {useState,type ReactNode} from 'react';
import {Check,Trash2,Mail,CheckCheck} from 'lucide-react';
import type {InboxAction,InboxReceipt} from '../../../src/protocol/inbox';
import {explain} from './api';
export type ChangeInbox=(action:InboxAction,items:InboxReceipt[],collection?:'needs'|'attention')=>Promise<void>;
export function InboxEntry({item,children,onChange,collection='needs'}:{item:any;children:ReactNode;onChange:ChangeInbox;collection?:'needs'|'attention'}){
 const [busy,setBusy]=useState(false),[error,setError]=useState(''),receipt=item.inbox as InboxReceipt|undefined;
 const change=async(action:InboxAction)=>{if(!receipt||busy)return;setBusy(true);setError('');try{await onChange(action,[receipt],collection);}catch(e){setError(explain(e));}finally{setBusy(false);}};
 return <article className={'inbox-entry'+(receipt?.read?' is-read':' is-unread')} aria-label="收件箱记录"><header><span className="inbox-read-state">{receipt?.read?<Check size={13}/>:<span className="inbox-unread-dot"/>}{receipt?.read?'已读':'未读'}</span><div><button type="button" className="text-button" disabled={busy||!receipt} onClick={()=>void change(receipt?.read?'unread':'read')}>{receipt?.read?<Mail size={14}/>:<Check size={14}/>}标为{receipt?.read?'未读':'已读'}</button><button type="button" className="icon-button" disabled={busy||!receipt} aria-label="移出收件箱" title="原会话、审批和工作记录保留" onClick={()=>void change('delete')}><Trash2 size={15}/></button></div></header>{children}{error&&<p className="flow-error" role="alert">{error}</p>}</article>;
}
export function InboxToolbar({items,onChange,collection='needs'}:{items:any[];onChange:ChangeInbox;collection?:'needs'|'attention'}){
 const [busy,setBusy]=useState(false),[error,setError]=useState('');const unread=items.filter(item=>item.inbox&&!item.inbox.read);
 if(!unread.length&&!error)return null;
 return <div className="inbox-toolbar">{unread.length>0&&<span role="status">{unread.length} 条未读</span>}{unread.length>1&&<button type="button" className="text-button" disabled={!unread.length||busy} onClick={()=>{setBusy(true);setError('');void onChange('read',unread.slice(0,500).map(item=>item.inbox),collection).catch(e=>setError(explain(e))).finally(()=>setBusy(false));}}><CheckCheck size={16}/>{busy?'正在标记…':'全部标为已读'}</button>}{error&&<p className="flow-error" role="alert">{error}</p>}</div>;
}

type MailContent={id:string;from:string;act:string;title?:string;preview?:string;networkText?:string;receivedAt?:string};
const mailTypes=new Map([['chat','消息'],['propose','任务提案'],['deliver','交付'],['request','执行请求']]);
const mailTime=new Intl.DateTimeFormat('zh-CN',{month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});

export function PeerMailContent({mail,onReview}:{mail:MailContent;onReview:(id:string)=>void}){
 const [expanded,setExpanded]=useState(false);
 const text=mail.networkText||mail.preview||'';
 const time=Date.parse(mail.receivedAt??'');
 // Keep the original line breaks. A collapsed message can still be read here without opening a conversation.
 const long=text.length>600||text.split('\n',13).length>12;
 return <section className="peer-letter">
  <div className="peer-letter-meta">
   <strong>{mailTypes.get(mail.act)??(mail.act||'外部来信')}</strong>
   <bdi>{mail.from}</bdi>
   {Number.isFinite(time)&&<time dateTime={mail.receivedAt}>{mailTime.format(time)}</time>}
  </div>
  {mail.title&&mail.title!=='收到外部来信'&&<strong>{mail.title}</strong>}
  <div dir="auto" className={'peer-letter-body'+(long&&!expanded?' is-collapsed':'')}>{text}</div>
  {(long||mail.networkText)&&<footer>
   {long&&<button type="button" className="text-button" aria-expanded={expanded} onClick={()=>setExpanded(!expanded)}>{expanded?'收起':'展开全文'}</button>}
   {mail.networkText&&<button type="button" className="text-button peer-review" onClick={()=>onReview(mail.id)}>查看并判断</button>}
  </footer>}
 </section>;
}
