import {workAttentionLabel, type WorkAttention} from "./conversation-work.js";
import {annotateApprovalText} from "./approval-invisible-chars.js";
import {messageReactions} from "./mobile-room-details.js";
import {mobileApprovalCard} from "./mobile-approval-card.js";
import {approvalCommand, fileOperationLabel, toolApprovalSummary} from "./tool-approval-summary.js";

/** Client presentation of existing operations. Checking a receipt never calls a write method. */
export type PendingOperation = {
  key: string;
  operationId: string;
  method?: string;
  createdAt: number;
  editVersion?: number;
  targetName?: string;
  creationId?: string;
  sourceRoomId?: string;
  voice?: boolean;
  input?: {
    name?: string;
    modelId?: string;
    title?: string;
    messageId?:string;
    sourceMessageId?:string;
    action?:string;
    value?:boolean;
    emoji?:string;
    expectedRevision?:number;
    expectedHead?:string;
    taskRef?:string;
    expectedUpdate?:string|null;
    members?: {id:string;name:string;revision:number}[];
    id?: string;
    decision?: string;
    expectedHash?: string;
    roomId?: string;
    text?: string;
    replyToMessageId?: string;
    mentions?: string[];
    uploadIds?: string[];
  };
};

export function isMessageOperation(item: PendingOperation) {
  return item.method === "messages.send" || item.method === "attachments.send";
}

export function isAttachmentEdit(item: PendingOperation) {
  return item.method === "attachments.stage" || item.method === "attachments.cancel";
}

const uploadLabels = {
  attached: "已用于发送",
  cancelled: "电脑已移除",
  unavailable: "附件已失效",
  busy: "电脑正在处理",
};
export type DraftUpload = { id: string; name: string; issue?: keyof typeof uploadLabels };
export function uploadIssue(file: DraftUpload) {
  return file.issue && uploadLabels[file.issue];
}

// Do not silently drop a file and turn an attachment message into plain text.
// A status read may finish after a user has replaced or removed the upload.
export function checkDraftUploads(uploads: DraftUpload[], ids: string[], states: unknown) {
  if (!Array.isArray(states) || states.length !== ids.length) return uploads;
  let changed = false;
  const next = uploads.map(file => {
    const state = states[ids.indexOf(file.id)];
    if (state !== "staged" && !Object.hasOwn(uploadLabels,state)) return file;
    const issue = state === "staged" ? undefined : state as DraftUpload["issue"];
    if (file.issue === issue) return file;
    changed = true;
    return { ...file, issue };
  });
  return changed ? next : uploads;
}
type AttachmentResult = {
  ok?: boolean;
  cancelled?: boolean;
  duplicateOf?: string;
  upload?: { status?: string; file?: { name?: string } };
};

// The Host scopes upload IDs to a device. Neither upload.id nor duplicateOf
// can be substituted for the phone's original ID in a subsequent request.
export function reconcileDraftUploads(uploads: DraftUpload[], item: PendingOperation, result?: AttachmentResult) {
  const id = item.input?.id;
  if (item.method === "attachments.send") {
    const used = item.input?.uploadIds;
    return used?.length ? uploads.filter(upload => !used.includes(upload.id)) : uploads;
  }
  if (!id || !result?.ok) return uploads;
  if (item.method === "attachments.cancel") return uploads.filter(upload => upload.id !== id);
  const name = result.upload?.file?.name;
  if (item.method !== "attachments.stage" || result.duplicateOf || result.cancelled ||
      result.upload?.status !== "staged" || !name || uploads.some(upload => upload.id === id)) return uploads;
  return [...uploads, { id, name }];
}

export function stageNotice(result?: AttachmentResult) {
  if (result?.duplicateOf) return "已有相同附件，未重复添加。请核对待发送列表或电脑上的草稿。";
  if (result?.cancelled) return "已取消添加附件。";
  if (!result?.ok || result.upload?.status !== "staged" || !result.upload.file?.name)
    return "附件尚未就绪，请在电脑核对。";
}

