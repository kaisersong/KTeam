import {memo,useEffect,useReducer,type CSSProperties} from 'react';
import {activityCues,activityForBot,type ActivityCue} from '../../../src/protocol/group-activity';
import type {Bot} from './api';
import {Avatar} from './avatar';
import type {ActivityFrame} from './use-group-activity';
import './group-activity.css';

function connectionFor(bot:Bot|undefined,connected:boolean){
 if(!connected)return 'unknown';
 const external=bot?.connection;
 if(external){
  if(external.status==='connected'&&external.receiving===true)return 'online';
  if(['connected','revoked','expired','disconnected'].includes(external.status))return 'offline';
  return 'unknown';
 }
 return bot?.binding?.kind==='local-native'?'online':'unknown';
}

export const GroupActivityStage=memo(function GroupActivityStage({frame,bots,connected}:{
 frame:ActivityFrame;bots:Bot[];connected:boolean;
}){
 const [,draw]=useReducer((value:number)=>value+1,0);
 const now=Date.now();
 const members=frame.members.slice(0,5).map(id=>{
  const bot=bots.find(candidate=>candidate.id===id),connection=connectionFor(bot,connected);
  const kind=connected?activityForBot(frame,id,connection,now):'unknown';
  return {id,bot,kind};
 });
 const impulse=connected&&frame.foreground?frame.impulses.find(event=>event.start<=now&&now<event.end&&
  event.bots.every(id=>members.some(member=>member.id===id&&member.kind!=='attention'&&member.kind!=='offline'))):undefined;
 const first=impulse?members.findIndex(member=>member.id===impulse.bots[0]):-1;
 const second=impulse?.kind==='peer'?members.findIndex(member=>member.id===impulse.bots[1]):-1;
 const near=impulse?.kind==='group'?(first>0?first-1:first+1):-1;
 const peerTrack=first>=0&&second>=0?{
  gridColumn:(Math.min(first,second)+1)+' / '+(Math.max(first,second)+2),
  gridRow:1,
 } satisfies CSSProperties:undefined;
 const late=first>=3||second>=3;
 let movingWork=0;

 // A single alarm expires visible activity or advances the short event queue.
 const deadlines=connected&&frame.foreground?[...members.map(member=>frame.work.get(member.id)?.until),
  ...frame.impulses.flatMap(event=>[event.start,event.end])]:[];
 const next=deadlines.reduce<number>((at,candidate)=>candidate!==undefined&&candidate>now?Math.min(at,candidate):at,Infinity);
 useEffect(()=>{
  if(!Number.isFinite(next)||document.visibilityState!=='visible')return;
  const timer=window.setTimeout(draw,Math.max(0,next-Date.now()));
  return()=>window.clearTimeout(timer);
 },[next]);

 if(!members.length)return null;
 return <div className="group-activity" role="group" aria-label="群成员动态">
  <div className="group-activity-rail" data-late-impulse={late||undefined}>
   {members.map(({id,bot,kind},index)=>{
    const cue=activityCues[kind],inPeer=!!peerTrack&&(index===first||index===second);
    const turns=inPeer||index===near;
    const override:ActivityCue|undefined=impulse&&index===first&&impulse.kind!=='peer'?impulse.kind:inPeer?'peer':undefined;
    const status=override?activityCues[override]:cue;
    const pose=turns?((inPeer?(index===first?second:first):first)>index?'right34':'left34'):status.pose;
    const label=(bot?.name.replace(/ · KTeam .+$/,'')??'群成员')+'，'+status.label;
    const moved=frame.foreground&&(impulse?(index===first||turns):
     !!frame.work.get(id)?.until&&kind!=='attention'&&kind!=='busy'&&movingWork++<2);
    const moving=moved&&kind!=='attention'&&kind!=='offline';
    return <div className="group-activity-actor" key={id} role="img" aria-label={label} title={label}
     data-kind={kind} data-override={override} style={{gridColumn:index+1}}>
     <span className="group-activity-sign" aria-hidden="true">{cue.symbol}</span>
     <span className="group-activity-face" aria-hidden="true" data-moving={moving||undefined} key={moving?(impulse?.id??kind):'face'}>
      <Avatar {...bot} name={bot?.name??'群成员'} id={id} pose={pose}/>
     </span>
     {override&&override!=='peer'&&<span key={impulse?.id} className="group-activity-pop" data-effect={override} aria-hidden="true">{status.symbol}</span>}
     {inPeer&&<span className="group-activity-peer-compact" aria-hidden="true">{activityCues.peer.symbol}</span>}
    </div>;
   })}
   {peerTrack&&<span className="group-activity-peer" style={peerTrack} aria-hidden="true">
    <span>{activityCues.peer.symbol}</span>
   </span>}
   {frame.members.length>5&&<span className="group-activity-more group-activity-wide" title={`另有 ${frame.members.length-5} 位群成员`}>+{frame.members.length-5}</span>}
   {frame.members.length>3&&<span className="group-activity-more group-activity-narrow" title={`另有 ${frame.members.length-3} 位群成员`}>+{frame.members.length-3}</span>}
  </div>
 </div>;
});
