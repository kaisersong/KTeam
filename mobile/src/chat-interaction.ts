// Capture only deliberate rightward movement. Taps and vertical scrolls stay with the child.
export function edgeSwipe(startX: number, dx: number, dy: number, touches: number) {
  return touches === 1 && startX >= 0 && startX <= 24 && dx >= 10 && dx > Math.abs(dy) * 1.5;
}

export function canSubmitMessage(state: {
  ready: boolean; busy: boolean; offline: boolean; locked: boolean; pending: number;
  text: string; attachments: number;
}) {
  return state.ready && !state.busy && !state.offline && !state.locked && !state.pending &&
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
  draft: { text: string; replyToMessageId?: string; uploads?: { id: string }[] },
  sent: { text: string; replyToMessageId?: string; uploadIds?: string[] },
) {
  const uploads = draft.uploads ?? [];
  return draft.text === sent.text && draft.replyToMessageId === sent.replyToMessageId &&
    uploads.length === (sent.uploadIds?.length ?? 0) && uploads.every((file, i) => file.id === sent.uploadIds?.[i]);
}
