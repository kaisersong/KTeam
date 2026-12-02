import {createHash} from 'node:crypto';
import {z} from 'zod';
import type {AssistantDailyCard,DailyAttentionState} from '../protocol/assistant-daily-card.js';
import type {DailyItem} from '../protocol/assistant-daily-types.js';
import {dailySourceKey} from '../protocol/assistant-daily.js';
import {KTeamError} from '../errors.js';
import type {TeamStore} from './team-store.js';
import {upgradeInvitationCard} from './assistant-invitation-card.js';

const key=(messageId:string)=>'assistant-daily-card:'+messageId;
const bodyHash=(body:string)=>createHash('sha256').update(body).digest('hex');
const reviewKey=(id:string)=>'assistant-daily-review:'+id;
const action=z.object({
 messageId:z.string().min(1).max(128),
 itemId:z.string().regex(/^[a-f0-9]{64}$/),
 handled:z.boolean(),
 expectedRevision:z.number().int().nonnegative(),
}).strict();

export function dailyAttentionId(item:DailyItem){
 return bodyHash(JSON.stringify([dailySourceKey(item.source),item.source.revision,item.id,item.messageAttention?.at??item.observedAt,item.messageAttention?.kind,item.messageAttention?.text,item.deadline??null]));
}

function attentionState(store:TeamStore,id:string):DailyAttentionState{
 return store.state<DailyAttentionState>(reviewKey(id))??{handled:false,revision:0};
}

export function dailyAttentionHandled(store:TeamStore,item:DailyItem){
 return !!item.messageAttention&&attentionState(store,dailyAttentionId(item)).handled;
}

export function setAssistantDailyAttention(store:TeamStore,identity:{roomId:string;botId:string},raw:unknown){
 const parsed=action.safeParse(raw);
 if(!parsed.success)throw new KTeamError('invalid_input',400);
 const {messageId,itemId,handled,expectedRevision}=parsed.data;
 const receipt=store.state<Receipt>(key(messageId));
 if(!receipt||receipt.roomId!==identity.roomId||receipt.botId!==identity.botId||
  !receipt.card.brief?.attention.some(row=>row.id===itemId))throw new KTeamError('daily_attention_not_found',404);
 const current=attentionState(store,itemId);
 if(current.handled===handled)return {ok:true,state:current};
 if(current.revision!==expectedRevision)return {ok:true,state:current,conflict:true};
 const state={handled,revision:current.revision+1};
 store.setState(reviewKey(itemId),state);
 return {ok:true,state};
}

type Receipt={roomId:string;botId:string;taskRef:string;bodyHash:string;card:AssistantDailyCard};

export function rememberAssistantDailyCard(store:TeamStore,messageId:string,roomId:string,botId:string,taskRef:string,body:string,card:AssistantDailyCard){
 const receipt:Receipt={roomId,botId,taskRef,bodyHash:bodyHash(body),card};
 store.stateOnce(key(messageId),receipt);
}

export function assistantDailyCardForMessage(store:TeamStore,message:any):AssistantDailyCard|undefined{
 if(message.sender?.kind!=='agent'||message.sourceRef?.kind!=='aimp_reply'||typeof message.text!=='string'||typeof message.messageId!=='string')return;
 const receipt=store.state<Receipt>(key(message.messageId));
 if(receipt&&receipt.roomId===message.roomId&&receipt.botId===message.sender.logicalAgentId
  &&receipt.taskRef===message.sourceRef.taskRef&&receipt.bodyHash===bodyHash(message.text)){
  const card=upgradeInvitationCard(receipt.card,Date.parse(message.createdAt))??receipt.card;
  return card.brief?{...card,brief:{...card.brief,
   attention:card.brief.attention.map(item=>({...item,state:attentionState(store,item.id)})),
  }}:card;
 }
}
