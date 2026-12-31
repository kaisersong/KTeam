import {createHash} from 'node:crypto';
import type {PublishedDailyReply} from './assistant-daily-replies.js';
import {KTeamError} from '../errors.js';
import type {DailyQuickReply,DailyReplyAddress} from '../protocol/assistant-daily-card.js';
import type {DailyItem} from '../protocol/assistant-daily-types.js';
import {messageText} from './assistant-message-attention.js';
import type {TeamStore} from './team-store.js';

const normalized=(value:string)=>value.normalize('NFKC').trim().replace(/\s+/gu,' ').toLowerCase();
const sameName=(a:string,b:string)=>normalized(a)===normalized(b);

// Accept an opening vocative only. Phrases later in the message can name a third person.
export function openingContactAddress(text:string,name:string,editedSalutation?:string){
 const start=text.trimStart();
 const greeting=/^([\p{Script=Han}A-Za-z]{1,8})[，,\s]*(?:你好|您好)[，,！!。\s]/u.exec(start)?.[1];
 const prefix=greeting??/^([^，,、：:\s]{1,32})(?:[，,、：:]\s*|\s+)\S/u.exec(start)?.[1];
 if(!prefix||/[\p{C}@]/u.test(prefix))return;
 if(sameName(prefix,name))return prefix;
 // Laughter, acknowledgements and requests also routinely precede a comma in Chinese.
 if(/^(?:请|麻烦|转告|我|谢谢|问问|好的|大家|各位)/u.test(prefix)||
    /^([哈呵嘿嘻嗯啊哦噢呃哎唉哼呀哇对行是好看等想问慢刚谢])\1$/u.test(prefix)||
    /^(?:小结|小组|小心|小事|小问题|老实|汇总|总总)$/u.test(prefix))return;
 if(greeting)return prefix;
 // An exact substitution in the salutation slot is strong evidence even for an unfamiliar nickname.
 if(prefix===editedSalutation&&/^[\p{L}\p{N}·-]{1,32}$/u.test(prefix)&&
    !/^(?:收到|可以|明白|了解|知道了|行|行了|好|好吧|没问题|对了|另外|辛苦了|明天|今天|先这样)$/u.test(prefix))return prefix;
 // A two-character given name is common in direct conversation, including after a compound surname.
 if(/^[\p{Script=Han}]{2}$/u.test(prefix)&&/^[\p{Script=Han}]{3,4}$/u.test(name)&&name.endsWith(prefix)&&
    !/^(?:今天|明天|后天|昨天|周末|现在|收到|可以|好的)$/u.test(prefix))return prefix;
 if(/^(?:[\p{Script=Han}A-Za-z]{1,3}(?:哥|姐|总|老师|师傅|师兄|师姐)|[小老阿][\p{Script=Han}]|([\p{Script=Han}])\1)$/u.test(prefix))return prefix;
}

export const peerKey=(account:string,id:string)=>createHash('sha256').update(JSON.stringify(['yzj',account,id])).digest('hex');

/** An authenticated reply, a name-based salutation, or independent outgoing examples can establish a preference. */
export function suggestedContactAddress(outgoing:ReadonlyArray<{id:string;text:unknown;toPeer?:boolean}>,name:string){
 const evidence=new Map<string,Set<string>>();
 const seen=new Set<string>();
 let corroborated=false;
 for(const message of outgoing){
  if(!message.id||seen.has(message.id))continue;
  seen.add(message.id);
  const text=messageText(message.text);
  const address=openingContactAddress(text,name);
  if(!address)continue;
  const stem=address.replace(/(?:老师|师傅|师兄|师姐|哥|姐|总)$/u,'').replace(/^[小老阿]/u,'');
  if(message.toPeer||stem&&name.includes(stem))corroborated=true;
  const examples=evidence.get(address)??new Set<string>();
  examples.add(text);
  evidence.set(address,examples);
 }
 if(evidence.size!==1)return;
 const [address,examples]=[...evidence][0]!;
 if((corroborated||examples.size>=2)&&!sameName(address,name))return address;
}

export function contactAddress(item:DailyItem):DailyReplyAddress|undefined{
 const target=item.replyTarget;
 const id=target?.kind==='organizer'?target.id:target?.kind==='direct'?target.peerId:undefined;
 if(!target||!id||!/^\w[\w.:-]{0,127}$/u.test(id))return;
 const key=peerKey(item.source.account,id);
 return {key,account:item.source.account,name:target.name,revision:0,...(target.suggestedAddress?{suggestion:target.suggestedAddress}:{})};
}

type Preference={revision:number;nickname?:string};
const storageKey=(roomId:string,key:string)=>'assistant-contact-address:'+roomId+':'+key;

export function rememberObservedAddress(store:TeamStore,roomId:string,account:string,peerId:string,nickname:string){
 if(/^\w[\w.:-]{0,127}$/u.test(peerId))
  store.stateOnce(storageKey(roomId,peerKey(account,peerId)),{nickname,revision:1});
}

/** Project the current preference onto the original, unpersonalized offer. */
export function personalizedReply(store:TeamStore,roomId:string,{direct:_routing,...reply}:PublishedDailyReply):DailyQuickReply{
 if(!reply.address)return reply;
 const preference=store.state<Preference>(storageKey(roomId,reply.address.key));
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
  const key=storageKey(roomId,address.key),previous=store.state<Preference>(key);
  const revision=previous?.revision??0;
  if(revision!==expectedRevision)return {conflict:true,reply:personalizedReply(store,roomId,reply)};
  if(nickname!==previous?.nickname)store.setState(key,{nickname,revision:revision+1});
  return {conflict:false,reply:personalizedReply(store,roomId,reply)};
 });
}
