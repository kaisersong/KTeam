import { messageLengthError } from "../../src/protocol/message-limits";
import { mentionQuery, rebaseMentions, type MentionMember, type MentionToken } from "../../src/protocol/mentions";

// Only an explicit method refusal limits the current panel. A lost connection
// or a device access error still needs its normal recovery path.
export function mobileMethodUnavailable(reason: unknown) {
  return reason instanceof Error && reason.message === "mobile_method_forbidden";
}

const detailSections = ["任务", "共享纪要", "置顶", "成员"] as const;
export type DetailSection = typeof detailSections[number];
export function availableDetailSections(unavailable: boolean, hasDraft: boolean, pending: boolean): readonly DetailSection[] {
  if (!unavailable) return detailSections;
  // A local edit or an unresolved save must still be reachable after switching computers.
  return hasDraft || pending ? ["任务", "共享纪要"] : ["任务"];
}

// Size the scrolling editor in whole lines, including its vertical padding.
export const composerLineHeight = 22;
export function composerMaxHeight(height: number, fontScale: number) {
  const line = composerLineHeight * fontScale;
  const rows = Math.max(1, Math.min(6, Math.floor((height * 0.3 - 16) / line)));
  return Math.max(44, rows * line + 16);
}

export function memberQuery(text: string, selection: {start:number; end:number} | undefined, tokens: MentionToken[]) {
  if (selection && selection.start !== selection.end) return;
  const query = mentionQuery(text, selection?.end ?? text.length);
  if (!query || tokens.some(token => token.start === query.start)) return;
  return query;
}

export function insertMention(text: string, query: {start:number; end:number}, member: MentionMember, tokens: MentionToken[]) {
  const label = "@" + member.name;
  const end = query.start + label.length;
  const tail = text.slice(query.end);
  const next = text.slice(0,query.start) + label + (tail.startsWith(" ") ? "" : " ") + tail;
  return {
    text: next,
    cursor: end + 1,
    tokens: [...rebaseMentions(text, next, tokens), {...member, start:query.start, end}],
  };
}

// Capture only deliberate rightward movement. Taps and vertical scrolls stay with the child.
export function edgeSwipe(startX: number, dx: number, dy: number, touches: number) {
  return touches === 1 && startX >= 0 && startX <= 24 && dx >= 10 && dx > Math.abs(dy) * 1.5;
}

export function canSubmitMessage(state: {
  ready: boolean; busy: boolean; offline: boolean; locked: boolean; pending: number;
  text: string; attachments: number;
}) {
  return state.ready && !state.busy && !state.offline && !state.locked && !state.pending &&
    !messageLengthError(state.text, state.attachments) &&
    (!!state.text.trim() || state.attachments > 0);
}

// Keep reads behind outstanding writes even when a room is reopened immediately.
export class DraftQueue {
  private tail = Promise.resolve();
  private timer?: ReturnType<typeof setTimeout>;
  private pending?: () => Promise<void>;

  schedule(save: () => Promise<void>) {
    clearTimeout(this.timer);
    this.pending = save;
    this.timer = setTimeout(() => this.flush(), 400);
  }

  enqueue(task: () => Promise<void>) {
    this.tail = this.flush().then(task).catch(() => {});
    return this.tail;
  }

  flush() {
    clearTimeout(this.timer);
    const save = this.pending;
    this.pending = undefined;
    if (save) this.tail = this.tail.then(save).catch(() => {});
    return this.tail;
  }
}

export function incomingCount(messages: readonly { roomSequence: number }[], anchor: number | undefined) {
  if (anchor === undefined) return 0;
  let count = 0;
  for (let i = messages.length - 1; i >= 0 && messages[i]!.roomSequence > anchor; i--) count++;
  return count;
}

export function matchesSentDraft(
  draft: { text: string; editVersion?: number; tokens?: { address: string }[]; replyToMessageId?: string; uploads?: { id: string }[] },
  sent: { text: string; editVersion?: number; mentions?: string[]; replyToMessageId?: string; uploadIds?: string[] },
) {
  const uploads = draft.uploads ?? [];
  // selectedMentions sends an address only once, even if it occurs twice in the draft.
  const mentions = [...new Set(draft.tokens?.map(token => token.address))];
  return (draft.editVersion ?? 0) === (sent.editVersion ?? 0) &&
    draft.text === sent.text && draft.replyToMessageId === sent.replyToMessageId &&
    mentions.length === (sent.mentions?.length ?? 0) && mentions.every((address, i) => address === sent.mentions?.[i]) &&
    uploads.length === (sent.uploadIds?.length ?? 0) && uploads.every((file, i) => file.id === sent.uploadIds?.[i]);
}
