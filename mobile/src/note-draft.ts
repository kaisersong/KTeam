import {useCallback, useEffect, useRef, useState} from "react";
import {AppState} from "react-native";
import {sameNoteDraft, validNoteDraft, type NoteDraft} from "../../src/protocol/mobile-room-details";
import {DraftQueue} from "./chat-interaction";
import {clearCacheEntry, readCache, settleNoteDraft, writeCache} from "./storage";
import type {Computer} from "./transport";

type Guard = (computer:Computer, roomId:string)=>()=>boolean;
type LocalDraft = {
  scope:string;
  draft?:NoteDraft;
  status?:"saving"|"stored"|"failed";
};

// Keep edits local. Only an explicit save goes through the versioned Host write.
export function useNoteDraft(computer:Computer|undefined, roomId:string|undefined, guard:Guard) {
  const queue=useRef(new DraftQueue()).current;
  const [stored,setStored]=useState<LocalDraft>();
  const scope=computer&&roomId?JSON.stringify([computer.credentialId,roomId]):undefined;
  const active=stored?.scope===scope?stored:undefined;
  const current=useRef(scope);
  current.current=scope;
  useEffect(()=>{
    const sub=AppState.addEventListener("change",state=>{if(state!=="active")void queue.flush();});
    return ()=>sub.remove();
  },[queue]);
  useEffect(()=>{
    setStored(undefined);
    if(!computer||!roomId||!scope)return;
    let live=true;
    const allowed=guard(computer,roomId);
    void queue.enqueue(async()=>{
      if(!live||!allowed())return;
      try{
        const item=await readCache(computer,"note-draft:"+roomId);
        if(live&&allowed())setStored(validNoteDraft(item,roomId)?{scope,draft:item,status:"stored"}:{scope});
      }catch{
        if(live&&allowed())setStored({scope,status:"failed"});
      }
    });
    return ()=>{live=false;void queue.flush();};
  },[scope,guard,queue]);

  const edit=(draft?:NoteDraft)=>{
    if(!computer||!roomId||!scope||current.current!==scope||!active||draft&&draft.roomId!==roomId)return;
    const allowed=guard(computer,roomId);
    if(!allowed())return;
    setStored({scope,draft,status:"saving"});
    const save=async()=>{
      if(!allowed())return;
      const finish=(status:LocalDraft["status"])=>{
        if(allowed())setStored(old=>old?.scope===scope&&old.draft===draft?{...old,status}:old);
      };
      try{
        if(draft)await writeCache(computer,"note-draft:"+roomId,draft,allowed);
        else await clearCacheEntry(computer,"note-draft:"+roomId,allowed);
        finish(draft?"stored":undefined);
      }catch{finish("failed");}
    };
    if(draft)queue.schedule(save);
    else void queue.enqueue(save);
  };

  const settle=useCallback(async(target:Computer,input:Record<string,unknown>)=>{
    const draft={...input,revision:input.expectedRevision};
    if(typeof input.roomId!=="string"||!validNoteDraft(draft,input.roomId))return;
    const allowed=guard(target,draft.roomId);
    const key=JSON.stringify([target.credentialId,draft.roomId]);
    await queue.enqueue(async()=>{
      if(!allowed())return;
      try{
        await settleNoteDraft(target,draft);
        if(allowed())setStored(old=>old?.scope===key&&sameNoteDraft(old.draft,draft)?{scope:key}:old);
      }catch{
        if(allowed())setStored(old=>old?.scope===key?{...old,status:"failed"}:old);
      }
    });
  },[guard,queue]);
  return {
    ready:!!active, draft:active?.draft, status:active?.status, edit, settle,
    flush:()=>queue.flush(), forget:(id:string)=>{if(id===roomId)setStored(undefined);},
  };
}
