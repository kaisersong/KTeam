import {createHash} from 'node:crypto';
const hash=(value:string)=>createHash('sha256').update(value).digest('hex');

export function matchesReminderMessage(row:{roomId:string;botId:string;taskRef:string;digest:string},message:any):boolean{
 return !!message?.messageId&&message.roomId===row.roomId&&message.sourceRef?.kind==='aimp_reply'&&
  message.sourceRef.taskRef===row.taskRef&&message.sender?.logicalAgentId===row.botId&&
  typeof message.text==='string'&&hash(message.text)===row.digest;
}
