import {useCallback,useEffect,useRef,useState} from 'react';
import {
 emptyGroupActivity,groupMessageImpulses,groupWorkActivity,recentActivity,
 type GroupActivity,type GroupWork,
} from '../../../src/protocol/group-activity';
import type {Message} from './api';
import type {PeerExchange} from '../../../src/service/peer-exchanges';

import {PeerActivityReader,schedule,type ScheduledImpulse,type GestureImpulse} from './group-activity-events';

export type ActivityFrame=Omit<GroupActivity,'impulses'>&{roomId?:string;generation?:number;foreground?:boolean;impulses:ScheduledImpulse[]};
type AcceptedUpdate={
 roomId:string;generation:number;members:string[];after:number;work?:GroupWork;messages:Message[];
 reset:boolean;history:boolean;sentTail?:boolean;workFailed:boolean;startedAt:number;focusEpoch:number;
};
const emptyFrame:ActivityFrame={...emptyGroupActivity,impulses:[]};
const sameMembers=(a:readonly string[],b:readonly string[])=>a.length===b.length&&a.every((id,i)=>id===b[i]);
const canPlay=()=>document.visibilityState==='visible'&&document.hasFocus();
// Keep the room identity in the app shell. Only the header subscribes to its changing cues.
export function activityFeed(initial:ActivityFrame){
 let frame=initial;
 const listeners=new Set<()=>void>();
 return {
  roomId:initial.roomId,generation:initial.generation,
  getSnapshot:()=>frame,
  subscribe(listener:()=>void){
   listeners.add(listener);
   return ()=>listeners.delete(listener);
  },
  publish(next:ActivityFrame){
   if(frame.roomId!==next.roomId||frame.generation!==next.generation)return;
   if(frame.ready===next.ready&&frame.complete===next.complete&&frame.foreground===next.foreground&&
      sameMembers(frame.members,next.members)&&frame.impulses===next.impulses&&frame.work.size===next.work.size&&
      [...next.work].every(([id,activity])=>{
       const prior=frame.work.get(id);
       return prior?.kind===activity.kind&&prior.until===activity.until;
      }))return;
   frame=next;
   for(const listener of listeners)listener();
  },
 };
}

