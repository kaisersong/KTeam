import {createHash} from 'node:crypto';
import {validateA2uiMessages} from '../../runtime-core/src/a2ui/decoder.js';
import type {InlineConversationCard} from '../protocol/inline-card.js';
import type {TeamStore} from './team-store.js';

const prefix='inline-conversation-card:';
const digest=(text:string)=>createHash('sha256').update(text).digest('hex');
const inlineLimit=48*1024;
type Receipt={roomId:string;botId:string;taskRef:string;bodyHash:string;card:InlineConversationCard};

export function rememberInlineCard(store:TeamStore,message:any,card:InlineConversationCard){
 if(typeof message.messageId!=='string'||typeof message.text!=='string'||typeof message.roomId!=='string'||
  message.sender?.kind!=='agent'||message.sourceRef?.kind!=='aimp_reply'||typeof message.sourceRef.taskRef!=='string'||
  Buffer.byteLength(JSON.stringify(card))>inlineLimit||!validateA2uiMessages(JSON.parse(card.content)).ok)return;
 const receipt:Receipt={roomId:message.roomId,botId:message.sender.logicalAgentId,taskRef:message.sourceRef.taskRef,
  bodyHash:digest(message.text),card};
 store.stateOnce(prefix+message.messageId,receipt);
}

export function inlineCardForMessage(store:TeamStore,message:any){
 if(typeof message.messageId!=='string'||typeof message.text!=='string'||message.sender?.kind!=='agent'||message.sourceRef?.kind!=='aimp_reply')return;
 const receipt=store.state<Receipt>(prefix+message.messageId);
 if(!receipt||receipt.roomId!==message.roomId||receipt.botId!==message.sender.logicalAgentId||
  receipt.taskRef!==message.sourceRef.taskRef||receipt.bodyHash!==digest(message.text))return;
 return receipt.card;
}
