export const dailyReplyTextLimit=2000;
export type DailyAttentionState={handled:boolean;revision:number};
export type DailyAttentionAction={messageId:string;itemId:string;handled:boolean;expectedRevision:number};
export type DailyReplyAction={messageId:string;itemId:string;choice:number;editedText?:string;addressRevision?:number};
export type DailyReplyReceipt={status:'sent'|'unconfirmed';text:string};
export type DailyAddressAction={messageId:string;itemId:string;nickname:string;expectedRevision:number};
export type DailyReplyAddress={key:string;account:string;name:string;revision:number;nickname?:string;suggestion?:string};
export type DailyQuickReply={address?:DailyReplyAddress;itemId:string;key:string;version:string;recipient:string;choices:string[];receipt?:DailyReplyReceipt};
export type DailyCardAgendaItem={reply?:DailyQuickReply;id:string;start:string;end?:string;title:string;detail?:string;conflict:boolean};
export type DailyCardAttentionItem={reply?:DailyQuickReply;id:string;label:string;title:string;detail:string;next:string[];urgent:boolean;state:DailyAttentionState};
export function isDailyReplyHint(text:string){
 return /^(?:可选回复|回复草稿|可引用这条提醒)/.test(text);
}
export function needsDailyReplyTarget(row:DailyCardAttentionItem){
 return !row.reply&&row.detail.startsWith('云之家')&&!row.label.startsWith('我催办');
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