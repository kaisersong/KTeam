import {row,string,list,wecomList,unwrap,timestamp,wecomTime,event} from './enterprise-read.js';
import {createHash} from 'node:crypto';
import {sharedRuntime} from '../runtime/native.js';
import {directMessageItems,messageAttention} from './assistant-message-attention.js';
import {KTeamError} from '../errors.js';
import {dailySource,type DailyItem,type DailySource} from '../protocol/assistant-daily.js';
import {dailyEnterpriseLabels,dailyEnterpriseProviders,isDailyDirectChats,recentDirectChatsId,recentGroupsLimit,type DailyEnterpriseProvider} from '../protocol/assistant-daily-types.js';
import {calendarWindow} from '../runtime/calendar.js';
import {nextRoutineAt} from '../protocol/routine-calendar.js';
import type {EnterpriseConnectors} from './enterprise-connectors.js';
import type {DailySourceScan} from './assistant-daily-sources.js';

type Row=Record<string,unknown>;
type Identity={account:string;revision:string;user:string};
type Event={id:string;title:string;start:number;end:number;busy:boolean};
type Group={id:string;lastAt:number;name:string};
const day=86400000;
const messageLimit=20;
const midnights={kind:'daily',time:'00:00',weekdays:[1,2,3,4,5,6,7]} as const;
const hash=(value:unknown)=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function dateRange(now:number,timeZone:string){
 const everyDay={...midnights,weekdays:[...midnights.weekdays]};
 const startGuess=nextRoutineAt(everyDay,timeZone,now-2*day);
 let start=startGuess??now;
 let end=nextRoutineAt(everyDay,timeZone,start);
 while(end!==null&&end<=now){start=end;end=nextRoutineAt(everyDay,timeZone,start);}
 return {start:Math.min(start,now),end:end??now+day};
}
export class AssistantDailyEnterprise {
 constructor(private readonly connector:Pick<EnterpriseConnectors,'dailyEnterpriseIdentity'|'dailyEnterpriseRead'>){}
 private async identity(provider:DailyEnterpriseProvider,signal?:AbortSignal):Promise<Identity|undefined>{
  const status=await this.connector.dailyEnterpriseIdentity(provider,signal);
  if(!status?.openId||!status.connectedAt)return;
  const account=hash([provider,status.orgId??null,status.identityType,status.openId]);
  return {account,revision:hash([account,status.connectedAt]),user:status.openId};
 }
 async catalog(signal?:AbortSignal){
  const accounts=await Promise.allSettled(dailyEnterpriseProviders.map(provider=>this.identity(provider,signal)));
  return accounts.flatMap((result,index)=>{
   if(result.status!=='fulfilled'||!result.value)return [];
   const provider=dailyEnterpriseProviders[index]!;
   const {account,revision}=result.value;
   return [
    dailySource.parse({kind:'enterprise-message',id:'recent-groups-30',label:dailyEnterpriseLabels[provider]+' · 最近 30 个群 · 每 15 分钟',account,revision,provider}),
    ...(provider==='feishu'?[dailySource.parse({kind:'enterprise-message',id:recentDirectChatsId,label:'飞书 · 最近 30 个单聊 · 每 15 分钟',account,revision,provider})]:[]),
    dailySource.parse({kind:'enterprise-calendar',id:'calendar',label:dailyEnterpriseLabels[provider]+' · 日程和会议',account,revision,provider}),
   ];
  });
 }
 async current(source:DailySource,signal?:AbortSignal){
  const identity=source.provider&&await this.identity(source.provider,signal);
  return !!identity&&identity.account===source.account&&identity.revision===source.revision;
 }
 private async read(provider:DailyEnterpriseProvider,args:readonly string[],signal:AbortSignal){
  return unwrap(await this.connector.dailyEnterpriseRead(provider,args,signal),provider);
 }
 private async conversations(provider:DailyEnterpriseProvider,now:number,signal:AbortSignal,direct:boolean):Promise<Group[]>{
  let response:unknown,entries:Row[];
  if(provider==='feishu'){
   response=await this.read(provider,['im','+chat-list','--as','user','--sort','active_time',
    ...(direct?['--types','p2p']:[]),'--page-size',String(recentGroupsLimit),'--format','json'],signal);
   entries=list(response,'chats');
  }else if(provider==='dingtalk'){
   response=await this.read(provider,['chat','+chat-list','--types','group','--limit','100','--format','json'],signal);
   entries=list(response,'chats','conversations');
  }else{
   entries=[];
   let cursor:string|undefined;
   for(let page=0;page<3&&entries.length<recentGroupsLimit;page++){
    const data=await this.read(provider,['chat','groups','list','--json',JSON.stringify({
     begin_time:wecomTime(now-day),end_time:wecomTime(now),cursor,
    })],signal);
    entries.push(...wecomList(data,'chats'));
    const next=string(row(data).next_cursor);
    if(row(data).has_more!==true||!next||next===cursor)break;
    cursor=next;
   }
  }
  const groups=new Map<string,Group>();
  for(const entry of entries){
   const id=string(entry.chat_id??entry.openConversationId??entry.group_id);
   const isDirect=entry.chat_mode==='p2p'||entry.conversationType==='direct';
   if(!/^[A-Za-z0-9_+/=:@.-]{1,256}$/.test(id)||id.startsWith('-')||isDirect!==direct||entry.chat_status==='dissolved'||entry.chat_status==='dissolved_save')continue;
   groups.set(id,{id,name:string(entry.name??entry.chat_name??entry.group_name),lastAt:timestamp(entry.lastMsgCreateAt??entry.last_msg_time)});
  }
  const lastActivity=(group:Group)=>Number.isFinite(group.lastAt)?group.lastAt:0;
  return [...groups.values()].sort((a,b)=>lastActivity(b)-lastActivity(a)).slice(0,recentGroupsLimit);
 }
 private async messages(provider:DailyEnterpriseProvider,groupId:string,from:number,now:number,signal:AbortSignal){
  const start=new Date(from).toISOString(),end=new Date(now).toISOString();
  if(provider==='feishu')return list(await this.read(provider,['im','+chat-messages-list','--as','user','--chat-id',groupId,
   '--start',start,'--end',end,'--order','desc','--page-size',String(messageLimit),'--no-reactions','--format','json'],signal),'messages');
  if(provider==='dingtalk')return list(await this.read(provider,['chat','+chat-messages','--group',groupId,
   '--start',start,'--end',end,'--order','desc','--limit',String(messageLimit),'--no-reactions','--format','json'],signal),'messages');
  return wecomList(await this.read(provider,['chat','messages','list','--json',JSON.stringify({
   chat_id:groupId,begin_time:wecomTime(from),end_time:wecomTime(now),
  })],signal),'messages');
 }
 private async recentChats(source:DailySource,provider:DailyEnterpriseProvider,user:string,from:number,now:number,signal:AbortSignal):Promise<DailySourceScan>{
  const core=await sharedRuntime();
  const direct=isDailyDirectChats(source);
  if(direct&&provider!=='feishu')throw new KTeamError('daily_source_unavailable',503);
  const targets=await this.conversations(provider,now,signal,direct);
  const cut=Math.max(from,now-day);
  const items:DailyItem[]=[];
  let checked=0;
  const due=targets.filter(group=>!Number.isFinite(group.lastAt)||group.lastAt>=cut);
  for(let index=0;index<due.length;index+=4){
   signal.throwIfAborted();
   const results=await Promise.allSettled(due.slice(index,index+4).map(async group=>{
    const entries=await this.messages(provider,group.id,cut,now,signal);
    let sequenceIntact=true;
    const messages=entries.flatMap(entry=>{
     const stamp=timestamp(entry.create_time??entry.createTime??entry.send_time??entry.msg_time);
     const sender=string(row(entry.sender).id??entry.senderId??entry.sender_id??entry.userid);
     const own=sender===user||entry.is_self===true;
     if(!Number.isFinite(stamp)||!sender){sequenceIntact=false;return [];}
     if(stamp<cut||stamp>now||!direct&&own)return [];
     const id=string(entry.message_id??entry.messageId??entry.msg_id)||
      (provider==='wecom'?hash([sender,stamp,entry.msg_type,string(row(entry.text).content)]):'');
     if(!id){sequenceIntact=false;return [];}
     const mentions=Array.isArray(entry.mentions)?entry.mentions:[];
     const urgent=mentions.some(mention=>string(row(row(mention).id).open_id??row(mention).id)===user);
     const content=provider==='feishu'?row(entry.body).content:entry.text??entry.content;
     const senderName=string(row(entry.sender).name??entry.sender_name);
     return [{id,stamp,urgent,content,own,author:sender,senderName,replyTo:string(entry.parent_id),mentionPresent:mentions.length>0}];
    }).sort((a,b)=>b.stamp-a.stamp).slice(0,messageLimit);
    if(direct){
     const contact=group.name||messages.find(message=>!message.own&&message.senderName)?.senderName||'飞书单聊';
     return directMessageItems(messages,contact,source,id=>hash([source.account,group.id,id]),text=>core.redactSecrets(text).text,sequenceIntact);
    }
    const latest=messages[0];
    if(!latest)return;
    const actionable=messages.flatMap(message=>{
     const attention=messageAttention({content:message.content,group:group.name||dailyEnterpriseLabels[provider]+'群聊',
      stamp:message.stamp,addressed:message.urgent,mentionPresent:message.mentionPresent},text=>core.redactSecrets(text).text);
     return attention?[{attention,id:message.id}]:[];
    })[0];
    return [{
     id:hash([source.account,group.id,latest.id]),source,title:actionable?.attention.group??'一个近期群有消息待查看',
     detail:actionable?.attention.text??'本次可见 '+messages.length+' 条群消息。',observedAt:latest.stamp,
     messageAttention:actionable?.attention,urgent:messages.some(message=>message.urgent),
    }];
   }));
   signal.throwIfAborted();
   for(const result of results)if(result.status==='fulfilled'){
    checked++;
    if(result.value)items.push(...result.value);
   }
   if(!checked)break;
  }
  if(due.length&&!checked)throw new KTeamError('daily_source_unavailable',503);
  // Bounded history always represents a subset of the provider's available data.
  return {items,partial:true};
 }
 private async calendar(source:DailySource,provider:DailyEnterpriseProvider,now:number,timeZone:string,signal:AbortSignal,calendarDate?:string):Promise<DailySourceScan>{
  const today=calendarWindow(new Date(now),timeZone).today;
  const current=dateRange(now,timeZone);
  const shift=calendarDate?Date.parse(calendarDate)-Date.parse(today):0;
  const {start,end}=shift?dateRange((current.start+current.end)/2+shift,timeZone):current;
  const args=['--start',new Date(start).toISOString(),'--end',new Date(end-1).toISOString(),'--format','json'];
  let entries:Row[],partial=false;
  if(provider==='feishu'){
   entries=list(await this.read(provider,['calendar','+agenda','--as','user',...args],signal),'items');
  }else if(provider==='dingtalk'){
   const data=await this.read(provider,['calendar','event','list',...args],signal);
   entries=list(data,'events','items','eventList');
   partial=!!(row(data).hasMore||row(data).nextCursor);
  }else{
   const range={begin_time:wecomTime(start),end_time:wecomTime(end-1000)};
   const [schedule,meeting]=await Promise.allSettled([
    this.read(provider,['calendar','schedules','list','--json',JSON.stringify(range)],signal).then(data=>wecomList(data,'schedule_list')),
    this.read(provider,['meeting','list','--json',JSON.stringify({...range,limit:30})],signal).then(data=>({rows:[...wecomList(data,'created_meetings'),...wecomList(data,'attended_meetings')],partial:row(data).has_more===true})),
   ]);
   signal.throwIfAborted();
   if(schedule.status==='rejected'&&meeting.status==='rejected')throw new KTeamError('daily_source_unavailable',503);
   entries=[...(schedule.status==='fulfilled'?schedule.value:[]),...(meeting.status==='fulfilled'?meeting.value.rows:[])];
   partial=schedule.status==='rejected'||meeting.status==='rejected'||meeting.value.partial;
  }
  const appointments=new Map<string,Event>();
  for(const entry of entries)try{
   const appointment=event(entry);
   if(appointment&&appointment.end>=now&&appointment.start<end)
    appointments.set(JSON.stringify([appointment.title,appointment.start,appointment.end]),appointment);
  }catch{partial=true;}
  const events=[...appointments.values()].sort((a,b)=>a.start-b.start);
  const formatter=new Intl.DateTimeFormat('zh-CN',{timeZone,month:'numeric',day:'numeric',hour:'2-digit',minute:'2-digit'});
  return {partial,items:events.map(appointment=>{
   const conflicts=appointment.busy?events.filter(other=>other!==appointment&&other.busy&&other.start<appointment.end&&appointment.start<other.end):[];
   return {
    id:hash([source.account,appointment.id,appointment.start]),source,title:appointment.title,observedAt:now,deadline:appointment.start,calendarEnd:appointment.end,calendarBusy:appointment.busy,
    detail:formatter.formatRange(appointment.start,appointment.end)+(conflicts.length?' · 冲突 '+conflicts.map(other=>other.title).join('、'):''),
    urgent:conflicts.length>0&&appointment.start<=now+2*3600000,
   };
  })};
 }
 async scan(source:DailySource,from:number,now:number,timeZone:string,signal:AbortSignal,calendarDate?:string){
  const provider=source.provider;
  const identity=provider&&await this.identity(provider,signal);
  if(!provider||!identity||identity.account!==source.account||identity.revision!==source.revision)
   throw new KTeamError('daily_source_changed',409);
  return source.kind==='enterprise-message'?this.recentChats(source,provider,identity.user,from,now,signal):this.calendar(source,provider,now,timeZone,signal,calendarDate);
 }
}
