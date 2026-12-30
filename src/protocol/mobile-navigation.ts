import type { InboxReceipt } from "./inbox.js";
import { continuationText, workInterruption, type RecoveryLink } from "./work-recovery-view.js";

// Labels are for display only. Group creation must send the unmodified roster.
export function memberLabels(rows: readonly {id:string;name:string}[]) {
  const groups = new Map<string, Set<string>>();
  const labels = new Map<string,string>();
  for (const row of rows) {
    const name = row.name.replace(/ · KTeam .+$/u,"").trim();
    const key = name.toLowerCase();
    const ids = groups.get(key) ?? new Set<string>();
    ids.add(row.id);
    groups.set(key, ids);
    labels.set(row.id, name);
  }
  for (const ids of groups.values()) {
    if (ids.size < 2) continue;
    const compact = new Set([...ids].map(id => id.slice(-6).toUpperCase())).size === ids.size;
    for (const id of ids) labels.set(id, labels.get(id) + " · " + (compact ? id.slice(-6).toUpperCase() : id));
  }
  return labels;
}

/** Match the desktop quick switcher, including mixed Chinese and Latin terms. */
export function matchesQuery(query: string, ...fields: (string | undefined)[]) {
  const words = query.trim().toLowerCase().split(/\s+/);
  if (!words[0]) return true;
  const text = fields.join(" ").toLowerCase();
  return words.every(word => text.includes(word));
}

export type RoomFilter = "全部" | "未读" | "置顶" | "群聊";
export function inRoomFilter(room: {unread?:boolean; pinnedAt?:string; kind:string}, filter:RoomFilter) {
  if (filter === "未读") return !!room.unread;
  if (filter === "置顶") return !!room.pinnedAt;
  if (filter === "群聊") return room.kind === "group";
  return true;
}

type ReadRow = {
  roomId:string;
  sidebarRevision?:number;
  manualUnread?:boolean;
  unread?:boolean;
  lastMessage?:{roomSequence:number}|null;
};
type VisibleTail = {roomId:string; messageId:string; roomSequence:number; sender?:{kind?:string}};

// A visit starts at the version the user actually opened. Directory polling
// alone must never clear a later "mark unread" from another device.
export function beginRoomVisit(row:ReadRow) {
  const roomId = row.roomId;
  const openedAt = row.sidebarRevision ?? 0;
  let revision = openedAt;
  let attempted = 0;
  return {
    roomId,
    read(current:ReadRow, tail:VisibleTail|undefined, visibleId:string) {
      if (!tail || tail.messageId !== visibleId || tail.roomId !== roomId || current.roomId !== roomId) return;
      const through = tail.roomSequence;
      const latest = current.lastMessage?.roomSequence ?? 0;
      const version = current.sidebarRevision ?? 0;
      if (!Number.isSafeInteger(through) || through <= attempted || through < latest ||
          !Number.isSafeInteger(version) || version < 0) return;
      if (current.manualUnread && (version !== openedAt || !row.manualUnread)) return;
      if (!current.unread && (through === latest || tail.sender?.kind === "user")) return;
      attempted = through;
      return {roomId, action:"read" as const, throughSequence:through, expectedRevision:Math.max(revision,version)};
    },
    confirm(receipt:{sidebarRevision?:number; readThrough?:number; manualUnread?:boolean}) {
      if (receipt.manualUnread === false && Number.isSafeInteger(receipt.sidebarRevision) &&
          Number.isSafeInteger(receipt.readThrough) && Number(receipt.readThrough) >= attempted)
        revision = Math.max(revision, Number(receipt.sidebarRevision));
    },
  };
}

export type InboxFilter = "全部" | "未读" | "待处理" | "记录";
export type Notice = {
  id:string;
  roomId?:string;
  inbox?:InboxReceipt;
  title?:string;
  state?:string;
  reason?:string;
  continued?:RecoveryLink;
  kind?:string;
};
type NoticeSource = {jobs?:Notice[]; proposals?:Notice[]; creations?:Notice[]; peerMails?:Notice[]};

/** A creation appears in two projections. Only the coordinator's exact ID can join them. */
export function inboxNotices(source: NoticeSource | undefined, pending: {creationId?:string}[]) {
  const current = new Set(pending.map(item=>item.creationId).filter(Boolean));
  return [
    ...(source?.jobs??[]).map(item => {
      const blocked=item.state==="blocked",history=blocked&&!!item.continued;
      const hint=blocked?workInterruption(item.reason)??(history?"":"查看原工作与后续步骤。"):
        "原执行结果未知，请先核对，避免重复执行。";
      return {item, kind:"job" as const,history,
        title:history?"中断后已继续":blocked?"工作受阻":"工作结果待核对",
        hint:hint+(item.continued?continuationText(item.continued):"")};
    }),
    ...(source?.creations??[]).filter(item=>!current.has(item.id)).map(item => ({item, kind:"creation" as const,
      title:(item.kind==="member"?"成员":"群聊")+"创建待核对",
      hint:"请到电脑的「收件箱」核对并继续原创建请求。"})),
    ...(source?.proposals??[]).map(item => ({item, kind:"proposal" as const,
      title:"协作提议", hint:"查看原会话，在电脑的「收件箱」确认成员和工作范围。"})),
    ...(source?.peerMails??[]).map(item => ({item, kind:"mail" as const,
      title:"外部来信",hint:"请在电脑的「收件箱」核对来源与内容。"})),
  ];
}

export type WorkFilter = "全部" | "进行中" | "需核对" | "已结束";
export function workCategory(state:string,continued?:RecoveryLink,approvalExpired=false): Exclude<WorkFilter,"全部"> {
  if(approvalExpired&&!continued)return "需核对";
  if(state==="blocked"&&continued)return "已结束";
  if (["queued","routing","running","waiting","stopping"].includes(state)) return "进行中";
  if (["delivered","noop","stopped","cancelled"].includes(state)) return "已结束";
  return "需核对";
}

export function isSendShortcut(event:{key?: string; keyCode?:number; isComposing?:boolean; ctrlKey?:boolean;metaKey?:boolean;altKey?:boolean;shiftKey?:boolean;repeat?:boolean}) {
  return event.key === "Enter" && !!(event.ctrlKey || event.metaKey) && !event.isComposing &&
    event.keyCode!==229 && !event.altKey && !event.shiftKey && !event.repeat;
}