export function isCreationOperation(item: PendingOperation) {
  return item.method === "members.create" || item.method === "groups.create";
}

export function isWorkspaceChange(item: PendingOperation) {
  return item.method === "messages.organize" || item.method === "notes.save" || item.method==="tasks.review";
}

/** The same work can be actionable on one phone and view-only on another. */
export function mobileWorkPrompt(item: WorkAttention, canApprove: boolean, checking: boolean) {
  if (checking) return {label:"审批决定待核对", action:"查看决定", summary:"项审批待核对"};
  if (!canApprove && (item.toolName || item.id.startsWith("tool-approval:")))
    return {label:"等待电脑审批", action:"查看审批", summary:"项等待电脑审批"};
  return {label:workAttentionLabel(item), action:"去处理", summary:"项等待你处理"};
}

type ApprovalRecord = Parameters<typeof mobileApprovalCard>[0] & {
  id: string;
  roomId?: string;
  sourceRoomId?: string;
  status?: string;
  hash?: string;
  cancelledBeforeExecution?: boolean;
  policyDeferred?: boolean;
  fileMutation?: {path?:unknown;operation?:unknown};
};

// Older hosts use the revocation code for a missing grant. A revoked device
// cannot read its own receipts. Never infer a denial from a failed read.
export async function confirmApprovalNotGranted(
  code: string,
  advertised: boolean | undefined,
  operationId: string,
  readReceipt: (id: string) => Promise<{ok?: boolean; status?: string}>,
) {
  if (code !== "mobile_approval_not_granted" &&
    !(code === "mobile_device_revoked" && advertised === undefined)) return false;
  const receipt = await readReceipt(operationId).catch(() => undefined);
  return receipt?.ok === true && receipt.status === "not_received";
}

// A not_received reply refers to this phone's operation, not to the approval.
// A fresh, scoped decision from another client can close the latter independently.
export function missingDecisionState(item: PendingOperation, snapshot: {
  approvals?: ApprovalRecord[];
  recentApprovals?: ApprovalRecord[];
}) {
  const input = item.input;
  if (item.method !== "approvals.decide" || !input?.id || !input.expectedHash) return "unverified";
  const sameRoom = (record: ApprovalRecord) => !item.sourceRoomId ||
    item.sourceRoomId === (record.sourceRoomId ?? record.roomId);
  const active = snapshot.approvals?.find(row => row.id === input.id);
  const closed = snapshot.recentApprovals?.find(row => row.id === input.id);
  if (active) return !closed && sameRoom(active) && active.hash === input.expectedHash ? "retry" : "unverified";
  if (!closed || !sameRoom(closed) || (closed.hash && closed.hash !== input.expectedHash)) return "unverified";
  if (closed.policyDeferred) return "原步骤未执行";
  if (closed.cancelledBeforeExecution || closed.status === "cancelled") return "已取消";
  if (closed.status === "expired") return "已过期";
  if (closed.status === "allowed") return "已批准";
  if (closed.status === "denied") return "已拒绝";
  return "unverified";
}

export function pendingTitle(item: PendingOperation) {
  if (isMessageOperation(item)) return "消息发送";
  if (item.method === "attachments.stage") return "添加附件";
  if (item.method === "attachments.cancel") return "移除附件";
  if (item.method === "approvals.decide") return "审批决定";
  if (item.method === "members.create") return "创建成员";
  if (item.method === "groups.create") return "创建群聊";
  if (item.method === "notes.save") return "保存共享纪要";
  if (item.method === "tasks.review") return "任务验收";
  if (item.method === "messages.organize") return item.input?.action==="react"?"消息回应":"置顶设置";
  if (item.method === "inbox.change") return "待办已读状态";
  if (item.method?.startsWith("work.")) return "工作操作";
  if (item.method?.startsWith("routines.")) return "例行任务";
  if (item.method?.startsWith("dailyWork.")) return "简报操作";
  if (item.method?.startsWith("plugins.")) return "插件操作";
  if (item.method?.startsWith("artifacts.")) return "产物操作";
  if (item.method === "rooms.organize") return "会话设置";
  return "原操作";
}

