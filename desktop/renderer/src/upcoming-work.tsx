import {useEffect,useRef,useState} from 'react';
import {ArrowRight,Clock3} from 'lucide-react';
import {routineScheduleLabel} from '../../../src/protocol/routine-calendar';
import {api,explain,type Room} from './api';
import {setRoutineEnabled,type RoutineRow} from './room-routines';

type Followup={id:string;roomId:string;reason:string;dueAt:number;originMessageId:string;state:string};
type Row={id:string;title:string;status:string;at?:number;routine?:RoutineRow;open:()=>void};
type Props={room:Room;botIds:string[];roomPaused:boolean;onManage:()=>void;onLocate:(id:string)=>void};

export function UpcomingWork({room,botIds,roomPaused,onManage,onLocate}:Props){
 const [data,setData]=useState<{rows:RoutineRow[];followups:Followup[];partial:boolean}>();
 const [attempt,setAttempt]=useState(0),[error,setError]=useState(''),[pending,setPending]=useState<string>();
 const busy=useRef(false);
 const ids=JSON.stringify(botIds);
 useEffect(()=>{
  let active=true;
  let timer:ReturnType<typeof setTimeout>;
  const load=async()=>{
   const [routines,...followups]=await Promise.allSettled([
    api.routines(room.roomId),
    ...(JSON.parse(ids) as string[]).map(id=>api.botFollowups({botId:id,roomId:room.roomId})),
   ]);
   if(!active)return;
   setData({
    rows:routines.status==='fulfilled'?routines.value.items:[],
    followups:followups.flatMap(result=>result.status==='fulfilled'?result.value.items:[]),
    partial:[routines,...followups].some(result=>result.status==='rejected'),
   });
   timer=setTimeout(()=>void load(),15000);
  };
  void load();
  return ()=>{active=false;clearTimeout(timer);};
 },[room.roomId,ids,attempt]);

 const toggle=async(row:RoutineRow)=>{
  if(busy.current)return;
  busy.current=true;setPending(row.id);setError('');
  try{await setRoutineEnabled(room.roomId,row,!row.enabled,'upcoming:'+row.id+':'+row.revision);}
  catch(cause){setError(explain(cause));}
  finally{busy.current=false;setPending(undefined);setAttempt(value=>value+1);}
 };
 const rows:Row[]=[];
 for(const routine of data?.rows??[]){
  if(routine.enabled&&!routine.nextAt&&!routine.needsReview)continue;
  if(routine.schedule.kind==='once'&&routine.runCount>0&&!routine.needsReview)continue;
  const at=routine.enabled&&!routine.needsReview?routine.nextAt??undefined:undefined;
  rows.push({id:routine.id,title:routine.name,at,routine,open:onManage,
   status:routine.needsReview?'需要核对上次结果':!routine.enabled?'已暂停':roomPaused?'会话已暂停':at!==undefined?routineScheduleLabel(routine.schedule,routine.timeZone):'后续触发已结束'});
 }
 for(const followup of data?.followups??[]){
  if(followup.roomId!==room.roomId||followup.state!=='pending')continue;
  rows.push({id:followup.id,title:followup.reason,at:followup.dueAt,status:routineScheduleLabel({kind:'once',at:followup.dueAt}),open:()=>onLocate(followup.originMessageId)});
 }
 rows.sort((left,right)=>(left.at??Infinity)-(right.at??Infinity));
 return <section className="workspace-section upcoming-work" aria-label="即将进行">
  <header><h3>即将进行</h3><button type="button" className="text-button" onClick={onManage}>例行任务<ArrowRight size={13}/></button></header>
  {!data?<p className="muted" role="status">正在读取安排…</p>:null}
  {data?.partial&&<p className="muted" role="status">部分安排暂不可用。<button type="button" className="text-button" onClick={()=>setAttempt(value=>value+1)}>重试</button></p>}
  {error&&<p className="flow-error" role="alert">{error}</p>}
  {data&&!data.partial&&!rows.length&&<p className="muted">当前会话暂无安排。</p>}
  {rows.length>0&&<ul className="upcoming-list">{rows.slice(0,5).map(row=>{
   const routine=row.routine;
   const canToggle=routine&&!routine.needsReview&&routine.runCount<routine.maxRuns;
   return <li key={row.id}>
    <Clock3 size={16} aria-hidden="true"/>
    <button type="button" className="upcoming-row-link" onClick={row.open}>
     <strong>{row.title}</strong><small>{row.status}</small>
    </button>
    {canToggle?<button type="button" className={'settings-switch '+(routine.enabled?'on':'')} role="switch" aria-label={row.title}
     aria-checked={routine.enabled} disabled={Boolean(pending)||(!routine.enabled&&roomPaused)} onClick={()=>void toggle(routine)}><span/></button>
    :<ArrowRight size={14} aria-hidden="true"/>}
   </li>;
  })}</ul>}
 </section>;
}
