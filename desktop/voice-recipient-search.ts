import {setTimeout as wait} from 'node:timers/promises';
import type {ConversationChoice,ConversationOffer,RecipientPanelResults,RecipientSearchResults,RecipientSearchRow} from './voice-conversation.js';

type Evidence={snapshot:string;sampledAt?:number;key:string;token:string;state:string;focused?:boolean;panel?:boolean;panelEmptyKey?:string;panelScope?:string;box?:{w:number;h:number};
 results?:RecipientSearchResults|RecipientPanelResults};
type Search={
 signal:AbortSignal;
 preview:boolean;
 choice?:ConversationChoice;
 lookup?:Pick<Evidence,'snapshot'|'key'|'state'|'focused'>;
 read:(beforeAction:boolean,allowPanel:boolean)=>Promise<Evidence>;
 focus?:(token:string)=>Promise<void>;
 enter:(token:string)=>Promise<void>;
 searchVerified:()=>void;
 choose:(token:string)=>Promise<void>;
 receipt:(row:RecipientSearchRow,duplicate:boolean)=>Promise<{snapshot:string;sampledAt?:number;choice?:ConversationChoice}>;
};
type Outcome='searchOccupied'|'searchUnverified'|ConversationOffer|{status:'bound'|'located';choice:ConversationChoice};
const changed=():never=>{throw Error('assist_changed');};
const unknown=():never=>{throw Error('assist_effect_unknown');};

// Only the local receipt of this exact tree starts its repaint interval.
// AX, ownership and takeover checks still finish before the next read.
// A missing or invalid timestamp keeps the full interval.
export function receiptWaitMs(interval:number,sampledAt:number|undefined,now=performance.now()){
 if(sampledAt===undefined||!Number.isFinite(sampledAt)||sampledAt<0||sampledAt>now)return interval;
 return Math.max(0,Math.ceil(interval-(now-sampledAt)));
}

export async function waitForReceiptRead(interval:number,sampledAt:number|undefined,signal:AbortSignal){
 signal.throwIfAborted();
 const remaining=receiptWaitMs(interval,sampledAt);
 if(remaining>0)await wait(remaining,undefined,{signal});
 signal.throwIfAborted();
}