export function pendingReference(item: PendingOperation) {
  if (item.method === "approvals.decide" && item.input?.id)
    return "审批编号 " + item.input.id.slice(-8).toUpperCase();
  return "操作编号 " + item.operationId.slice(-8).toUpperCase();
}

export function pendingSummary(items: PendingOperation[]) {
  return items.length + " 项待核对 · " + [...new Set(items.map(pendingTitle))].join("、");
}

export function pendingDecision(item: PendingOperation) {
  switch (item.input?.decision) {
    case "deny": return "拒绝";
    case "allow_once": return "仅本次允许";
    case "allow_window": return "允许本次工作操作窗口";
    default: return "";
  }
}

// Never save a copy of tool inputs in the pending list. Only display a
// matching, scoped preview already redacted by the Host.
export function pendingApprovalSummary(item: PendingOperation, record?: ApprovalRecord) {
  if (!record || missingDecisionState(item,{approvals:[record]}) !== "retry") return;
  const card = mobileApprovalCard(record);
  const info = toolApprovalSummary(card.toolName, card.parameters);
  const command = approvalCommand(card.toolName,record.display);
  const action = record.fileMutation ? fileOperationLabel(record.fileMutation.operation) : info.summary;
  const target = record.fileMutation?.path ?? (record.canAllowWindow ? record.windowAppName : info.target);
  const detail = command ?? (typeof target === "string" ? target : undefined);
  return [card.warning, annotateApprovalText(action), detail && annotateApprovalText(detail)].filter(Boolean).join("\n");
}

function originalExcerpt(text = "") {
  const chars = Array.from(text);
  return annotateApprovalText(chars.length > 120
    ? chars.slice(0,88).join("") + "…（中间已省略）…" + chars.slice(-24).join("")
    : text);
}

// Present the immutable, saved request. The currently edited text may be a new draft.
export function retryDescription(item: PendingOperation, room?: string, approval?: ApprovalRecord) {
  const reference = pendingReference(item);
  const context = room ? annotateApprovalText(room) + " · " + reference : reference;
  if (item.method === "attachments.cancel")
    return context + "\n确认要从草稿移除这份附件后，可用原编号重试。不会发送消息。";
  if (item.method === "approvals.decide") {
    const detail = pendingApprovalSummary(item, approval);
    return [context, "原决定为「" + pendingDecision(item) + "」。", detail,
      "请先核对审批内容。仅当审批仍在等待且参数未变时，才会再次提交相同决定。"].filter(Boolean).join("\n");
  }
  if (item.method === "members.create")
    return reference + "\n请先在电脑核对成员与收件箱。确认没有创建后，可用原设置再次请求创建「" +
      annotateApprovalText(item.input?.name ?? "") + "」。";
  if (item.method === "groups.create")
    return reference + "\n请先在电脑核对群聊与收件箱。确认没有创建后，可用原编号创建「" +
      annotateApprovalText(item.input?.title ?? "") + "」。\n成员 · " +
      (item.input?.members ?? []).map(entry => annotateApprovalText(entry.name)).join("、");
  if (item.method==="notes.save")
    return context + "\n基于第 " + item.input?.expectedRevision + " 版。若已更新，不会覆盖。"+
      (item.input?.sourceMessageId?"来源消息 "+item.input.sourceMessageId.slice(-8).toUpperCase()+"。":"")+
      "\n原纪要「" + originalExcerpt(item.input?.text) + "」";
  if(item.method==="tasks.review")
    return context+"\n原操作为验收通过任务 "+item.input?.taskRef?.slice(-8).toUpperCase()+"（第 "+item.input?.expectedRevision+" 版）。请先核对交付内容。若版本已变化，将不会验收。";
  if (item.method==="messages.organize")
    return context+"\n原消息 "+item.input?.messageId?.slice(-8).toUpperCase()+" · "+
      (item.input?.value?"":"取消")+(item.input?.action==="pin"?"置顶":"回应 "+item.input?.emoji)+"。请先核对原消息的标记。";
  const excerpt = originalExcerpt(item.input?.text);
  const files = item.input?.uploadIds?.length ?? 0;
  return context + (files ? " · " + files + " 个附件" : "") +
    (excerpt ? "\n原消息「" + excerpt + "」" : "") +
    "\n请先核对会话。确认未送达后，才重试发送原消息。新编辑的草稿会保留。";
}

