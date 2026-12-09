import {createHash} from 'node:crypto';
import type {DailyItem} from '../protocol/assistant-daily-types.js';
import {replacedReplySalutation,type DailyQuickReply,type DailyReplyAction,type DailyReplyReceipt} from '../protocol/assistant-daily-card.js';
import {dailySourceKey} from '../protocol/assistant-daily.js';
import {KTeamError} from '../errors.js';
import {changeContactAddress,contactAddress,openingContactAddress,personalizedReply} from './assistant-contact-address.js';
import {isMeetingProposal} from './assistant-message-attention.js';
import {messageCalendarDate} from './assistant-calendar-context.js';
import type {TeamStore} from './team-store.js';

const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
export const replyIdValid=(id:string)=>/^[\w.][\w.:-]{0,127}$/.test(id);

export type DirectRecipient={openId:string}|{groupId:string};
export type DirectDelivery={sourceKey:string;revision:string;recipient:DirectRecipient};
export type PublishedDailyReply=DailyQuickReply&{direct?:DirectDelivery};

export function dailyReplyKey(item:DailyItem){
 const target=item.replyTarget;
 if(target&&item.originalId)return hash([item.source.account,target.kind==='organizer'?'event':'message',target.id,item.originalId,target.kind==='organizer'?item.deadline:null]);
}

export function dailyQuickReply(item:DailyItem,redact:(text:string)=>string,timeZone:string,publishedChoices?:string[]):PublishedDailyReply|undefined{
 const target=item.replyTarget,original=item.originalId,key=dailyReplyKey(item);
 if(!target||!original||!key||!replyIdValid(original)||!replyIdValid(target.id))return;
 const name=redact(target.name).trim();
 if(!name||name!==target.name||name.length>100||/[\p{C}]/u.test(name))return;
 const recipient=({direct:'云之家单聊',group:'云之家群聊',organizer:'云之家单聊 · 会议主持人'})[target.kind]+' · '+name;
 let choices:string[];
 if(target.kind==='organizer'){
  if(item.source.kind!=='yzj-calendar'||!item.deadline||!item.calendarEnd||!item.detail.includes(' · 冲突 '))return;
  const title=redact(item.title).trim();
  if(!title||title!==item.title||title.length>100||/[\p{C}]/u.test(title))return;
  choices=['「'+title+'」我无法参加，麻烦会后把需要我确认的事项发我。','我会参加「'+title+'」，到时见。'];
 }else{
  const attention=item.messageAttention;
  if(item.source.kind!=='yzj-message'||!attention||attention.kind==='follow-up')return;
  const asksForReply=attention.kind==='decision'||attention.kind==='reply';
  if(asksForReply&&/试用期/u.test(attention.text)&&/(?:管培生|员工|同事|转正|考核|工作表现|试用期表现)/u.test(attention.text)){
   choices=['我先梳理一下这段时间的工作表现，再跟你说我对转正的判断。','我想再听听带教同事的反馈，综合看一下再答复你。'];
  }else if(asksForReply&&/(?:申请|想|能否|可以).{0,8}试用(?!期)|有.{0,4}试用(?:版|名额)/u.test(attention.text)){
   choices=['我先确认一下能否安排试用，再回复你。','你计划什么时候开始试用？我一起确认一下。'];
  }else switch(attention.kind){
   case 'invitation': {
    const date=messageCalendarDate(attention.text,attention.at,timeZone,'invitation');
    choices=[date?'我会参加这场会议。':'请确认一下会议日期和时间，我核对后再答复。','这场会议我无法参加，麻烦会后把需要我确认的事项发我。',
     date?'请先把会议材料发我。':'我会参加这场会议。'];
    break;
   }
   case 'schedule': choices=['收到，谢谢告知安排变更。','请再确认一下最新的时间安排。'];break;
   case 'decision': choices=[/请(?:确认收到|.{0,12}回复[「“]?收到)/.test(attention.text)?'收到，谢谢通知。':'收到，我核对后再确认。','请把需要我确认的选项和相关材料发我。'];break;
   case 'deadline': choices=['收到，请问最晚需要我什么时候反馈？','我看到了，会按提到的截止时间反馈。'];break;
   case 'reply': choices=target.kind==='direct'&&isMeetingProposal(attention.text)
    ?['可以，你看什么时间方便？','先把想讨论的问题发我，我看完再约时间。']
    :['收到，谢谢。','请再说明一下需要我跟进的事项。'];break;
  }
 }
 // Revalidate the exact wording bound to an already published button across template updates.
 if(publishedChoices)choices=publishedChoices;
 const version=hash([key,recipient,item.source.revision,item.messageAttention??[item.title,item.deadline,item.calendarEnd,item.detail],choices]);
 const address=contactAddress(item);
 const direct:DirectDelivery|undefined=target.kind==='direct'?{sourceKey:dailySourceKey(item.source),revision:item.source.revision,
  recipient:target.peerId&&replyIdValid(target.peerId)?{openId:target.peerId}:{groupId:target.id}}:undefined;
 return {itemId:item.id,key,version,recipient,choices,...(direct?{direct}:{}),...(address?{address}:{})};
}

const receiptKey=(room:string,key:string)=>'assistant-daily-reply:'+room+':'+key;
export function dailyReplyReceipt(store:TeamStore,room:string,reply:Pick<DailyQuickReply,'key'>):DailyReplyReceipt|undefined{
 const row=store.state<DailyReplyReceipt>(receiptKey(room,reply.key));
 if(row)return {status:row.status,text:row.text};
}

/** Reserve the external effect before the child process starts. A lost result stays reserved across restarts. */
export async function dispatchDailyReply(store:TeamStore,room:string,reply:DailyQuickReply,action:Pick<DailyReplyAction,'choice'|'addressRevision'|'editedText'|'editedSalutation'>,send:(text:string)=>Promise<void>):Promise<DailyReplyReceipt>{
 const key=receiptKey(room,reply.key);
 const claim=store.transaction(()=>{
  const previous=dailyReplyReceipt(store,room,reply);
  if(previous)return {owner:false,receipt:previous};
  const preview=personalizedReply(store,room,reply);
  if((preview.address?.revision??0)!==(action.addressRevision??0))throw new KTeamError('daily_address_changed',409);
  const suggested=preview.choices[action.choice];
  if(!suggested)throw new KTeamError('daily_reply_changed',409);
  const text=action.editedText??suggested;
  const receipt:DailyReplyReceipt={status:'unconfirmed',text};
  store.setState(key,receipt);
  const editedSalutation=preview.address?.nickname?(replacedReplySalutation(suggested,text)??action.editedSalutation):undefined;
  const nickname=reply.address&&action.editedText!==undefined&&text!==suggested
   ?openingContactAddress(text,reply.address.name,editedSalutation):undefined;
  return {owner:true,receipt,nickname};
 });
 if(!claim.owner)return claim.receipt;
 try{await send(claim.receipt.text);}catch{return claim.receipt;}
 const receipt:DailyReplyReceipt={status:'sent',text:claim.receipt.text};
 store.transaction(()=>{
  store.setState(key,receipt);
  if(claim.nickname)changeContactAddress(store,room,reply,claim.nickname,action.addressRevision??0);
 });
 return receipt;
}
