import {memo,useEffect,useLayoutEffect,useMemo,useReducer,useRef,useState,useSyncExternalStore,type CSSProperties} from 'react';
import {activityCues,activityForBot,type ActivityCue} from '../../../src/protocol/group-activity';
import {Mail} from 'lucide-react';
import {botAvatarSource,botFamily} from '../../../src/bot-appearance';
import type {Bot} from './api';
import {Avatar} from './avatar';
import type {activityFeed} from './use-group-activity';
import './group-activity.css';

function connectionFor(bot:Bot|undefined,models:readonly {id:string}[],connected:boolean):'online'|'offline'|'unknown'{
 if(!connected)return 'unknown';
 const external=bot?.connection;
 if(external){
  if(external.status==='connected'&&external.receiving===true)return 'online';
  if(['connected','revoked','expired','disconnected'].includes(external.status))return 'offline';
  return 'unknown';
 }
 const binding=bot?.binding;
 if(binding?.kind==='local-native'||binding?.kind==='xiaok-hosted'&&models.some(model=>model.id===binding.modelId))
  return 'online';
 return 'unknown';
}

type Gesture=ActivityCue|'listen'|'wake';
const unavailable=(kind:ActivityCue)=>kind==='offline'||kind==='attention'||kind==='unknown';
const working=(kind:ActivityCue)=>kind!=='idle'&&!unavailable(kind);

const Actor=memo(function Actor({id,bot,index,kind,gesture,direction,eventId,handoff,underPath}:{
 id:string;bot?:Bot;index:number;kind:ActivityCue;gesture?:Gesture;direction:number;eventId?:string;handoff?:string;underPath:boolean;
}){
 const override=gesture==='group'||gesture==='peer'||gesture==='done'?gesture:undefined;
 const listening=gesture==='listen'||gesture==='wake',cue=activityCues[override??kind];
 const turning=direction!==0&&(listening||override==='peer'||override==='group');
 const pose=turning?(direction>0?'right34':'left34'):cue.pose;
 const asleep=kind==='idle'&&!override&&!listening;
 const name=bot?.name??'群成员',label=name.replace(/ · KTeam .+$/,'')+'，'+(handoff??cue.label);
 const task=!!gesture&&!override&&!listening;
 const identity={name,id,description:bot?.description,isAssistant:bot?.isAssistant};
 const family=botFamily(identity);
 return <div className="group-activity-actor" role="img" aria-label={label} title={label}
  data-kind={kind} data-override={override} data-gesture={gesture} data-task={task||undefined} data-under-path={underPath||undefined}
  style={{gridColumn:index+1,'--index':index,'--direction':direction} as CSSProperties}>
  <span key={eventId??'base'} className="group-activity-body" aria-hidden="true">
   {!listening&&override!=='group'&&override!=='peer'&&<span className={override?'group-activity-pop':'group-activity-sign'}>{cue.symbol}</span>}
   <span className="group-activity-face">
    <Avatar {...identity} pose={pose}/>
    {/* Load both turns with the visible cast so a new listener never flashes blank. */}
    <img className="group-activity-step out" src={botAvatarSource(family,{angle:direction>0?'right34':'left34'})} draggable={false} alt=""/>
    <img className="group-activity-step back" src={botAvatarSource(family,{angle:direction>0?'left34':'right34'})} draggable={false} alt=""/>
    {asleep&&<span className="group-activity-lids"/>}
   </span>
  </span>
 </div>;
});

type ActorInfo={id:string;bot?:Bot;kind:ActivityCue};
// Keep member order. Temporarily lend an idle slot to the speaker or the two
// endpoints of an exchange that otherwise would be hidden behind the count.
export function visibleActors(all:ActorInfo[],limit:number,participants:readonly string[]){
 if(all.length<=limit)return all;
 const active=new Set(participants);
 for(const row of all)if(active.size<limit&&(working(row.kind)||row.kind==='attention'))active.add(row.id);
 for(const row of all)if(active.size<limit)active.add(row.id);
 return all.filter(row=>active.has(row.id));
}

const handoffLabels={
 request:['发出交接请求','收到交接请求'],result:['发回交接结果','收到交接结果'],
 consult:['发出单独消息','收到单独消息'],reply:['发回单独回复','收到单独回复'],
} as const;