/** These are the only intents for which the encrypted cache retains the exact request. */
export function canRetryWithOriginalId(item: PendingOperation) {
  const input = item.input;
  if (!input || !item.operationId) return false;
  if (item.method === "attachments.cancel")
    return !!input.roomId && /^upload_[a-f0-9]{32}$/.test(input.id ?? "");
  if (isWorkspaceChange(item)) {
    if (!item.key.startsWith("tool-intent:") || !input.roomId || item.sourceRoomId!==input.roomId) return false;
    if (item.method==="notes.save") return !!input.text?.trim() && input.text.length<=8192 &&
      Number.isSafeInteger(input.expectedRevision) && Number(input.expectedRevision)>=0;
    if(item.method==="tasks.review")return !!input.taskRef&&!!input.expectedHead&&!!input.expectedHash&&
      Number.isSafeInteger(input.expectedRevision)&&Number(input.expectedRevision)>0;
    return !!input.messageId && typeof input.value==="boolean" &&
      (input.action==="pin"?input.emoji===undefined:input.action==="react"&&messageReactions.some(emoji=>emoji===input.emoji)) &&
      (input.expectedUpdate===null||typeof input.expectedUpdate==="string");
  }
  if (item.method === "members.create")
    return item.key.startsWith("tool-intent:") && !!input.name && !!input.modelId;
  if (item.method === "groups.create")
    return item.key.startsWith("tool-intent:") && !!input.title?.trim() &&
      !!input.members?.length && input.members.length <= 5 &&
      input.members.every(member => !!member.id && !!member.name && Number.isSafeInteger(member.revision)) &&
      new Set(input.members.map(member=>member.id)).size === input.members.length;
  if (item.method === "approvals.decide")
    return !!input.id && !!input.expectedHash && !!pendingDecision(item);
  if (!input.roomId || !input.id || typeof input.text !== "string") return false;
  return item.method === "messages.send" ? !!input.text.trim()
    : item.method === "attachments.send" && !!input.uploadIds?.length;
}

export function receiptText(item: PendingOperation, receipt: {
  status: string;
  result?: AttachmentResult & {status?: string; matchesRequest?: boolean};
}) {
  const title = pendingTitle(item);
  if (receipt.status === "completed") {
    if (item.method === "attachments.stage") return stageNotice(receipt.result) ?? "已将附件添加到原会话草稿。";
    if (item.method !== "approvals.decide") return title + "已确认完成。";
    const status = receipt.result?.status;
    const decision = status === "allowed" ? "已批准" : status === "denied" ? "已拒绝" : "已收到决定";
    const difference = receipt.result?.matchesRequest === false ? "与此设备提交的决定不同。" : "";
    return "已核对审批，电脑" + decision + "。" + difference + (status === "denied" ? "" : "执行情况请查看原工作。");
  }
  if (receipt.status === "rejected") return title + "未获受理。";
  if (receipt.status === "not_received") return "电脑暂未查到此编号。请先核对原操作，避免重复提交。";
  if (receipt.status === "executing") return title + "仍在处理，稍后可再核对。";
  if (isCreationOperation(item)) return "请在电脑「收件箱」核对并继续原创建请求。未重新提交。";
  return title + "结果仍待核对，请在电脑上查看。未重新提交。";
}
