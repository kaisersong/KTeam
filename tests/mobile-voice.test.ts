import assert from "node:assert/strict";
import { test } from "node:test";
import { setTimeout as wait } from "node:timers/promises";
import { build } from "esbuild";
import { MobileWriteGate, performMobileCall } from "../src/protocol/mobile-write-entry.js";
import { ResponseBarrier } from "../src/protocol/mobile-authority.js";

const bundle = await build({
  entryPoints: ["mobile/src/voice-turns.ts"], bundle: true, platform: "node", format: "esm", write: false,
});
const { VoiceTurns, voiceReply } = await import(
  "data:text/javascript;base64," + Buffer.from(bundle.outputFiles[0]!.contents).toString("base64")
) as typeof import("../mobile/src/voice-turns.js");

const silence = Buffer.alloc(3200).toString("base64");
const samples = Buffer.alloc(3200);
for (let i = 0; i < 1600; i++) samples.writeInt16LE(Math.round(3000 * Math.sin(i / 8)), 2 * i);
const speech = samples.toString("base64");

function capture(finish: () => Promise<string>) {
  const sent: string[] = [], previews: string[] = [], packets: number[] = [], errors: unknown[] = [];
  let interrupts = 0;
  const turns = new VoiceTurns({
    request: async packet => {
      if (packet.action === "start") return { id: "id" };
      packets.push(packet.sequence!);
      return { text: packet.action === "finish" ? await finish() : "临时文字" };
    },
    submit: async text => { sent.push(text); },
    update: (_, preview) => { previews.push(preview); },
    interrupt: () => { interrupts++; },
    fail: error => errors.push(error),
  });
  const talk = () => {
    turns.push(speech, true);
    turns.push(speech, true);
    for (let i = 0; i < 7; i++) turns.push(silence, false);
  };
  return { turns, talk, sent, errors, previews, packets, interrupts: () => interrupts };
}

test("duplex: silence stays local, onset interrupts, only final speech sends and a second turn can start", async () => {
  const c = capture(async () => "请查日程");
  for (let i = 0; i < 20; i++) c.turns.push(silence, true);
  assert.equal(c.interrupts(), 0);
  assert.deepEqual(c.packets, []);
  c.talk();
  assert.equal(c.interrupts(), 1);
  await wait(0);
  assert.ok(c.previews.includes("临时文字"));
  assert.deepEqual(c.sent, ["请查日程"]);
  assert.deepEqual(c.packets, Array.from({ length: 11 }, (_, i) => i));
  c.talk();
  assert.ok(!c.turns.mayPlay(1));
  await wait(0);
  assert.equal(c.sent.length, 2);
  assert.ok(c.turns.mayPlay(2));
  c.turns.close();
});

test("echo, no speech, and a late final after hangup cannot send", async () => {
  let mode = 0;
  const c = capture(async () => {
    if (mode++ === 0) return "今天，多云。";
    if (mode === 2) throw Error("voice_no_speech");
    await wait(10);
    return "这句不应发送";
  });
  c.turns.speaking("今天多云，明天晴");
  c.talk();
  await wait(0);
  c.talk();
  await wait(0);
  c.talk();
  await wait(0);
  c.turns.close();
  await wait(20);
  assert.deepEqual(c.errors, []);
  assert.deepEqual(c.sent, []);
  assert.equal(mode, 3);
});

test("failure stops capture without replaying any partial", async () => {
  const c = capture(async () => { throw Error("integration_changed"); });
  c.talk();
  await wait(0);
  c.talk();
  assert.equal(c.errors.length, 1);
  assert.equal(c.interrupts(), 1);
  assert.deepEqual(c.sent, []);
});

test("playback matches the current voice origin, result and room", () => {
  const jobs = [{ originId: "o", roomId: "r", results: [{ messageId: "reply" }] }];
  const response = { messageId: "reply", roomId: "r", sender: { kind: "agent" } };
  const messages = [{ ...response, roomId: "other" }, { ...response, sender: { kind: "user" } }, response];
  assert.equal(voiceReply("r", "old", jobs, messages), undefined);
  assert.equal(voiceReply("r", "o", jobs, messages), response);
});

test("a locked phone cannot forward PCM even on an open connection", async () => {
  const gate = new MobileWriteGate();
  gate.lock();
  let requests = 0;
  await assert.rejects(performMobileCall({
    method: "voice.stream", gate, barrier: new ResponseBarrier(), sameComputer: true, payload: {},
    transport: { isReady: true, connect: async () => {}, call: async () => ++requests },
  }));
  assert.equal(requests, 0);
});