export const GroupActivityStage=memo(function GroupActivityStage({frame:source,bots,configuredModels,connected}:{
 frame:ReturnType<typeof activityFeed>;bots:Bot[];configuredModels:readonly {id:string}[];connected:boolean;
}){
 const frame=useSyncExternalStore(source.subscribe,source.getSnapshot,source.getSnapshot);
 const [,draw]=useReducer((value:number)=>value+1,0);
 const rail=useRef<HTMLDivElement>(null);
 const [limit,setLimit]=useState(5);
 const hasMembers=frame.members.length>0;
 useLayoutEffect(()=>{
  const element=rail.current;
  if(!element)return;
  const resize=(width:number)=>setLimit(width<68?2:width<213?3:5);
  resize(element.clientWidth);
  const observer=new ResizeObserver(([entry])=>{if(entry)resize(entry.contentRect.width);});
  observer.observe(element);
  return()=>observer.disconnect();
 },[hasMembers]);
 const roster=useMemo(()=>{
  const known=new Map(bots.map(bot=>[bot.id,bot]));
  return frame.members.map(id=>{
   const bot=known.get(id);
   return {id,bot,connection:connectionFor(bot,configuredModels,connected)};
  });
 },[frame.members,bots,configuredModels,connected]);
 const now=Date.now(),playing=!!(connected&&frame.foreground&&frame.ready);
 const all=roster.map(({id,bot,connection}):ActorInfo=>({id,bot,kind:connected?activityForBot(frame,id,connection,now):'unknown'}));
 const impulse=playing?frame.impulses.find(event=>event.start<=now&&now<event.end&&event.bots.every(id=>
  all.some(actor=>actor.id===id&&actor.kind!=='attention'&&actor.kind!=='offline'))):undefined;
 const actors=visibleActors(all,limit,impulse?.bots??[]);
 const first=actors.findIndex(actor=>actor.id===impulse?.bots[0]);
 const second=impulse?.kind==='peer'?actors.findIndex(actor=>actor.id===impulse.bots[1]):-1;
 const facing=Math.sign(second-first),last=actors.length-1;
 const gestures:Gesture[]=[],directions:number[]=[];
 if(impulse?.kind==='group'){
  gestures[first]='group';
  for(const index of [first-1,first+1]){
   const neighbour=actors[index];
   if(neighbour&&!unavailable(neighbour.kind)){
    gestures[index]='listen';
    directions[index]=Math.sign(first-index);
   }
  }
  const turns=frame.impulses.filter(event=>event.kind==='group'&&event!==impulse);
  const other=actors.findIndex((a,i)=>i!==first&&turns.some(e=>e.bots[0]===a.id));
  directions[first]=other>=0?Math.sign(other-first):first===0?1:first===last?-1:0;
 }else if(impulse?.kind==='peer'){
  gestures[first]=gestures[second]='peer';
  directions[first]=facing;
  directions[second]=-facing;
 }else if(impulse?.kind==='done'){
  gestures[first]='done';
 }else if(playing){
  const work=actors.flatMap(({kind},index)=>working(kind)?[index]:[]);
  if(impulse?.kind==='wake'&&!work.length){
   for(const index of actors.flatMap(({kind},i)=>kind==='idle'?[i]:[]).slice(0,2)){
    gestures[index]='wake';
    directions[index]=index===0?1:-1;
   }
  }else{
   const slots=work.sort((a,b)=>Number(actors[a]!.kind==='busy')-Number(actors[b]!.kind==='busy')).slice(0,2);
   for(const index of slots){
    gestures[index]=actors[index]!.kind;
    directions[index]=last===0?1:index===last?-1:index%2?-1:1;
   }
  }
 }

 // The only alarm is for an actual event boundary. Idle animation is finite.
 const deadlines=playing?[...Array.from(frame.work.values(),value=>value.until),
  ...frame.impulses.flatMap(event=>[event.start,event.end])]:[];
 const next=deadlines.reduce<number>((at,candidate)=>candidate!==undefined&&candidate>now?Math.min(at,candidate):at,Infinity);
 useEffect(()=>{
  if(!Number.isFinite(next)||document.visibilityState!=='visible')return;
  const timer=window.setTimeout(draw,Math.max(0,next-Date.now())+1);
  return()=>window.clearTimeout(timer);
 },[next]);

 if(!hasMembers)return null;
 const style={'--count':actors.length,'--duration':impulse&&`${impulse.end-impulse.start}ms`} as CSSProperties;
 const labels=impulse?.handoff&&handoffLabels[impulse.handoff];
 const count=frame.members.length-actors.length;
 return <div className="group-activity" role="group" aria-label="群成员动态" ref={rail}>
  <div className="group-activity-rail" data-playing={playing||undefined} style={style}>
   <div className="group-activity-cast" data-scene={impulse?.kind} data-solo={gestures.filter(Boolean).length===1||undefined}>
    {actors.map(({id,bot,kind},index)=><Actor key={id} id={id} bot={bot} index={index} kind={kind}
     gesture={gestures[index]} eventId={gestures[index]?impulse?.id:undefined}
     underPath={second>=0&&index>Math.min(first,second)&&index<Math.max(first,second)}
     handoff={index===first?labels?.[0]:index===second?labels?.[1]:undefined} direction={directions[index]??0}/>)}
    {impulse?.kind==='group'&&<div className="group-activity-speech" aria-hidden="true"
     style={{'--speaker':first} as CSSProperties}>
     <span className="group-activity-pop" key={impulse.id}>{impulse.id.charCodeAt(impulse.id.length-1)%3===0?'^_^':<><i/><i/><i/></>}</span>
    </div>}
    {impulse?.kind==='peer'&&<div key={impulse.id} className="group-activity-peer" aria-hidden="true"
     data-flow={labels&&(facing>0?'right':'left')}
     style={{gridColumn:(Math.min(first,second)+1)+' / '+(Math.max(first,second)+2)} as CSSProperties}>
     <span className="group-activity-flight"><span><Mail size={12} strokeWidth={2}/></span></span>
    </div>}
   </div>
   {count>0&&<span className="group-activity-more" title={`另有 ${count} 位群成员`}>+{count}</span>}
  </div>
 </div>;
});
