import {AsyncLocalStorage} from 'node:async_hooks';
import type {TeamStore} from '../team-store.js';
import {workContribution,type Contribution} from './work.js';

const entry=new AsyncLocalStorage<{id:string;point:boolean}>();
/** Bound to the host route. A posted envelope cannot claim a different input surface. */
export function submittedFrom<T>(id:string,point:boolean,send:()=>T){
 return entry.run({id,point},send);
}
export function accepted(store:TeamStore,id:string,roomId:string){
 const source=entry.getStore();
 const team=store.settings(roomId);
 if(!team||team.kind==='peer')return;
 // A replay can confirm delivery, but cannot reconstruct the source of an interrupted submission.
 if(!source||source.id!==id){store.insights?.gap();return;}
 store.insights?.activity(source.point?'point':team.kind==='group'?'group':'direct');
}

/** At most one pre-image per affected root, held only for this synchronous transaction. */
export class WorkChanges {
 private before=new Map<string,{room:string;origin:string;value?:Contribution}>();
 private invalid=false;
 constructor(private store:TeamStore){}
 capture(job:any){
  if(!job?.originId||!job.roomId||job.peer||job.masterRelay||job.trigger==='assistant-notice')return;
  const room=job.roomId,origin=job.originId,key=JSON.stringify([room,origin]);
  if(this.before.has(key))return;
  try{this.before.set(key,{room,origin,value:workContribution(this.store,room,origin)});}
  catch{this.invalid=true;}
 }
 flush(){
  const stats=this.store.insights;
  if(!stats?.running)return;
  if(this.invalid){stats.inconsistent();return;}
  try{
   for(const {room,origin,value} of this.before.values()){
    const after=workContribution(this.store,room,origin);
    if(value?.result&&(!after?.result||after.rootId!==value.rootId||after.createdAt!==value.createdAt)){
     stats.inconsistent();return;
    }
    if(after?.result)stats.result(after.createdAt,value?.result,after.result);
   }
  }catch{stats.inconsistent();}
 }
}
