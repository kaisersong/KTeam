import {createHash} from "node:crypto";
import type {Upstreams} from "../adapters/upstream.js";
import {KTeamError} from "../errors.js";
import {LOCAL_HUMAN} from "./collaboration.js";
import {RewardMemory} from "./reward-memory.js";
import type {TeamStore} from "./team-store.js";

type ExpectedDelivery = {expectedRevision:number; expectedHead:string; expectedHash:string};

export function mobileReviewEventId(requestId:string) {
  return "msg_"+createHash("sha256").update("task-review:"+requestId).digest("hex").slice(0,32);
}

export function reviewableDelivery(task:any) {
  return task.state==="delivered"&&task.reviewer===LOCAL_HUMAN&&task.artifactVerification?.verified===true;
}

// The sequencer checks the target event, the human reviewer and the artifact
// verification. A phone must also hold the exact version shown for review.
export async function acceptDelivery(upstream:Upstreams, store:TeamStore, roomId:string,
  taskRef:string, expected?:ExpectedDelivery, mobile?:{eventId:string;assertCurrent:()=>void}) {
  const tasks=(await upstream.aimp(roomId,"tasks")).tasks as any[];
  const task=tasks.find(row=>row.taskRef===taskRef);
  if(!task)throw new KTeamError("task_not_found");
  if(mobile&&!expected || expected&&(
    expected.expectedRevision!==task.revision||expected.expectedHead!==task.headId||
    expected.expectedHash!==task.headHash||task.state!=="delivered"))
    throw new KTeamError("review_delivery_changed",409);
  if(mobile&&!reviewableDelivery(task))throw new KTeamError("review_delivery_unavailable",409);
  const id=mobile?.eventId??"msg_"+createHash("sha256").update(taskRef+String(task.revision)+"pass").digest("hex").slice(0,32);
  mobile?.assertCurrent();
  const result=await upstream.aimp(roomId,"event",{
    id,roomId,threadId:task.threadId,taskRef,targetEvent:{id:task.headId,hash:task.headHash},
    act:"review",body:"用户验收通过。",
    payload:{kind:"task.review@1",must_understand:true,decision:"pass",findings:[],trust_root:LOCAL_HUMAN},
  });
  if(result.ok!==false) {
    try {
      const accepted=((await upstream.aimp(roomId,"tasks")).tasks as any[]).find(row=>row.taskRef===taskRef);
      if(accepted)new RewardMemory(store).recordAccepted(roomId,accepted);
    }catch{/* Optional memory never changes the accepted task or blocks the receipt. */}
  }
  return result;
}
