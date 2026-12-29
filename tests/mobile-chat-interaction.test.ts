import assert from "node:assert/strict";
import { test } from "node:test";
import { build } from "esbuild";

const bundle = await build({
  entryPoints: ["mobile/src/chat-interaction.ts"], bundle: true, platform: "node", format: "esm", write: false,
});
const { availableDetailSections, canSubmitMessage, composerLineHeight, composerMaxHeight, DraftQueue, edgeSwipe, incomingCount, insertMention, matchesSentDraft, memberQuery, mobileMethodUnavailable } = await import(
  "data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0]!.contents).toString("base64")
) as typeof import("../mobile/src/chat-interaction.js");

test("only an explicit method refusal limits search or details, not a failed read or an access change", () => {
  assert.equal(mobileMethodUnavailable(new Error("mobile_method_forbidden")), true);
  for (const reason of ["mobile_device_revoked", "team_scope_changed", "mobile_disconnected", "mobile_operation_unknown", "timeout"]) {
    assert.equal(mobileMethodUnavailable(new Error(reason)), false);
  }
  assert.equal(mobileMethodUnavailable({message:"mobile_method_forbidden"}), false);
});

test("an older host keeps tasks, local note drafts and unconfirmed saves reachable", () => {
  assert.deepEqual(availableDetailSections(true, false, false), ["任务"]);
  for (const [draft,pending] of [[true,false],[false,true],[true,true]] as const) {
    assert.deepEqual(availableDetailSections(true, draft, pending), ["任务","共享纪要"]);
  }
  assert.deepEqual(availableDetailSections(false, false, false), ["任务","共享纪要","置顶","成员"]);
});

test("a short composer can show four complete lines with the keyboard open and respects font scale", () => {
  assert.equal(composerMaxHeight(372, 1), 16 + 4 * composerLineHeight);
  assert.equal(composerMaxHeight(372, 2), 16 + 2 * composerLineHeight * 2);
  assert.equal(composerMaxHeight(844, 1), 16 + 6 * composerLineHeight);
  assert.ok(composerMaxHeight(150, 1) >= 44);
});

test("inserting a member at the caret preserves the rest of the message and the other recipients", () => {
  const north = {address:"agent://kteam.local/north", name:"华北"};
  const south = {address:"agent://kteam.local/south", name:"华南"};
  const text = "📌 @华 请核对 @华北 的清单。";
  const old = { ...north, start:text.indexOf("@华北"), end:text.indexOf("@华北")+3 };
  const cursor = text.indexOf(" 请");
  assert.equal(memberQuery(text,{start:cursor-1,end:cursor},[old]),undefined);
  assert.equal(memberQuery(text,{start:old.end,end:old.end},[old]),undefined);
  const query = memberQuery(text,{start:cursor,end:cursor},[old]);
  assert.equal(query?.query,"华");
  const next = insertMention(text,query!,south,[old]);
  assert.equal(next.text,"📌 @华南 请核对 @华北 的清单。");
  assert.equal(next.text.slice(next.cursor),"请核对 @华北 的清单。");
  assert.deepEqual(next.tokens.map(t=>[t.address,next.text.slice(t.start,t.end)]),[
    [north.address,"@华北"], [south.address,"@华南"],
  ]);
  const atStart = insertMention("@保留后文",{start:0,end:1},north,[]);
  assert.equal(atStart.text,"@华北 保留后文");
  assert.equal(atStart.text.slice(atStart.cursor),"保留后文");
  assert.equal(memberQuery(atStart.text,{start:atStart.cursor,end:atStart.cursor},atStart.tokens),undefined);
});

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
  assert.ok(canSubmitMessage({ ...ready, text:"长".repeat(32_768) }));
  assert.ok(!canSubmitMessage({ ...ready, text:"长".repeat(32_769) }));
  assert.ok(canSubmitMessage({ ...ready, text:"长".repeat(24_000), attachments:1 }));
  assert.ok(!canSubmitMessage({ ...ready, text:"长".repeat(24_001), attachments:1 }));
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

test("typing the same text again or changing a mention preserves the newer draft on receipt", () => {
  const text = "@物流复核员 确认清单";
  const token = { address: "agent://kteam.local/north" };
  const sent = { text, editVersion: 3, mentions: [token.address] };
  const draft = { text, editVersion: 3, tokens: [token] };
  assert.ok(matchesSentDraft(draft, sent));
  assert.ok(matchesSentDraft({ ...draft, tokens: [token, token] }, sent));
  assert.ok(!matchesSentDraft({ ...draft, editVersion: 5 }, sent));
  assert.ok(!matchesSentDraft({ ...draft, tokens: [] }, sent));
  assert.ok(!matchesSentDraft({ ...draft, tokens: [{address:"agent://kteam.local/south"}] }, sent));
  assert.ok(!matchesSentDraft(draft, { text, mentions: sent.mentions }));
  assert.ok(matchesSentDraft({ text, tokens:[token] }, { text, mentions: sent.mentions }));
});
