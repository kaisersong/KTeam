import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createRequire } from "node:module";
import { once } from "node:events";
import { build } from "esbuild";
import WebSocket, { WebSocketServer } from "ws";
import http from "node:http";
import { TeamStore } from "../src/service/team-store.js";
import { MobileDevices, mobilePairFingerprint } from "../src/mobile/devices.js";
import { MobileGateway } from "../src/mobile/gateway.js";

test("the actual phone transport pairs and retains revocation across reconnects", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "kt-phone-revoke-")),
    store = new TeamStore(root),
    devices = new MobileDevices(store);
  devices.configure({ action: "enable" });
  let releaseRead: (() => void) | undefined;
  let reading: (() => void) | undefined;
  const readStarted = new Promise<void>(resolve => { reading = resolve; });
  const gateway = new MobileGateway(devices, async (_principal, method) => {
    if (method === "blocked.read") {
      reading?.();
      await new Promise<void>(resolve => { releaseRead = resolve; });
    }
    return { ok: true };
  });
  (globalThis as any).__mobileTestInstallation = devices.installationId;
  const previous = globalThis.WebSocket,
    opened: string[] = [],
    sockets: WebSocket[] = [];
  let pair: any, phone: any, rejected: any;
  try {
    // Only the native discovery/crypto bindings are adapted; source transport,
    // WebSockets, Noise, device registry and gateway all execute unchanged.
    const compiled = await build({
      entryPoints: [resolve("mobile/src/transport.ts")],
      bundle: true,
      platform: "node",
      format: "cjs",
      write: false,
      alias: {
        "sodium-universal": "sodium-javascript",
        "sodium-native": "sodium-javascript",
      },
      plugins: [
        {
          name: "native-bindings",
          setup(b) {
            b.onResolve(
              { filter: /^(react-native-zeroconf|expo-crypto)$/ },
              (a) => ({ path: a.path, namespace: "native-binding" }),
            );
            b.onLoad({ filter: /.*/, namespace: "native-binding" }, (a) => ({
              contents:
                a.path === "react-native-zeroconf"
                  ? 'export default class {on(n,f){if(n==="resolved")this.resolved=f} scan(){this.resolved?.({txt:{installationId:globalThis.__mobileTestInstallation},port:1,addresses:Array.from({length:12},(_,i)=>"127.0.0."+(i+2))})} stop(){} removeAllListeners(){}}'
                  : 'import{createHash,randomUUID}from"node:crypto";export{randomUUID};export const CryptoDigestAlgorithm={SHA256:"sha256"};export async function digestStringAsync(algorithm,value){return createHash(algorithm).update(value).digest("hex")}',
            }));
          },
        },
      ],
    });
    const file = join(root, "phone.cjs");
    writeFileSync(file, compiled.outputFiles[0]!.contents);
    const { MobileConnection, pairingComputer } = createRequire(
      import.meta.url,
    )(file);
    globalThis.WebSocket = class extends WebSocket {
      constructor(url: any, protocols: any, options: any) {
        super(url, protocols, options);
        opened.push(String(url));
        sockets.push(this);
      }
    } as any;
    await gateway.start();
    const { payload } = devices.invite(gateway.port),
      url = "ws://127.0.0.1:" + gateway.port + "/mobile/connect";
    const candidate = pairingComputer({
      ...payload,
      relay: url,
      endpoints: [url, "ws://127.0.0.1:1/mobile/connect"],
    });
    const hidden =
      "wss://relay.kaihub.space/mobile/connect?installationId=" +
      payload.installationId;
    const direct = new MobileConnection({
      ...candidate,
      relay: "ws://127.0.0.1:1/mobile/connect",
      endpoints: ["ws://127.0.0.1:9/mobile/connect", url],
      lastEndpoint: hidden,
    });
    const beforeDirect = opened.length;
    await direct.connect();
    const directOpened = opened.slice(beforeDirect);
    assert.equal(
      directOpened.some((item) => item.includes("kaihub")),
      false,
      "an undeclared relay must not be dialed",
    );
    assert.equal(directOpened.at(-1), url);
    assert.equal(direct.computer.lastEndpoint, url);
    direct.close();
    const relayFirst = new MobileConnection({
      ...candidate,
      relay: "ws://127.0.0.1:1/mobile/connect",
      endpoints: [url],
      lastEndpoint: "ws://127.0.0.1:1/mobile/connect",
    });
    const beforeRelay = opened.length;
    await relayFirst.connect();
    const relayOpened = opened.slice(beforeRelay);
    assert.equal(relayOpened[0], "ws://127.0.0.1:1/mobile/connect");
    assert.equal(relayOpened.includes(url), true);
    assert.equal(relayFirst.computer.lastEndpoint, url);
    relayFirst.close();
    await t.test("a scan retries a transient LAN failure and completes a slow authenticated handshake", async () => {
      const server = http.createServer();
      const webSockets = new WebSocketServer({ noServer: true });
      let upgrades = 0;
      let delayed: ReturnType<typeof setTimeout> | undefined;
      server.on("upgrade", (request, socket, head) => {
        if (++upgrades === 1) {
          socket.end("HTTP/1.1 503 Service Unavailable\r\nConnection: close\r\n\r\n");
          return;
        }
        webSockets.handleUpgrade(request, socket, head, peer => {
          peer.pause();
          delayed = setTimeout(() => {
            gateway.accept(peer);
            peer.resume();
          }, 1750);
        });
      });
      await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
      const port = (server.address() as { port: number }).port;
      const address = `ws://127.0.0.1:${port}/mobile/connect`;
      delete (globalThis as any).__mobileTestInstallation;
      const scan = new MobileConnection({ ...candidate, endpoints: [address], relay: undefined });
      (globalThis as any).__mobileTestInstallation = devices.installationId;
      try {
        await scan.connect();
        assert.equal(upgrades, 2);
        assert.equal(scan.computer.lastEndpoint, address);
      } finally {
        scan.close();
        clearTimeout(delayed);
        for (const peer of webSockets.clients) peer.terminate();
        await new Promise<void>((resolve) => server.close(() => resolve()));
        webSockets.close();
      }
    });
    await t.test("a rejected invitation does not retry or fall through to another route", async () => {
      const invalid = new MobileConnection({ ...candidate, credentialId: `${payload.inviteId}-expired` });
      const before = opened.length;
      try {
        await assert.rejects(invalid.connect(), /mobile_auth_required/);
        assert.equal(opened.length, before + 1);
      } finally {
        invalid.close();
      }
    });
    const stalled = http.createServer();
    let stalledSocket: any;
    const stalledSockets = new Set<any>();
    const arrived = new Promise<void>((resolve) =>
      stalled.on("upgrade", (_req, socket) => {
        stalledSockets.add(socket);
        stalledSocket = socket;
        resolve();
      }),
    );
    await new Promise<void>((resolve) =>
      stalled.listen(0, "127.0.0.1", resolve),
    );
    const port = (stalled.address() as any).port;
    const cancelled = new MobileConnection({
      ...candidate,
      relay: "ws://127.0.0.1:" + port + "/mobile/connect",
      endpoints: ["ws://127.0.0.1:" + port + "/mobile/connect", url],
    });
    const beforeCancel = opened.length;
    try {
      const connecting = cancelled.connect();
      const failure = assert.rejects(
        connecting,
        /连接已断开|连接中断|网络连接失败/,
      );
      await arrived;
      cancelled.close();
      await failure;
      assert.equal(
        opened.length,
        beforeCancel + 1,
        "cancelling an in-flight scan must not try another address",
      );
      await assert.rejects(cancelled.connect(), /连接已断开/);
      let remembered: string | undefined;
      const recovering = new MobileConnection({ ...candidate,
        lastEndpoint: "ws://127.0.0.1:" + port + "/mobile/connect", relay: url },
        (c: any) => { remembered = c.lastEndpoint; });
      try {
        const started = Date.now();
        await recovering.connect();
        assert.ok(Date.now() - started < 2500, "stale last route must not incur a six-second LAN wait");
        assert.equal(remembered, url, "successful route must replace stale remembered route");
      } finally { recovering.close(); }
    } finally {
      cancelled.close();
      for (const socket of stalledSockets) socket.destroy();
      await new Promise<void>((resolve) => stalled.close(() => resolve()));
    }
    pair = new MobileConnection(candidate);
    await pair.connect();
    assert.equal(
      (await pair.call("pair", { name: "transport-test" })).pending,
      true,
    );
    devices.configure({
      action: "approve",
      id: payload.inviteId,
      fingerprint: mobilePairFingerprint(candidate.key.publicKey),
    });
    const credential = await pair.call("pair", { name: "transport-test" });
    await pair.call("pair", { action: "finish" });
    pair.close();
    const saved = {
      ...candidate,
      credentialId: credential.deviceId,
      secret: credential.secret,
    };
    phone = new MobileConnection({ ...saved, relay: url });
    await phone.connect();
    assert.equal((await phone.call("hello")).ok, true);
    const connectedCount = opened.length;
    await phone.connect();
    assert.equal(opened.length, connectedCount, "an authenticated ready connection must be reused");
    assert.equal(opened.some(url => /127\.0\.0\.(?:[2-9]|1[0-3]):1\//.test(url)), false,
      "reachable relay must precede stale discovery addresses");
    const blocked = phone.call("blocked.read");
    const stopped = assert.rejects(blocked, /连接已断开/);
    await readStarted;
    await phone.checkAlive(0);
    assert.equal(sockets.length, connectedCount, "a heartbeat bypasses a queued request and reuses the authenticated socket");
    const closeStart = Date.now();
    phone.close();
    await stopped;
    assert.ok(Date.now() - closeStart < 500, "cancelled requests must not wait for the 30-second RPC timeout");
    releaseRead?.();
    phone = new MobileConnection({ ...saved, relay: url });
    await phone.connect();
    assert.equal((await phone.call("hello")).ok, true);
    const halfOpen = sockets.at(-1)!;
    halfOpen.pause();
    const beforeProbe = opened.length;
    try {
      await phone.checkAlive(0);
      assert.equal(phone.isReady, true, "one missed probe must leave a slow connection open");
      halfOpen.resume();
      assert.equal((await phone.call("hello")).ok, true);
      assert.equal(opened.length, beforeProbe, "an authenticated response must keep the original socket");
      halfOpen.pause();
      await phone.checkAlive(0);
      assert.equal(phone.isReady, true, "a successful response must reset the missed-probe count");
      await assert.rejects(phone.checkAlive(0), /请求超时/);
      assert.equal(phone.isReady, false);
      await phone.connect();
      assert.equal((await phone.call("hello")).ok, true);
      assert.equal(opened.at(-1), url);
      assert.ok(opened.length <= beforeProbe + 2, "the known route must remain a fallback after the first alternative");
    } finally {
      halfOpen.resume();
    }
    const interrupted = sockets.at(-1)!;
    const interruptedClose = once(interrupted, "close");
    interrupted.close(4401, "connection refused");
    await interruptedClose;
    assert.equal(phone.isReady, false);
    await phone.connect();
    assert.equal((await phone.call("hello")).ok, true);
    const activePhoneSocket = sockets.at(-1)!;
    await t.test("a recently interrupted route yields to a reachable alternative", async () => {
      const alternative = new WebSocketServer({ host: "127.0.0.1", port: 0 });
      await once(alternative, "listening");
      alternative.on("connection", peer => gateway.accept(peer));
      const address = `ws://127.0.0.1:${(alternative.address() as { port: number }).port}/mobile/connect`;
      const routed = new MobileConnection({ ...saved, lastEndpoint: url, endpoints: [url, address], relay: undefined });
      try {
        await routed.connect();
        assert.equal(opened.at(-1), url);
        const lost = sockets.at(-1)!;
        const ended = once(lost, "close");
        lost.close(4401, "connection refused");
        await ended;
        await routed.connect();
        assert.equal(opened.at(-1), address);
        assert.equal((await routed.call("hello")).ok, true);
      } finally {
        routed.close();
        for (const peer of alternative.clients) peer.terminate();
        await new Promise<void>(resolve => alternative.close(() => resolve()));
      }
    });
    const closed = once(activePhoneSocket, "close");
    devices.configure({ action: "revoke", id: credential.deviceId });
    gateway.reconcile();
    await closed;
    const before = opened.length;
    await assert.rejects(phone.call("hello"), /mobile_device_revoked/);
    await assert.rejects(phone.connect(), /mobile_device_revoked/);
    assert.equal(
      opened.length,
      before,
      "idle revocation must not start a new socket or fall through to offline",
    );
    rejected = new MobileConnection({ ...saved, relay: url });
    await assert.rejects(rejected.connect(), /mobile_device_revoked/);
    assert.equal(
      opened.length,
      before + 1,
      "a rejected identity must not try a second route",
    );
  } finally {
    releaseRead?.();
    delete (globalThis as any).__mobileTestInstallation;
    pair?.close();
    phone?.close();
    rejected?.close();
    globalThis.WebSocket = previous;
    await gateway.close();
    store.close();
    rmSync(root, { recursive: true, force: true });
  }
});
