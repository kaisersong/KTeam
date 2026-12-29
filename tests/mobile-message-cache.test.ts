import { test } from "node:test";
import assert from "node:assert/strict";
import { mergeMessages, visibleRooms } from "../src/protocol/mobile-message-cache.js";
import { mobileGroupMemberIds, mobileHistoryBefore, mobileOverviewVersions, mobileRecentMessages, mobileReconnectDue, mobileRetryDelay, mobileRoomReadCursor, reconcileMobileRoom } from "../src/protocol/mobile-sync.js";

test("group portraits use active Bot IDs from both complete and legacy member rows", () => {
  const agent = (logicalAgentId: string, status?: string) => ({ status, subject: { kind: "agent", logicalAgentId } });
  assert.deepEqual(mobileGroupMemberIds([
    agent("one", "active"), { subject: { kind: "user" } }, agent("retired", "removed"), agent("two"), agent("one"),
  ]), ["one", "two"]);
});
test("unchanged polling preserves message and array identity, older pages and updates merge without losing history", () => {
  const rows = Array.from({ length: 400 }, (_, i) => ({
    messageId: String(i),
    roomSequence: i + 1,
    text: "message " + i,
  }));
  assert.equal(mergeMessages(rows, []), rows);
  assert.equal(
    mergeMessages(
      rows,
      rows.slice(-100).map((m) => ({ ...m })),
    ),
    rows,
  );
  const result = mergeMessages(rows, [
    { ...rows[399], text: "edited" },
    { messageId: "400", roomSequence: 401, text: "new" },
  ]);
  assert.equal(result.length, 401);
  assert.equal(result[0], rows[0]);
  assert.notEqual(result[399], rows[399]);
  assert.equal(rows[399]!.text, "message 399");
  const older = mergeMessages(result, [
    { messageId: "older", roomSequence: 0, text: "old" },
  ]);
  assert.equal(older[0].messageId, "older");
  assert.equal(older[1], rows[0]);
});
test("cached peer conversations are excluded while user direct, assistant and group conversations remain", () => {
  const rooms = [
    { kind: "peer", roomId: "private" },
    { kind: "direct", roomId: "human" },
    { kind: "assistant", roomId: "assistant" },
    { kind: "group", roomId: "group" },
  ];
  assert.deepEqual(
    visibleRooms(rooms).map((r) => r.roomId),
    ["human", "assistant", "group"],
  );
  assert.equal(rooms.length, 4);
});

test("incremental room reads replace remote versions while cursor resets remove stale local projections", () => {
  const latest = { messageId: "retained", roomSequence: 2, text: "cached" };
  const previous = {
    cursor: "stored",
    messages: [{ messageId: "old", roomSequence: 1 }, latest],
    work: { jobs: [{ id: "cached" }] },
    members: [{ id: "cached" }],
  };
  const edited = { ...latest, text: "remote" };
  const incremental = reconcileMobileRoom(previous, {
    cursor: "next", reset: false, messages: { messages: [edited] },
  });
  assert.deepEqual(incremental.messages, [previous.messages[0], edited]);
  assert.equal(incremental.work, previous.work);
  assert.equal(incremental.cursor, "next");
  const mark={messageId:edited.messageId,pinned:true,reactions:["👍"],updatedAt:"2026-11-01T00:00:00Z"};
  const marked=reconcileMobileRoom(incremental,{
    cursor:"marked",reset:false,messages:{messages:[]},shared:{messageState:[mark]},
  });
  assert.deepEqual(marked.marks,[mark]);
  assert.equal(reconcileMobileRoom(marked,{cursor:"later",reset:false,messages:{messages:[]}}).marks,marked.marks);
  assert.equal(reconcileMobileRoom(marked,{cursor:"other",reset:true,messages:{messages:[]}}).marks,undefined);
  const reset = reconcileMobileRoom(previous, {
    cursor: "new-host", reset: true, messages: { messages: [edited] }, settings: { members: [] },
  });
  assert.deepEqual(reset, { cursor: "new-host", messages: [edited], members: [], work: undefined });

  const recent = mobileRecentMessages(Array.from({ length: 150 }, (_, i) => ({ text: String(i) })));
  assert.deepEqual([recent.length, recent[0]?.text, recent.at(-1)?.text], [100, "50", "149"]);
  assert.equal(mobileRecentMessages(Array.from({ length: 10 }, () => ({ text: "x".repeat(200000) }))).length, 3);
  assert.deepEqual(mobileOverviewVersions({ rooms: { value: [], version: "room-version" }, bots: { value: [] } }), { rooms: "room-version" });
  assert.deepEqual([1, 2, 3, 10].map(mobileRetryDelay), [1000, 2000, 4000, 20000]);
});

test("an empty restored transcript starts from the remote tail before resuming a cursor", () => {
  const cached = { cursor: "saved", messages: [] };
  assert.equal(mobileRoomReadCursor(cached, false), undefined);
  assert.equal(mobileRoomReadCursor(cached, true), "saved");
  assert.equal(mobileRoomReadCursor({ ...cached, messages: [{ roomSequence: 80 }] }, false), "saved");
});

test("history pages advance over hidden messages and stop at the beginning", () => {
  assert.equal(mobileHistoryBefore({ messages: [], fromSequence: 95, hasMoreBefore: true }, 100), 95);
  assert.equal(mobileHistoryBefore({ messages: [{ roomSequence: 98 }], fromSequence: 95, hasMoreBefore: true }, 100), 95);
  assert.equal(mobileHistoryBefore({ messages: [{ roomSequence: 98 }], hasMoreBefore: true }, 100), 98);
  assert.equal(mobileHistoryBefore({ messages: [], fromSequence: 100, hasMoreBefore: true }, 100), undefined);
  assert.equal(mobileHistoryBefore({ messages: [{ roomSequence: 1 }], fromSequence: 1, hasMoreBefore: false }, 100), undefined);
});

test("automatic reconnect observes backoff and stops after four failed attempts", () => {
  assert.equal(mobileReconnectDue(0, 0, 0), true);
  assert.equal(mobileReconnectDue(3, 5000, 4999), false);
  assert.equal(mobileReconnectDue(3, 5000, 5000), true);
  assert.equal(mobileReconnectDue(4, 5000, 60000), false);
});
