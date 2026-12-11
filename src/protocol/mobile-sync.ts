export const mobileOverviewSections = ["rooms", "bots", "inbox"] as const;
export type MobileOverviewSection = typeof mobileOverviewSections[number];
export type MobileOverview = Partial<Record<MobileOverviewSection, { version?: string; value: any }>>;

export function mobileOverviewVersions(overview: MobileOverview) {
  return Object.fromEntries(mobileOverviewSections.flatMap(section => {
    const version = overview[section]?.version;
    return version ? [[section, version]] : [];
  }));
}

export function mobileGroupMemberIds(members: Array<{ status?: string; subject?: { kind?: string; logicalAgentId?: string } }>) {
  return [...new Set(members.flatMap(({ status, subject }) =>
    (!status || status === "active") && subject?.kind === "agent" && subject.logicalAgentId ? [subject.logicalAgentId] : []))];
}

export const mobileReconnectLimit = 4;

export function mobileReconnectDue(failures: number, retryAt: number, now: number) {
  return failures < mobileReconnectLimit && now >= retryAt;
}

export function mobileRetryDelay(failures: number) {
  return Math.min(20_000, 1_000 * 2 ** Math.min(5, Math.max(0, failures - 1)));
}
import { applyDailyCardUpdates, type DailyCardUpdates } from "./assistant-daily-card.js";
import { mergeMessages } from "./mobile-message-cache.js";


export type MobileRoomView = {
  cursor?: string;
  messages: any[];
  work?: any;
  members?: any[];
};

export type MobileRoomUpdate = DailyCardUpdates & {
  cursor: string;
  reset: boolean;
  messages: MobileMessagePage;
  work?: any;
  settings?: { members?: any[] };
};

export type MobileMessagePage = {
  messages: any[];
  fromSequence?: number | null;
  hasMoreBefore?: boolean;
};

export function mobileRoomReadCursor(view: MobileRoomView, historyChecked: boolean) {
  return view.messages.length || historyChecked ? view.cursor : undefined;
}

export function mobileHistoryBefore(page: MobileMessagePage, before?: number) {
  if (!page.hasMoreBefore) return undefined;
  const sequence = page.fromSequence ?? page.messages[0]?.roomSequence;
  return Number.isSafeInteger(sequence) && sequence > 1 && (before === undefined || sequence < before)
    ? Number(sequence) : undefined;
}

export function reconcileMobileRoom(previous: MobileRoomView, update: MobileRoomUpdate): MobileRoomView {
  const incoming = update.messages.messages;
  const messages = update.reset ? incoming : mergeMessages(previous.messages, incoming);
  const work = update.work ?? (update.reset ? undefined : previous.work);
  const members = update.settings?.members ?? (update.reset ? undefined : previous.members);
  return {
    cursor: update.cursor,
    messages: applyDailyCardUpdates(messages, update),
    work: JSON.stringify(work) === JSON.stringify(previous.work) ? previous.work : work,
    members: JSON.stringify(members) === JSON.stringify(previous.members) ? previous.members : members,
  };
}

export function mobileRecentMessages(messages: any[]) {
  const window = [];
  let size = 0;
  for (const message of messages.slice(-100).reverse()) {
    size += JSON.stringify(message).length;
    if (size > 750_000) break;
    window.push(message);
  }
  return window.reverse();
}
