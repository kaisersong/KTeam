export const dailyReplyTextLimit=2000;
export type DailyAttentionState={handled:boolean;revision:number};
export type DailyAttentionAction={messageId:string;itemId:string;handled:boolean;expectedRevision:number};
export type DailyReplyAction={messageId:string;itemId:string;choice:number;editedText?:string;editedSalutation?:string;addressRevision?:number};
// Track an edit confined to the opening address, even if the user subsequently rewrites the body.
export function replacedReplySalutation(before:string,after:string){
 const slot=/^([\p{L}\p{N}·-]{1,32})[，,]\s*([\s\S]+)$/u;
 const previous=before.match(slot),current=after.match(slot);
 if(previous&&current&&previous[1]!==current[1]&&previous[2]===current[2])return current[1];
}
export type DailyReplyReceipt={status:'sent'|'unconfirmed';text:string};
export type DailyAddressAction={messageId:string;itemId:string;nickname:string;expectedRevision:number};
export type DailyReplyAddress={key:string;account:string;name:string;revision:number;nickname?:string;suggestion?:string};
export type DailyPreparedReply={state:'ready'|'local';choices:string[];styleApplied?:true}|{state:'drafting'|'continued'}|{state:'unknown';timeout?:true};
export type DailyReplyStyle={revision:string;enabled:boolean;available:boolean;model?:string};
export type DailyQuickReply={address?:DailyReplyAddress;itemId:string;key:string;version:string;recipient:string;choices:string[];receipt?:DailyReplyReceipt;prepared?:DailyPreparedReply};
export type DailyCardAgendaItem={reply?:DailyQuickReply;id:string;start:string;end?:string;title:string;detail?:string;conflict:boolean};
export type DailyCardAttentionItem={expandable?:boolean;continued?:true;reply?:DailyQuickReply;id:string;label:string;title:string;detail:string;next:string[];urgent:boolean;state:DailyAttentionState};
export function dailyMessageHeader(detail:string){
 return detail.match(/^[^·\r\n]+ · (?:\d{4}\/)?\d{1,2}\/\d{1,2}\s+\d{1,2}:\d{2} · /u)?.[0]??'';
}
export function attentionMessageExcerpt(row:DailyCardAttentionItem){
 const text=row.detail.slice(dailyMessageHeader(row.detail).length).trim();
 return text&&row.expandable&&!text.endsWith('…')?text+'…':text;
}
export function completedReminderPreview(rows:readonly DailyCardAttentionItem[]){
 const row=rows.find(item=>item.reply?.receipt?.status==='sent')??rows[0];
 if(!row)return;
 const receipt=row.reply?.receipt;
 return {contact:row.title,message:attentionMessageExcerpt(row),reply:receipt?.status==='sent'?receipt.text:undefined};
}
export function completedAttentionLabel(row:DailyCardAttentionItem){
 if(row.reply?.receipt?.status==='sent')return '已回复';
 if(row.state.handled)return '已处理';
}
export function isDailyReplyHint(text:string){
 return /^(?:可选回复|回复草稿|可引用这条提醒)/.test(text);
}
export function needsDailyReplyTarget(row:DailyCardAttentionItem){
 return !row.continued&&!row.reply&&row.detail.startsWith('云之家')&&!row.label.startsWith('我催办');
}

export type DailyBriefSurface={
 title:string;
 agenda:DailyCardAgendaItem[];
 attention:DailyCardAttentionItem[];
 notes:{label:string;title:string}[];
 coverage:string[];
};

/** A validated A2UI surface attached to a published assistant message. */
export type AssistantDailyCard={
 restoreReplies?:boolean;
 artifactId:string;
 content:string;
 kind?:'schedule-change'|'meeting-invitation';
 calendarCheckDraft?:string;
 confirmMeetingDate?:boolean;
 showOriginal?:boolean;
 brief?:DailyBriefSurface;
};
export type DailyCardUpdates={replyReceipts?:Record<string,DailyReplyReceipt>;attentionStates?:Record<string,DailyAttentionState>;preparedReplies?:Record<string,DailyPreparedReply|null>};
/** Apply confirmed actions to every copy of the same item in the room's cached messages. */
export function applyDailyCardUpdates<T extends {assistantDailyCard?:AssistantDailyCard}>(messages:T[],{replyReceipts,attentionStates,preparedReplies}:DailyCardUpdates):T[]{
 if(!replyReceipts&&!attentionStates&&!preparedReplies)return messages;
 let changed=false;
 const updated=messages.map(message=>{
  const card=message.assistantDailyCard;
  if(!card?.brief)return message;
  let cardChanged=false;
  const update=<R extends {reply?:DailyQuickReply}>(row:R):R=>{
   const reply=row.reply,receipt=reply&&replyReceipts?.[reply.key];
   if(!reply||reply.receipt?.status==='sent')return row;
   if(!receipt){
    if(!preparedReplies||!Object.hasOwn(preparedReplies,reply.version))return row;
    const prepared=preparedReplies[reply.version]??undefined;
    if(JSON.stringify(prepared)===JSON.stringify(reply.prepared))return row;
    cardChanged=true;
    return {...row,reply:{...reply,prepared}};
   }
   if(reply.receipt?.status===receipt.status&&reply.receipt.text===receipt.text)return row;
   cardChanged=true;
   return {...row,reply:{...reply,receipt,prepared:undefined}};
  };
  const attention=card.brief.attention.map(row=>{
   const next=update(row),state=attentionStates?.[row.id];
   if(!state||state.revision<=row.state.revision)return next;
   cardChanged=true;
   return {...next,state};
  });
  const agenda=card.brief.agenda.map(update);
  if(!cardChanged)return message;
  changed=true;
  return {...message,assistantDailyCard:{...card,brief:{...card.brief,attention,agenda}}};
 });
 return changed?updated:messages;
}
