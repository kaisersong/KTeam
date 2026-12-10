import type {Upstreams} from '../adapters/upstream.js';
import {KTeamError} from '../errors.js';
import {sharedRuntime} from '../runtime/native.js';
import {ownerPage} from './room-reads.js';
import type {TeamStore} from './team-store.js';

const roomLimit=48;
const messageLimit=24;
const day=86400000;

export async function conversationReview(upstream:Upstreams,store:TeamStore,destination:string,until:number,signal:AbortSignal,
 approvals:(roomId:string)=>readonly {status:string;reason?:string;cancelledAt?:number;expiresAt?:number}[]=()=>[],
){
 const kind=(id:string)=>store.settings(id)?.kind;
 const readable=(id:string)=>id!==destination&&['group','direct'].includes(kind(id)??'')&&!store.state('deleted-conversation:'+id);
 const directory=(await upstream.listTeams()).rooms as {roomId:string;title:string;revision:number}[];
 const eligible=directory.filter(room=>readable(room.roomId));
 const selected=eligible.slice(0,roomLimit);
 const from=until-day;
 const core=await sharedRuntime();
 const scope=async(id:string)=>{
  signal.throwIfAborted();
  if(!readable(id))throw new KTeamError('routine_review_source_changed',409);
  const {room,members}=await upstream.membership(id);
  if((room as any).status!=='active'||!(members as any[]).some(member=>member.status==='active'&&member.subject?.kind==='user'&&member.subject.userId==='user.local'))
   throw new KTeamError('routine_review_source_changed',409);
  const agents=(members as any[]).filter(member=>member.status==='active'&&member.subject?.kind==='agent');
  return {
   revision:Number((room as any).revision),
   ...(kind(id)==='direct'&&agents.length===1?{runtimeKind:store.binding(agents[0].subject.logicalAgentId)?.kind}:{}),
  };
 };
 const routines=store.operationsWithPrefix('routine:').filter(row=>!row.deletedAt);
 const groups=[];
 let unavailable=0;
 for(let offset=0;offset<selected.length;offset+=6){
  signal.throwIfAborted();
  const batch=await Promise.allSettled(selected.slice(offset,offset+6).map(async room=>{
   const {revision,runtimeKind}=await scope(room.roomId);
   const page=await ownerPage(upstream,room.roomId,{tail:true,limit:messageLimit});
   if((await scope(room.roomId)).revision!==revision)throw new KTeamError('routine_review_source_changed',409);
   const deliveries=new Map<string,{botId:string;originId:string;trigger:string}>();
   for(const job of store.jobs(room.roomId)){
    for(const result of job.results??[]){
     deliveries.set(result.messageId,{botId:result.botId,originId:job.originId,trigger:job.trigger??'user-message'});
    }
   }
   const messages=(page.messages as any[]).flatMap(message=>{
    const timestamp=Date.parse(message.createdAt),sender=message.sender;
    if(!(timestamp>=from&&timestamp<=until)||!['user','agent'].includes(sender?.kind)||
     ['aimp_event','bot_introduction'].includes(message.sourceRef?.kind))return [];
    const text=String(message.text??'');
    if(!text.trim())return [];
    const delivery=sender.kind==='agent'?deliveries.get(message.messageId):undefined;
    const dispatch=delivery?.botId===sender.logicalAgentId&&delivery
     ?{originId:delivery.originId,trigger:delivery.trigger}:undefined;
    return [{id:message.messageId,dispatch,at:message.createdAt,sender:sender.kind==='user'?'user':sender.logicalAgentId,
     replyTo:message.replyToMessageId,text:core.redactSecrets(text.slice(0,600)).text,truncated:text.length>600}];
   });
   const configuredRoutines=routines.filter(row=>row.roomId===room.roomId);
   const runtimeSnapshot={
    ...(runtimeKind?{runtimeKind}:{}),
    enabledRoutineCount:configuredRoutines.filter(row=>row.enabled&&row.nextAt!==null).length,
    terminalApprovals:approvals(room.roomId).filter(row=>['expired','cancelled'].includes(row.status)).slice(0,5).map(row=>({
     status:row.status,reason:row.reason?core.redactSecrets(row.reason.slice(0,160)).text:undefined,at:row.cancelledAt??row.expiresAt,
    })),
   };
   return {id:room.roomId,runtimeSnapshot,title:core.redactSecrets(String(room.title).slice(0,100)).text,revision,
    partial:!!page.hasMoreBefore&&((page.messages as any[]).every(message=>Date.parse(message.createdAt)>from)),messages};
  }));
  for(const result of batch){if(result.status==='fulfilled')groups.push(result.value);else unavailable++;}
 }
 signal.throwIfAborted();
 const rooms:typeof groups=[];
 let bytes=0,omitted=eligible.length-selected.length;
 for(const room of groups){
  const {revision,...view}=room;
  const size=Buffer.byteLength(JSON.stringify(view));
  if(bytes+size>96*1024){omitted++;continue;}
  rooms.push(room);
  bytes+=size;
 }
 return {
  evidence:{from:new Date(from).toISOString(),until:new Date(until).toISOString(),runtimeObservedAt:new Date().toISOString(),roomCounts:{eligible:eligible.length,scanned:rooms.length,withMessages:rooms.filter(room=>room.messages.length>0).length,
    partial:rooms.filter(room=>room.partial).length,unavailable,omitted},
   messageCounts:{included:rooms.reduce((count,room)=>count+room.messages.length,0),
    truncated:rooms.reduce((count,room)=>count+room.messages.filter(message=>message.truncated).length,0)},
   rooms:rooms.map(({revision,...view})=>view)},
  assertCurrent:async()=>{
   for(let offset=0;offset<rooms.length;offset+=6){
    await Promise.all(rooms.slice(offset,offset+6).filter(room=>room.messages.length).map(async room=>{
     if((await scope(room.id)).revision!==room.revision)throw new KTeamError('routine_review_source_changed',409);
    }));
   }
  },
 };
}