// Never retry either dispatch. A query readback only permits inspecting
// its result list, never another write or a simulated Enter key.
export async function searchForRecipient({signal,preview,choice,lookup,read,focus,enter,searchVerified,choose,receipt}:Search):Promise<Outcome>{
 if(choice?.key.startsWith('panel:'))return 'searchUnverified';
 // The lookup anchors only the first comparison. It supplies neither a
 // token nor a result. A spoken choice always needs a new result list.
 if(lookup&&(choice||!lookup.snapshot||!lookup.key||typeof lookup.focused!=='boolean'))return changed();
 const opening=lookup?undefined:await read(false,false);
 const initial=lookup??opening??changed();
 if(opening?.panel)return changed();
 const seen=new Set([initial.snapshot]);
 let panelKey:string|undefined,awaitingQuery:string|undefined;
 const sample=async(dispatch:boolean,allowPanel:boolean)=>{
  const next=await read(dispatch,allowPanel);
  if(!next.snapshot||seen.has(next.snapshot))return changed();
  seen.add(next.snapshot);
  return next;
 };
 const fresh=async(beforeAction:boolean,allowPanel=false,typed?:Evidence)=>{
  let next=await sample(beforeAction,allowPanel);
  const delayed=!beforeAction&&allowPanel&&typed?.state==='matched'&&typed.key===panelKey;
  // A panel can animate the clear button after typing. An intermediate
  // width cannot authorize anything, including a result or a new input.
  if(typed?.panel&&(typed.key===awaitingQuery||delayed)&&typed.panelScope&&typed.box&&
     next.panel&&next.key!==typed.key&&next.panelEmptyKey===undefined){
   const original=typed.box;
   let previous=original.w;
   for(let i=0;i<2&&next.panelEmptyKey===undefined;i++){
    if(!next.panel||next.panelScope!==typed.panelScope||next.state!=='matched'||!next.focused||!next.box||
       !(next.box.w>0&&next.box.w<=previous&&next.box.w<original.w&&original.w-next.box.w<=original.h))return changed();
    previous=next.box.w;
    await waitForReceiptRead(65,next.sampledAt,signal);
    next=await sample(false,true);
   }
   if(!next.panel||!next.focused||next.panelScope!==typed.panelScope||next.state!=='matched'||
      next.panelEmptyKey!==typed.key||!next.box||next.box.w>previous)return changed();
  }
  // Only a verified origin and an issued focus or query can lead into
  // a distinct search surface. Never re-enter or switch result panels.
  if(next.panel){
   if(!allowPanel||choice||!next.key)return changed();
   if(panelKey!==undefined&&panelKey!==next.key){
    if(next.state!=='matched'||!next.focused||next.panelEmptyKey!==panelKey)return changed();
    // The text may arrive one update before the trailing button. Bind
    // that change to the original field, never to a subsequent panel.
    if(panelKey!==awaitingQuery&&!(delayed&&typed?.panelScope&&next.panelScope===typed.panelScope&&
       typed.box&&next.box&&next.box.h===typed.box.h&&next.box.w>0&&next.box.w<typed.box.w&&
       typed.box.w-next.box.w<=typed.box.h))return changed();
   }
   panelKey=next.key;
  }else if(panelKey!==undefined||next.key!==initial.key)return changed();
  if(next.state==='matched')awaitingQuery=undefined;
  return next;
 };
 let found:Evidence;
 let firstMatch:Evidence|undefined;
 if(!choice){
  if(initial.state!=='empty')return 'searchOccupied';
  let before=await fresh(true);
  if(before.state!=='empty')return 'searchOccupied';
  if(focus){
   if(typeof before.focused!=='boolean'||initial.focused!==before.focused)return changed();
   if(!before.focused){
    await focus(before.token);
    const until=performance.now()+700;
    let ready:Evidence;
    for(;;){
     ready=await fresh(false,true);
     if(ready.state!=='empty')return unknown();
     if(ready.focused===true)break;
     if(performance.now()>=until)return unknown();
     await waitForReceiptRead(55,ready.sampledAt,signal);
    }
    searchVerified();
    before=await fresh(true,true);
    if(before.key!==ready.key||before.panel!==ready.panel||before.state!=='empty'||before.focused!==true)return changed();
   }
  }
  await enter(before.token);
  if(before.panel&&before.focused===true)awaitingQuery=before.key;
  const until=performance.now()+800;
  do{
   found=await fresh(false,true,before);
   if(!focus||found.state!=='empty'||found.focused!==true||performance.now()>=until)break;
   await waitForReceiptRead(65,found.sampledAt,signal);
  }while(true);
  if(found.state!=='matched')return unknown();
  if(before.panel&&before.focused&&before.panelScope&&before.box&&found.panel&&found.focused&&
     found.key===before.key&&found.panelScope===before.panelScope&&found.panelEmptyKey===undefined&&
     found.box?.w===before.box.w&&found.box.h===before.box.h)firstMatch=found;
  searchVerified();
 }else{
  if(!opening||opening.state!=='matched'||choice.key!==opening.results?.key)return changed();
  found=opening;
 }
 // A network-backed search can initially show one locally cached contact.
 // Wait for a stable categorized set, then resolve again just before click.
 const until=performance.now()+2200;
 let steady=performance.now();
 let resizedFrom:string|undefined;
 for(;;){
  if(performance.now()>=until)return 'searchUnverified';
  await waitForReceiptRead(100,found.sampledAt,signal);
  const next=await fresh(false,!choice,firstMatch);
  if(firstMatch&&next.key!==firstMatch.key)resizedFrom=firstMatch.key;
  firstMatch=undefined;
  if(next.state!=='matched'||choice&&choice.key!==next.results?.key)return changed();
  if(resizedFrom&&(!next.focused||next.panelEmptyKey!==resizedFrom))return changed();
  const stable=next.key===found.key&&next.results?.key===found.results?.key;
  const stableHints=stable&&found.results&&'displayOnly' in found.results&&found.results.displayOnly;
  if(!stable)steady=performance.now();
  found=next;
  // Two matching, independently observed layouts suffice for a
  // display-only hint. Actionable rows still need the full settle time.
  if(next.results&&(next.panel?
     stableHints&&'displayOnly' in next.results&&next.results.displayOnly:
     performance.now()-steady>=(choice?0:360)))break;
 }
 const results=found.results!;
 const {items,key}=results;
 if(found.panel||'displayOnly' in results){
  if(choice||!found.panel||!('displayOnly' in results)||!results.displayOnly||!key.startsWith('panel:')||
     items.length<2||items.length>9)return 'searchUnverified';
  return {status:'choose',key,options:items.map(({box,group},i)=>({box,group,number:i+1}))};
 }
 if(!choice){
  if(items.length>1)return {status:'choose',key,options:items.map(({box,group},i)=>({box,group,number:i+1}))};
  if(preview)return {status:'bound',choice:{key,number:1}};
 }
 const index=(choice?.number??1)-1;
 if(preview||!items[index]||choice&&(!Number.isSafeInteger(choice.number)||choice.key!==key))return changed();
 const current=await fresh(true);
 if(current.state!=='matched'||current.results?.key!==key||'displayOnly' in current.results)return changed();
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
  // Positive identity proofs retain their independent settling window.
  await waitForReceiptRead(70,result?undefined:next.sampledAt,signal);
 }while(performance.now()<deadline);
 return unknown();
}
