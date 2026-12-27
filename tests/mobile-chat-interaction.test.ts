import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

const bundle = await build({
  entryPoints: ["mobile/src/chat-interaction.ts"], bundle: true, platform: "node", format: "esm", write: false,
});
const { canSubmitMessage, DraftQueue, edgeSwipe, incomingCount, matchesSentDraft } = await import(
  "data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0]!.contents).toString("base64")
) as typeof import("../mobile/src/chat-interaction.js");

test("edge back leaves taps, vertical scrolls, off-edge and multi-touch gestures alone", () => {
  assert.ok(edgeSwipe(12, 48, -10, 1));
  assert.ok(!edgeSwipe(10, 4, 1, 1));
  assert.ok(!edgeSwipe(10, 48, 60, 1));
  assert.ok(!edgeSwipe(26, 48, 0, 1));
  assert.ok(!edgeSwipe(10, -48, 0, 1));
  assert.ok(!edgeSwipe(10, 48, 0, 2));
});

test("send availability respects recovery, write authority, pending results and empty messages", () => {
  const ready = { ready: true, busy: false, locked: false, offline: false, pending: 0, text: "你好", attachments: 0 };
  assert.ok(canSubmitMessage(ready));
  assert.ok(canSubmitMessage({ ...ready, text: "", attachments: 1 }));
  for (const blocked of [{ ready: false }, { locked: true }, { busy: true }, { pending: 1 }, { offline: true }, { text: "  " }]) {
    assert.ok(!canSubmitMessage({ ...ready, ...blocked }));
  }
});

test("leaving immediately flushes only the latest edit, ordered before reopen and later saves", async () => {
  const queue = new DraftQueue();
  const events: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>(resolve => { release = resolve; });
  queue.schedule(async () => { events.push("old"); });
  queue.schedule(async () => { await gate; events.push("A"); });
  const leaving = queue.flush();
  queue.schedule(async () => { events.push("B"); });
  const reopening = queue.flush().then(() => events.push("read"));
  await Promise.resolve();
  assert.deepEqual(events, []);
  release();
  await leaving;
  await reopening;
  await queue.flush();
  assert.deepEqual(events, ["A", "B", "read"]);
});

test("a failed save does not prevent the next room from persisting", async () => {
  const queue = new DraftQueue();
  queue.schedule(async () => { throw Error("cache unavailable"); });
  await queue.flush();
  let saved = false;
  queue.schedule(async () => { saved = true; });
  await queue.flush();
  assert.ok(saved);
});

test("reading history counts only loaded arrivals and ignores older pages, gaps and repeated snapshots", () => {
  const rows = [1, 4, 7, 10, 14].map(roomSequence => ({ roomSequence }));
  assert.equal(incomingCount(rows, undefined), 0);
  assert.equal(incomingCount(rows, 14), 0);
  assert.equal(incomingCount(rows, 7), 2);
  assert.equal(incomingCount(rows.slice(2), 7), 2);
});

test("a delayed send receipt clears only the same text, reply and attachments before reopening", async () => {
  const sent = { text: "你好", replyToMessageId: "m", uploadIds: ["a"] };
  const draft = { text: "你好", replyToMessageId: "m", uploads: [{ id: "a" }] };
  assert.ok(!matchesSentDraft({ ...draft, text: "下一句" }, sent));
  assert.ok(!matchesSentDraft({ ...draft, replyToMessageId: "other" }, sent));
  assert.ok(!matchesSentDraft({ ...draft, uploads: [{ id: "b" }] }, sent));
  const queue = new DraftQueue();
  let stored: typeof draft | undefined;
  queue.schedule(async () => { stored = draft; });
  void queue.enqueue(async () => {
    assert.ok(stored);
    if (matchesSentDraft(stored, sent)) stored = undefined;
  });
  await queue.flush();
  assert.equal(stored, undefined);
});
