import { test } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import {
  assetContentKey, assetIndexKey, recentArtifactRooms, resolveMobileAsset, messagePhotoPreview,
  type AssetPreview, type AssetTarget,
} from "../src/protocol/mobile-offline-asset.js";

test("a message photo never falls back to a filename during loading, offline cache misses or a version change", () => {
  const target: AssetTarget = { roomId: "room", messageId: "message", fileId: "photo", name: "sample.jpg", extension: "jpg", sha256: "v1" };
  const photo: AssetPreview = { name: target.name, kind: "image", content: "/9j/AA==", mediaType: "image/jpeg", sha256: "v1" };
  assert.deepEqual(messagePhotoPreview(target), { kind: "loading" });
  assert.deepEqual(messagePhotoPreview(target, photo), { kind: "image", uri: "data:image/jpeg;base64,/9j/AA==" });
  for (const failed of [null, { ...photo, content: "" }, { ...photo, sha256: "v0" }, { ...photo, mediaType: "text/plain" },
    { ...photo, kind: "unsupported" as const }]) {
    assert.deepEqual(messagePhotoPreview(target, failed), { kind: "unavailable" });
  }
  const document = { ...target, extension: "txt", name: "notes.txt" };
  assert.deepEqual(messagePhotoPreview(document), { kind: "file" });
  assert.deepEqual(messagePhotoPreview(document, photo), { kind: "file" });
});

test("an offline app can open a persisted asset and loses it when the remote receipt changes", async () => {
  const folder = mkdtempSync(join(tmpdir(), "kteam-mobile-offline-assets-"));
  const path = join(folder, "cache.db");
  let db = new DatabaseSync(path);
  const target: AssetTarget = { roomId: "room", toolCallId: "tool", name: "fixture.md", sha256: "v1" };
  const key = assetContentKey(target);
  let calls = 0, online = true, allowed = true, failure: Error | undefined;
  let remote: AssetPreview = { name: "fixture.md", kind: "markdown", sha256: "v1", content: "# Original" };
  const source = {
    read: async () => {
      const row = db.prepare("SELECT value FROM assets WHERE id=?").get(key);
      return row ? JSON.parse(String(row.value)) : undefined;
    },
    remote: async () => { calls++; if (failure) throw failure; return remote; },
    write: async (value: AssetPreview) => {
      db.prepare("INSERT OR REPLACE INTO assets VALUES (?,?)").run(key, JSON.stringify(value));
    },
    remove: async () => { db.prepare("DELETE FROM assets WHERE id=?").run(key); },
    current: () => allowed,
    online: () => online,
  };
  try {
    db.exec("CREATE TABLE assets(id TEXT PRIMARY KEY,value TEXT NOT NULL)");
    assert.deepEqual(await resolveMobileAsset(target, source), { preview: remote, cached: false });
    db.close();
    db = new DatabaseSync(path);
    online = false;
    assert.deepEqual(await resolveMobileAsset(target, source), { preview: remote, cached: true });
    assert.equal(calls, 1);
    await assert.rejects(resolveMobileAsset({ ...target, sha256: "v2" }, source), /还没有保存/);
    assert.equal(calls, 1);

    online = true;
    failure = Error("请求超时，操作结果待核对");
    assert.equal((await resolveMobileAsset(target, source)).cached, true);
    failure = undefined;
    remote = { ...remote, sha256: "v2", content: "# Remote" };
    assert.equal((await resolveMobileAsset(target, source)).preview.content, "# Remote");
    failure = Error("generated_file_changed");
    await assert.rejects(resolveMobileAsset({ ...target, sha256: "v2" }, source), /generated_file_changed/);
    online = false;
    await assert.rejects(resolveMobileAsset(target, source), /还没有保存/);
    allowed = false;
    await assert.rejects(resolveMobileAsset(target, source), /无法访问/);
  } finally {
    db.close();
    rmSync(folder, { recursive: true, force: true });
  }
});

test("asset keys are scoped by room and message and prefetch prioritizes recent rooms", () => {
  const tool = { roomId: "a:b", toolCallId: "fixture", name: "artifact" };
  const attachment = { roomId: "a:b", messageId: "message", fileId: "fixture", extension: "md", name: "attachment" };
  assert.notEqual(assetContentKey(tool), assetContentKey(attachment));
  assert.notEqual(assetContentKey(attachment), assetContentKey({ ...attachment, messageId: "other" }));
  assert.notEqual(assetContentKey(tool), assetContentKey({ ...tool, roomId: "a" }));
  assert.notEqual(assetContentKey({ ...tool, toolCallId: "index" }), assetIndexKey(tool.roomId));
  const rooms = Array.from({ length: 8 }, (_, index) => ({
    roomId: String(index), lastMessage: { createdAt: new Date(index * 1000).toISOString() },
  }));
  assert.deepEqual(recentArtifactRooms(rooms, "0").map(room => room.roomId), ["0", "7", "6", "5"]);
});
