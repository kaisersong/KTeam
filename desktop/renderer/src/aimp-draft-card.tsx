import {ArrowUpRight,Check,ChevronDown,Globe2,RefreshCw,Reply,ShieldCheck,X} from 'lucide-react';
import {useLayoutEffect,useRef,useState} from 'react';
import type {AimpAct,AimpLetter,Grant,PermissionChange,Tier} from '../../../src/protocol/aimp-network';
import type {TaskAccess} from '../../../src/protocol/aimp-task-access';
import {MailFiles,messageBody,needsCard,type DraftFile} from './aimp-mail-files';
import {AimpCopy} from './aimp-copy';
import {TaskRoute} from './aimp-bilateral';
import {PermissionRow} from './aimp-permission';
import './aimp-draft-card.css';

export type Draft={id:string;self?:string;address:string;body:string;act:AimpAct;reply?:AimpLetter;files:DraftFile[]};
export const needs:Record<AimpAct,Tier>={chat:'L1',propose:'L2',deliver:'L2',request:'L3'};
const types:Record<AimpAct,string>={chat:'沟通',propose:'任务提案',deliver:'交付',request:'执行请求'};

type Props={
 draft:Draft;grant?:Grant;route?:TaskAccess;busy:boolean;checking:boolean;review:boolean;issue:string;
 onAct:(act:AimpAct)=>void;onChange:(change:PermissionChange)=>void;onRetry?:()=>void;
 onCancel:()=>void;onEdit:()=>void;onConfirm:()=>void;
};

export function AimpDraftCard({draft,grant,route,busy,checking,review,issue,onAct,onChange,onRetry,onCancel,onEdit,onConfirm}:Props){
 const [details,setDetails]=useState(false);
 const card=useRef<HTMLElement>(null);
 const attached=draft.files.length>0;
 const body=messageBody(draft.body,draft.files);
 const required=attached?'L2':needs[draft.act];
 const insufficient=!!grant&&(grant.tier<required||((attached||draft.act==='propose')&&!route?.allowed));
 const pending=grant?.request?.status==='pending';
 // When only the return direction is missing, a higher outbound tier cannot fix it.
 const fileRequest=(draft.act==='chat'||draft.act==='deliver')&&route&&!route.linked&&
  !route.allowed&&(route.canPair||grant?.tier==='L1');
 const showPermissions=!review&&!!grant&&(pending||(attached?fileRequest:insufficient||details));
 useLayoutEffect(()=>{
  const row=card.current,scroll=row?.closest('.message-scroll');
  if(!row||!scroll)return;
  // The final card ends above the scroller's padding. Keep that padding in view
  // while the card grows, unless the user has scrolled back into history.
  scroll.scrollTop=scroll.scrollHeight;
  let height=row.offsetHeight;
  const observer=new ResizeObserver(()=>{
   const growth=row.offsetHeight-height;
   height=row.offsetHeight;
   if(scroll.scrollHeight-scroll.clientHeight-scroll.scrollTop<=growth+2)scroll.scrollTop=scroll.scrollHeight;
  });
  observer.observe(row);
  return ()=>observer.disconnect();
 },[]);
 return <article ref={card} className="aimp-draft-card" aria-label={review?'确认外发':'外发草稿'}>
  <header>
   <div className="aimp-draft-symbol">{draft.reply?<Reply size={17}/>:<Globe2 size={17}/>}</div>
   <div className="aimp-draft-to">
    <small>{review?'确认发送给':draft.reply?'回复外部 Agent':'发给外部 Agent'}</small>
    <strong><bdi>{draft.address}</bdi></strong>
   </div>
   {grant&&!review&&(attached||insufficient||pending||grant.tier==='L3'
    ?(!route&&<span className="aimp-tier"><ShieldCheck size={14}/>发出 {grant.tier}</span>)
    :<button type="button" className="aimp-tier" aria-expanded={details} aria-label={'当前权限 '+grant.tier+'，查看权限选项'} disabled={busy} onClick={()=>setDetails(!details)}>
     <ShieldCheck size={14}/>{route?'权限选项':'发出 '+grant.tier}<ChevronDown size={12}/>
    </button>)}
   <button className="aimp-draft-close" aria-label="取消外发" title="取消外发，保留草稿" type="button" disabled={busy} onClick={onCancel}><X size={17}/></button>
  </header>
  {route&&<TaskRoute route={route} compact files={attached}/>}
  {review?<div className="aimp-review-content">
   <div className="aimp-review-kind">{types[draft.act]} · {required}{draft.act==='request'?' · 由对方逐次审批':''}</div>
   {draft.reply?.innerId&&!draft.reply.replyTo&&(draft.reply.act==='propose'?draft.act==='deliver':draft.act==='chat')
    ?<small>将引用这条已验签的原消息。</small>
    :draft.act==='propose'&&<small>自动跟踪这条提案的回信。短等超时后仍会继续收件。</small>}
   {body&&<div className="aimp-review-body" dir="auto">{body}</div>}
   {attached&&<>
    <MailFiles items={draft.files}/>
    <small>{needsCard(draft.files)?'原文件仅在已授权设备间直传，不转存到云端。':'原文件随签名消息经 AIMP 转发，不会自动脱敏。'}</small>
    {draft.reply?.innerId&&!draft.reply.replyTo&&<small>先发送附件，受理后再在同一会话中发送文字回信。</small>}
   </>}
   <footer>
    <AimpCopy text={body} label="复制待发送内容"/>
    <button type="button" disabled={busy} onClick={onEdit}>继续编辑</button>
    <button type="button" className="primary" disabled={busy||checking||!!issue||insufficient||!grant} onClick={onConfirm}>确认发送<ArrowUpRight size={15}/></button>
   </footer>
  </div>:<>
   <div className="aimp-act-options" role="group" aria-label="消息类型">
    {(Object.keys(types) as AimpAct[]).map(act=><button type="button" key={act} aria-pressed={draft.act===act} disabled={busy} onClick={()=>{setDetails(false);onAct(act);}}>
     {draft.act===act&&<Check size={14}/>}{types[act]}
    </button>)}
   </div>
   {draft.act==='request'&&!insufficient&&<small>每次执行都需要对方审批。</small>}
   {showPermissions&&<PermissionRow key={grant.address+grant.request?.id+grant.request?.status+grant.tier+required+route?.signature+attached} grant={grant} route={route} busy={busy||checking} need={required} compact change={onChange}/>}
  </>}
  {issue&&(!attached||onRetry)&&<div role="alert" className="aimp-card-note">{!attached&&issue}{onRetry&&<button type="button" disabled={checking||busy} onClick={onRetry}><RefreshCw size={13}/>重新核对</button>}</div>}
 </article>;
}
