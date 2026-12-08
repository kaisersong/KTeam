import {createHash} from 'node:crypto';
import {KTeamError} from '../errors.js';
import type {DailyQuickReply,DailyReplyAddress} from '../protocol/assistant-daily-card.js';
import type {DailyItem} from '../protocol/assistant-daily-types.js';
import {messageText} from './assistant-message-attention.js';
import type {TeamStore} from './team-store.js';

const normalized=(value:string)=>value.normalize('NFKC').trim().replace(/\s+/gu,' ').toLowerCase();
const sameName=(a:string,b:string)=>normalized(a)===normalized(b);

/** Only a recurring opening salutation in the owner's own, distinct messages is offered for confirmation. */
export function suggestedContactAddress(outgoing:ReadonlyArray<{id:string;text:unknown}>,name:string){
 const evidence=new Map<string,Set<string>>();
 const seen=new Set<string>();
 for(const message of outgoing){
  if(!message.id||seen.has(message.id))continue;
  seen.add(message.id);
  const text=messageText(message.text);
  const address=/^([\p{Script=Han}A-Za-z]{1,4}(?:哥|姐|总|老师|师傅|师兄|师姐)|[小老阿][\p{Script=Han}]|([\p{Script=Han}])\2)[，,]\s*\S/u.exec(text)?.[1];
  if(!address)continue;
  const examples=evidence.get(address)??new Set<string>();
  examples.add(text);
  evidence.set(address,examples);
 }
 if(evidence.size!==1)return;
 const [address,examples]=[...evidence][0]!;
 if(examples.size>=2&&!sameName(address,name))return address;
}

export function contactAddress(item:DailyItem):DailyReplyAddress|undefined{
 const target=item.replyTarget;
 const id=target?.kind==='organizer'?target.id:target?.kind==='direct'?target.peerId:undefined;
 if(!target||!id||!/^\w[\w.:-]{0,127}$/u.test(id))return;
 const key=createHash('sha256').update(JSON.stringify(['yzj',item.source.account,id])).digest('hex');
 return {key,account:item.source.account,name:target.name,revision:0,...(target.suggestedAddress?{suggestion:target.suggestedAddress}:{})};
}

type Preference={revision:number;nickname?:string};
const storageKey=(roomId:string,address:DailyReplyAddress)=>'assistant-contact-address:'+roomId+':'+address.key;

/** Project the current preference onto the original, unpersonalized offer. */
export function personalizedReply(store:TeamStore,roomId:string,reply:DailyQuickReply):DailyQuickReply{
 if(!reply.address)return reply;
 const preference=store.state<Preference>(storageKey(roomId,reply.address));
 if(!preference)return reply;
 const {key,account,name}=reply.address;
 const nickname=preference.nickname&&!sameName(preference.nickname,name)?preference.nickname:undefined;
 return {...reply,address:{key,account,name,revision:preference.revision,...(nickname?{nickname}:{})},
  choices:nickname?reply.choices.map(text=>nickname+'，'+text):reply.choices};
}

export function changeContactAddress(store:TeamStore,roomId:string,reply:DailyQuickReply,input:string,expectedRevision:number){
 const address=reply.address;
 if(!address)throw new KTeamError('daily_address_unavailable',409);
 if(/[\p{C}@]/u.test(input)||input.trim().length>32)throw new KTeamError('daily_address_invalid',400);
 const nickname=sameName(input,address.name)?undefined:input.trim()||undefined;
 return store.transaction(()=>{
  const key=storageKey(roomId,address),previous=store.state<Preference>(key);
  const revision=previous?.revision??0;
  if(revision!==expectedRevision)return {conflict:true,reply:personalizedReply(store,roomId,reply)};
  if(nickname!==previous?.nickname)store.setState(key,{nickname,revision:revision+1});
  return {conflict:false,reply:personalizedReply(store,roomId,reply)};
 });
}
