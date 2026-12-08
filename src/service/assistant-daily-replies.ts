import {createHash,randomUUID} from 'node:crypto';
import type {DailyItem} from '../protocol/assistant-daily-types.js';
import type {DailyQuickReply,DailyReplyReceipt} from '../protocol/assistant-daily-card.js';
import {messageCalendarDate} from './assistant-calendar-context.js';
import type {TeamStore} from './team-store.js';

const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const replyIdValid=(id:string)=>/^[\w.][\w.:-]{0,127}$/.test(id);

export function dailyQuickReply(item:DailyItem,redact:(text:string)=>string,timeZone:string):DailyQuickReply|undefined{
 const target=item.replyTarget,original=item.originalId;
 if(!target||!original||!replyIdValid(original)||!replyIdValid(target.id))return;
 const name=redact(target.name).trim();
 if(!name||name!==target.name||name.length>100||/[\p{C}]/u.test(name))return;
 const recipient=({direct:'云之家单聊',group:'云之家群聊',organizer:'云之家单聊 · 会议主持人'})[target.kind]+' · '+name;
 const key=hash([item.source.account,target.kind==='organizer'?'event':'message',target.id,original,target.kind==='organizer'?item.deadline:null]);
 let choices:string[];
 if(target.kind==='organizer'){
  if(item.source.kind!=='yzj-calendar'||!item.deadline||!item.calendarEnd||!item.detail.includes(' · 冲突 '))return;
  const title=redact(item.title).trim();
  if(!title||title!==item.title||title.length>100||/[\p{C}]/u.test(title))return;
  choices=['「'+title+'」我无法参加，麻烦会后把需要我确认的事项发我。','我会参加「'+title+'」，到时见。'];
 }else{
  const attention=item.messageAttention;
  if(item.source.kind!=='yzj-message'||!attention||attention.kind==='follow-up')return;
  switch(attention.kind){
   case 'invitation': {
    const date=messageCalendarDate(attention.text,attention.at,timeZone,'invitation');
    choices=[date?'我会参加这场会议。':'请确认一下会议日期和时间，我核对后再答复。','这场会议我无法参加，麻烦会后把需要我确认的事项发我。',
     date?'请先把会议材料发我。':'我会参加这场会议。'];
    break;
   }
   case 'schedule': choices=['收到，谢谢告知安排变更。','请再确认一下最新的时间安排。'];break;
   case 'decision': choices=[/请(?:确认收到|.{0,12}回复[「“]?收到)/.test(attention.text)?'收到，谢谢通知。':'收到，我核对后再确认。','请把需要我确认的选项和相关材料发我。'];break;
   case 'deadline': choices=['收到，请问最晚需要我什么时候反馈？','我看到了，会按提到的截止时间反馈。'];break;
   case 'reply': choices=['收到，谢谢。','请再说明一下需要我跟进的事项。'];break;
  }
 }
 const version=hash([key,recipient,item.source.revision,item.messageAttention??[item.title,item.deadline,item.calendarEnd,item.detail],choices]);
 return {itemId:item.id,key,version,recipient,choices};
}

const receiptKey=(room:string,key:string)=>'assistant-daily-reply:'+room+':'+key;
export function dailyReplyReceipt(store:TeamStore,room:string,reply:DailyQuickReply):DailyReplyReceipt|undefined{
 const row=store.state<DailyReplyReceipt>(receiptKey(room,reply.key));
 if(row)return {status:row.status,text:row.text};
}

/** Reserve the external effect before the child process starts. A lost result stays reserved across restarts. */
export async function dispatchDailyReply(store:TeamStore,room:string,reply:DailyQuickReply,text:string,send:()=>Promise<void>):Promise<DailyReplyReceipt>{
 const key=receiptKey(room,reply.key),attempt=randomUUID();
 const pending:DailyReplyReceipt={status:'unconfirmed',text};
 const claim=store.stateOnce(key,{...pending,attempt});
 if(claim.attempt!==attempt)return {status:claim.status,text:claim.text};
 try{await send();}catch{return pending;}
 const receipt:DailyReplyReceipt={status:'sent',text};
 store.setState(key,receipt);
 return receipt;
}
