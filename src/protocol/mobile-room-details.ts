export const messageReactions = ["👍","❤️","✅","🎉","👀","🤔"] as const;
export type MessageMark = {messageId:string; pinned:boolean; reactions:string[]; updatedAt:string};
export type NoteDraft = {roomId:string; revision:number; text:string; sourceMessageId?:string};

export function validNoteDraft(value:unknown,roomId:string):value is NoteDraft {
  if(!value||typeof value!=="object")return false;
  const draft=value as Partial<NoteDraft>;
  return draft.roomId===roomId && typeof draft.text==="string" &&
    typeof draft.revision==="number" && Number.isSafeInteger(draft.revision) && draft.revision>=0 &&
    (draft.sourceMessageId===undefined||typeof draft.sourceMessageId==="string");
}

export function sameNoteDraft(a:NoteDraft|undefined,b:NoteDraft) {
  return a?.roomId===b.roomId && a.revision===b.revision && a.text===b.text &&
    a.sourceMessageId===b.sourceMessageId;
}
export type RoomDetails = {
  roomId:string;
  notes:{revision:number; text:string; sourceMessageIds:string[]; updatedAt?:string};
  messageState:MessageMark[];
  memberIds:string[];
  library:{name:string; bytes:number}[];
};

export function roomMessageMarks(rows:MessageMark[]|undefined):MessageMark[] {
  return (rows??[]).map(row=>({
    messageId:row.messageId, pinned:row.pinned===true, updatedAt:row.updatedAt,
    reactions:messageReactions.filter(emoji=>row.reactions?.includes(emoji)),
  }));
}

const taskLabels:Record<string,string>={
  proposed:"已提出",committed:"已接手",working:"执行中",blocked:"受阻",delivered:"已交付",
  accepted:"已验收",result_unknown:"结果待核对",cancelled:"已取消",halted:"已停止",
  rejected:"已拒绝",failed:"执行失败",
};
export function taskLabel(state:string) {
  return Object.hasOwn(taskLabels,state)?taskLabels[state]:"请核对状态";
}

// A review can finish before the work feed catches up. Only its own receipt
// can supersede the displayed delivery, never a different or newer version.
export function acceptedReview(task:{taskRef:string;revision:number;state:string},value:unknown) {
  if(task.state!=="delivered"||!value||typeof value!=="object")return;
  const result=value as Record<string,unknown>;
  if(result.ok!==true||result.taskRef!==task.taskRef||result.state!=="accepted"||
    result.revision!==task.revision+1||!Number.isSafeInteger(result.revision))return;
  return {ok:true,taskRef:task.taskRef,revision:result.revision,state:result.state,canReview:false} as const;
}

// Preparing a comparison is not a write. Leave both texts intact until the
// person has checked and explicitly saved the new draft.
export function combineNoteDraft(latest:string,draft:string) {
  if(!latest||draft.startsWith(latest))return draft;
  if(!draft||latest.endsWith(draft))return latest;
  return latest+"\n\n"+draft;
}
