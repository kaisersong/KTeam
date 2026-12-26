import {setTimeout as wait} from 'node:timers/promises';
import type {ConversationChoice,ConversationOffer,RecipientSearchResults,RecipientSearchRow} from './voice-conversation.js';

type Evidence={snapshot:string;key:string;token:string;state:string;results?:RecipientSearchResults};
type Search={
 signal:AbortSignal;
 preview:boolean;
 choice?:ConversationChoice;
 read:(beforeAction:boolean)=>Promise<Evidence>;
 enter:(token:string)=>Promise<void>;
 searchVerified:()=>void;
 choose:(token:string)=>Promise<void>;
 receipt:(row:RecipientSearchRow,duplicate:boolean)=>Promise<{snapshot:string;choice?:ConversationChoice}>;
};
type Outcome='searchOccupied'|'searchUnverified'|ConversationOffer|{status:'bound'|'located';choice:ConversationChoice};
const changed=():never=>{throw Error('assist_changed');};
const unknown=():never=>{throw Error('assist_effect_unknown');};

// Never retry either dispatch. A query readback only permits inspecting
// its result list, never another write or a simulated Enter key.
export async function searchForRecipient({signal,preview,choice,read,enter,searchVerified,choose,receipt}:Search):Promise<Outcome>{
 const initial=await read(false);
 const seen=new Set([initial.snapshot]);
 const fresh=async(beforeAction:boolean)=>{
  const next=await read(beforeAction);
  if(next.key!==initial.key||seen.has(next.snapshot))return changed();
  seen.add(next.snapshot);
  return next;
 };
 let found=initial;
 if(!choice){
  if(initial.state!=='empty')return 'searchOccupied';
  const before=await fresh(true);
  if(before.state!=='empty')return 'searchOccupied';
  await enter(before.token);
  found=await fresh(false);
  if(found.state!=='matched')return unknown();
  searchVerified();
 }else if(initial.state!=='matched'||choice.key!==initial.results?.key)return changed();
 // A network-backed search can initially show one locally cached contact.
 // Wait for a stable categorized set, then resolve again just before click.
 const until=performance.now()+2200;
 let steady=performance.now();
 for(;;){
  if(performance.now()>=until)return 'searchUnverified';
  await wait(100,undefined,{signal});
  const next=await fresh(false);
  if(next.state!=='matched'||choice&&choice.key!==next.results?.key)return changed();
  if(next.results?.key!==found.results?.key)steady=performance.now();
  found=next;
  if(next.results&&performance.now()-steady>=(choice?0:360))break;
 }
 const results=found.results!;
 const {items,key}=results;
 if(!choice){
  if(items.length>1)return {status:'choose',key,options:items.map(({box,group},i)=>({box,group,number:i+1}))};
  if(preview)return {status:'bound',choice:{key,number:1}};
 }
 const index=(choice?.number??1)-1;
 if(preview||!items[index]||choice&&(!Number.isSafeInteger(choice.number)||choice.key!==key))return changed();
 const current=await fresh(true);
 if(current.state!=='matched'||current.results?.key!==key)return changed();
 const picked=current.results.items[index]!;
 await choose(picked.token);
 const deadline=performance.now()+2000;
 let result:ConversationChoice|undefined;
 do{
  const next=await receipt(picked,items.length>1);
  if(seen.has(next.snapshot))return unknown();
  seen.add(next.snapshot);
  if(result){
   if(next.choice?.key!==result.key)return unknown();
   return {status:'located',choice:result};
  }
  result=next.choice;
  await wait(70,undefined,{signal});
 }while(performance.now()<deadline);
 return unknown();
}