export function useGroupActivity(){
 const [frame,setFrame]=useState(()=>activityFeed(emptyFrame));
 const source=useRef(frame),epoch=useRef(0),synced=useRef(false);
 const [peerReader]=useState(()=>new PeerActivityReader());
 const lastWorkRead=useRef(0);
 const seen=useRef(new Set<string>()),seenReceipts=useRef(new Set<string>());
 const publish=useCallback((next:ActivityFrame)=>{
  if(source.current.roomId!==next.roomId||source.current.generation!==next.generation){
   source.current=activityFeed(next);
   setFrame(source.current);
  }else source.current.publish(next);
 },[]);
 const suspend=useCallback(()=>{
  epoch.current++;
  synced.current=false;
  peerReader.reset();
  const foreground=canPlay(),prior=source.current.getSnapshot();
  if(prior.foreground!==foreground||prior.impulses.length)publish({...prior,foreground,impulses:[]});
 },[publish,peerReader]);
 useEffect(()=>{
  window.addEventListener('blur',suspend);
  window.addEventListener('focus',suspend);
  document.addEventListener('visibilitychange',suspend);
  return()=>{
   window.removeEventListener('blur',suspend);
   window.removeEventListener('focus',suspend);
   document.removeEventListener('visibilitychange',suspend);
  };
 },[suspend]);
 const fail=useCallback((roomId:string,generation:number,revoked=false)=>{
  const prior=source.current.getSnapshot();
  if(prior.roomId!==roomId||prior.generation!==generation)return;
  synced.current=false;
  peerReader.reset();
  publish({...emptyFrame,roomId,generation,members:revoked?[]:prior.members});
 },[publish,peerReader]);
 const update=useCallback((input:AcceptedUpdate)=>{
  const {roomId,generation,work,workFailed}=input;
  let prior=source.current.getSnapshot();
  if(prior.roomId!==roomId||prior.generation!==generation){
   peerReader.reset();
   prior=emptyFrame;
   synced.current=false;
   seen.current.clear();
   seenReceipts.current.clear();
  }
  const now=Date.now(),members=[...new Set(input.members)],memberIds=new Set(members);
  const stable=sameMembers(members,prior.members);
  if(!stable||input.reset||input.history||workFailed)peerReader.reset();
  const ready=!workFailed&&(work?true:prior.ready);
  const complete=ready&&(work?!work.activeLimited:prior.complete);
  const current=ready&&stable&&!input.history&&input.focusEpoch===epoch.current&&canPlay();
  // A complete tail read is already a baseline. A locally submitted message
  // within it can anchor replies committed after that message in the same read.
  const own=current&&synced.current&&(!input.reset||input.sentTail)?input.messages.slice().reverse().find(message=>
   message.roomId===roomId&&message.sender.kind==='user'&&message.sender.userId==='user.local'&&
   message.roomSequence>input.after&&recentActivity(Date.parse(message.createdAt??''),now)):undefined;
  const live=current&&synced.current&&(!input.reset||!!own);
  const activity=workFailed?emptyFrame.work:work?groupWorkActivity(roomId,memberIds,work,now):prior.work;
  const after=input.reset&&own?own.roomSequence:input.after;
  const replacements:GestureImpulse[]=groupMessageImpulses(roomId,memberIds,input.messages,after,now,seen.current,live);
  if(own&&!replacements.length)replacements.push({kind:'wake',at:Date.parse(own.createdAt!),id:'wake/'+own.messageId,bots:[]});
  const eligible=live?prior.impulses.filter(event=>event.bots.every(id=>memberIds.has(id)&&activity.get(id)?.kind!=='attention')):emptyFrame.impulses;
  const queue=eligible.length===prior.impulses.length?prior.impulses:eligible;
  if(work&&!input.reset){
   for(const [id,value] of activity){
    const receipt=value.receipt;
    if(!receipt||seenReceipts.current.has(receipt.id))continue;
    if(seenReceipts.current.size>=256)seenReceipts.current.delete(seenReceipts.current.values().next().value!);
    seenReceipts.current.add(receipt.id);
    if(live&&!replacements.length&&recentActivity(receipt.at,now)&&
       (prior.work.get(id)?.until!==undefined||receipt.at>=(lastWorkRead.current||input.startedAt)))
     replacements.push({...receipt,kind:'done',bots:[id]});
   }
  }
  if(work||!current)lastWorkRead.current=work?input.startedAt:0;
  synced.current=ready&&!input.history&&input.focusEpoch===epoch.current&&canPlay();
  publish({roomId,generation,members:stable?prior.members:members,work:activity,complete,ready,foreground:canPlay(),impulses:schedule(queue,replacements.filter(e=>e.bots.every(id=>activity.get(id)?.kind!=='attention')),now)});
  return live;
 },[publish,peerReader]);
 const peers=useCallback((roomId:string,generation:number,readEpoch:number,observedSince:number,live:boolean,
  origins:ReadonlySet<string>,next:ReadonlyMap<string,PeerExchange>)=>{
  const prior=source.current.getSnapshot();
  if(prior.roomId!==roomId||prior.generation!==generation)return;
  const retained=prior.impulses.filter(event=>peerReader.retains(event,next));
  const queue=retained.length===prior.impulses.length?prior.impulses:retained;
  const now=Date.now();
  const events=readEpoch===epoch.current?peerReader.read(origins,next,new Set(prior.members),observedSince,now,
   live&&prior.ready&&synced.current&&canPlay()).filter(event=>event.bots.every(id=>prior.work.get(id)?.kind!=='attention')):[];
  if(queue!==prior.impulses||events.length)publish({...prior,impulses:schedule(queue,events,now)});
 },[publish,peerReader]);
 return {frame,epoch,update,fail,peers,suspend};
}
