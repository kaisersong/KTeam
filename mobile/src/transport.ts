import { Buffer } from "buffer";
import Zeroconf from "react-native-zeroconf";
import * as Crypto from "expo-crypto";
import { type mobilePairConfirmation } from "../../src/protocol/mobile-pairing";
import {
  MobileHandshake,
  MobileFrames,
  mobileB64,
  mobileBytes,
  newMobileKeypair,
  type MobileKeypair,
} from "../../src/protocol/mobile-wire";
import {
  mobileConnectPlan,
  mobileDialOrder,
} from "../../src/protocol/mobile-routes";
export type Computer = {
  installationId: string;
  computerName: string;
  publicKey: string;
  credentialId: string;
  secret: string;
  endpoints: string[];
  relay?: string;
  lastEndpoint?: string;
  epoch?: number;
  appliedRevokeSeq?: number;
  authorityLocked?: boolean;
  allowApprovals?: boolean;
  allowTaskReview?: boolean;
  key: { publicKey: string; secretKey: string };
};
export type Invitation = {
  v: 1;
  product: "kteam";
  installationId: string;
  computerName: string;
  publicKey: string;
  inviteId: string;
  secret: string;
  expiresAt: number;
  endpoints: string[];
  relay?: string;
  confirmation?: typeof mobilePairConfirmation;
};
export function parseInvitation(value: string): Invitation {
  let p: any;
  try {
    const u = new URL(value.trim());
    if (u.protocol !== "kteam:" || u.hostname !== "pair") throw Error();
    const s = u.searchParams.get("data")!;
    if (s.length > 10000) throw Error();
    p = JSON.parse(
      Buffer.from(s.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString(),
    );
  } catch {
    throw Error("配对链接无效");
  }
  if (
    !p || p.v !== 1 ||
    p.product !== "kteam" ||
    typeof p.computerName !== "string" ||
    typeof p.publicKey !== "string" ||
    typeof p.secret !== "string" ||
    typeof p.installationId !== "string" ||
    !Number.isSafeInteger(p.expiresAt) ||
    p.expiresAt < Date.now() ||
    p.expiresAt > Date.now() + 130000 ||
    typeof p.inviteId !== "string" || !p.inviteId.startsWith("invite-") ||
    !Array.isArray(p.endpoints) ||
    p.endpoints.length > 16
  )
    throw Error("二维码已过期或版本不兼容");
  try {
    if (mobileBytes(p.publicKey, 32).length !== 32 || mobileBytes(p.secret, 32).length !== 32)
      throw Error("配对密钥无效");
  } catch {
    throw Error("配对密钥无效");
  }
  for (const address of [...p.endpoints, ...(p.relay ? [p.relay] : [])]) {
    if (typeof address !== "string") throw Error("连接地址无效");
    let u: URL;
    try { u = new URL(address); } catch { throw Error("连接地址无效"); }
    if (
      !["ws:", "wss:"].includes(u.protocol) ||
      u.username ||
      u.password ||
      u.hash
    )
      throw Error("连接地址无效");
  }
  return p;
}
export function pairingComputer(p: Invitation, key: MobileKeypair = newMobileKeypair()): Computer {
  return {
    installationId: p.installationId,
    computerName: p.computerName,
    publicKey: p.publicKey,
    credentialId: p.inviteId,
    secret: p.secret,
    endpoints: p.endpoints,
    relay: p.relay,
    key: {
      publicKey: mobileB64(key.publicKey),
      secretKey: mobileB64(key.secretKey),
    },
  };
}
export class MobileConnection {
  private socket?: WebSocket;
  private frames?: MobileFrames;
  private pending = new Map<
    string,
    {
      resolve: (v: any) => void;
      reject: (e: Error) => void;
      timer: ReturnType<typeof setTimeout>;
    }
  >();
  private closed = false;
  private ready = false;
  private cancelOpen?: () => void;
  get isReady() { return this.ready && !this.closed; }
  private lastReceivedAt = 0;
  private receivedFrames = 0;
  private missedProbes = 0;
  private connectedRoute?: string;
  private interruptedRoute?: { address: string; retryAfter: number };
  private routeGeneration = 0;
  private authorityError?: Error;
  private connecting?: Promise<void>;
  private probing?: Promise<void>;
  private discovery?: Zeroconf;
  private discovered: string[] = [];
  preferRelay = false;
  constructor(
    readonly computer: Computer,
    private onRouteUpdate?: (c: Computer) => void,
    private onAuthority?: (event: {
      type: "close" | "ready" | "revoke";
      code?: number;
      installationId?: string;
      deviceId?: string;
      epoch?: number;
      allowApprovals?: boolean;
      allowTaskReview?: boolean;
      seq?: number;
    }) => void,
    private onDisconnect?: (code?: string) => void,
  ) {
    this.discovery = new Zeroconf();
    this.discovery.on("resolved", (s: any) => {
      if (
        s.txt?.installationId !== computer.installationId ||
        !Number.isInteger(s.port)
      )
        return;
      this.discovered = s.addresses
        .filter((a: string) => /^\d+\.\d+\.\d+\.\d+$/.test(a))
        .map((a: string) => "ws://" + a + ":" + s.port + "/mobile/connect");
    });
    this.discovery.on("error", () => {});
    this.discovery.scan({
      type: "kteam-mobile",
      protocol: "tcp",
      domain: "local.",
    });
  }
  async connect() {
    if (this.closed) throw Error("连接已断开");
    if (this.authorityError) throw this.authorityError;
    if (this.ready) return;
    if (!this.connecting) {
      const task = this.connectRoutes(this.routeGeneration).finally(() => {
        if (this.connecting === task) this.connecting = undefined;
      });
      this.connecting = task;
    }
    return this.connecting;
  }
  private async connectRoutes(generation: number) {
    let last: unknown;
    const pairing = this.computer.credentialId.startsWith("invite-");
    const started = Date.now();
    const deadline = started + (pairing ? 25000 : 15000);
    const attempted = new Set<string>();
    let retrying = false;
    while (Date.now() < deadline) {
      if (this.closed || generation !== this.routeGeneration) throw Error("连接已断开");
      const plan = mobileConnectPlan(this.computer, this.discovered);
      const remainingRoutes = mobileDialOrder(plan, this.preferRelay).filter(value => !attempted.has(value));
      const recentlyInterrupted = this.interruptedRoute && Date.now() < this.interruptedRoute.retryAfter ? this.interruptedRoute.address : undefined;
      const preferred = remainingRoutes[0];
      const otherRoute = plan.relay !== preferred && plan.relay && remainingRoutes.includes(plan.relay) ? plan.relay : remainingRoutes[1];
      // Give the other route one chance, then retain the interrupted route as a fallback.
      const address = !attempted.size && preferred === recentlyInterrupted ? otherRoute ?? preferred : preferred;
      if (!address) {
        if (!pairing || retrying) break;
        // The first scan may prompt for local-network access while iOS is opening a socket.
        const delay = started + 2200 - Date.now();
        if (delay > 0) await new Promise<void>(resolve => setTimeout(resolve, delay));
        retrying = true;
        attempted.clear();
        continue;
      }
      attempted.add(address);
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      try {
        const dialTimeout = address.startsWith("wss:") ? 8000 : retrying ? 3200 : 1400;
        await this.open(address, dialTimeout, deadline, generation);
        if (this.closed || generation !== this.routeGeneration) throw Error("连接已断开");
        if (this.computer.lastEndpoint !== address) {
          this.computer.lastEndpoint = address;
          this.onRouteUpdate?.(this.computer);
        }
        return;
      } catch (e) {
        last = e;
        if (this.closed || generation !== this.routeGeneration) throw Error("连接已断开");
        this.dropSocket();
        if (this.authorityError) throw this.authorityError;
        if (e instanceof Error && ["mobile_host_key_changed", "mobile_authority_unproven", "电脑身份不一致"].includes(e.message)) {
          this.authorityError = e;
          throw e;
        }
      }
    }
    if (this.authorityError) throw this.authorityError;
    throw last instanceof Error && /连接已断开|电脑身份不一致/.test(last.message)
      ? last
      : Error("暂时无法连接电脑");
  }
  private async open(address: string, dialTimeout: number, deadline: number, generation: number) {
    const digest = await Crypto.digestStringAsync(
      Crypto.CryptoDigestAlgorithm.SHA256,
      this.computer.secret,
    );
    if (this.closed || generation !== this.routeGeneration) throw Error("连接已断开");
    if (Date.now() >= deadline) throw Error("连接超时");
    const psk = Buffer.from(digest, "hex"),
      key = {
        publicKey: mobileBytes(this.computer.key.publicKey, 32),
        secretKey: mobileBytes(this.computer.key.secretKey, 32),
      };
    const noise = new MobileHandshake(
      true,
      key,
      psk,
      mobileBytes(this.computer.publicKey, 32),
    );
    this.frames = undefined;
    const socket: WebSocket = new (WebSocket as any)(address, [], {
      headers: { Origin: "kteam://mobile" },
    });
    this.socket = socket;
    await new Promise<void>((resolve, reject) => {
      let ready = false;
      const startTimeout = (duration: number) => setTimeout(
        () => reject(Error("连接超时")), Math.max(0, Math.min(duration, deadline - Date.now())),
      );
      let timer = startTimeout(dialTimeout);
      this.cancelOpen = () => {
        clearTimeout(timer);
        reject(Error("连接已断开"));
      };
      socket.onopen = () => {
        if (this.socket !== socket || this.closed) return;
        clearTimeout(timer);
        // Once the socket is open, give the authenticated exchange its own time budget.
        timer = startTimeout(6000);
        try {
          socket.send(JSON.stringify({
            type: "hello",
            v: 1,
            credentialId: this.computer.credentialId,
            packet: noise.send(),
          }));
        } catch (error) {
          clearTimeout(timer);
          reject(error);
        }
      };
      socket.onerror = () => {
        if (this.socket !== socket || this.closed) return;
        if (ready) this.disconnect();
        else reject(Error("网络连接失败"));
      };
      socket.onclose = (event) => {
        clearTimeout(timer);
        if (this.socket !== socket || this.closed) return;
        const rejectedInvite = !ready && this.computer.credentialId.startsWith("invite-") &&
          event.code === 4401 && event.reason !== "authentication timeout";
        const code =
          event.code === 4403
            ? "mobile_device_revoked"
            : rejectedInvite ? "mobile_auth_required" : "连接中断，操作结果待核对";
        // An invalid invitation or a revoked device must stop. A generic close
        // on a paired device is a transport failure and can be retried.
        if (rejectedInvite || event.code === 4403) this.authorityError = Error(code);
        if (ready) {
          this.disconnect(Error(code), event.code);
          return;
        }
        reject(Error(code));
        if (this.authorityError) this.onAuthority?.({ type: "close", code: event.code });
        this.dropSocket(Error(code));
      };
      socket.onmessage = (event) => {
        if (this.socket !== socket || this.closed) return;
        try {
          const message = JSON.parse(String(event.data));
          if (!this.frames) {
            if (message.type !== "handshake") throw Error("协议不兼容");
            noise.receive(message.packet);
            socket.send(
              JSON.stringify({ type: "handshake", packet: noise.send() }),
            );
            this.frames = new MobileFrames(noise);
            return;
          }
          const value = this.frames.receive(message.packet);
          if (!value) return;
          this.lastReceivedAt = Date.now();
          this.receivedFrames++;
          this.missedProbes = 0;
          if (value.type === "device-revoked") {
            this.onAuthority?.({
              type: "revoke",
              installationId: value.installationId,
              deviceId: value.deviceId,
              epoch: value.epoch,
              seq: value.seq,
            });
            this.authorityError = Error("mobile_device_revoked");
            clearTimeout(timer);
            for (const p of this.pending.values()) {
              clearTimeout(p.timer);
              p.reject(this.authorityError);
            }
            this.pending.clear();
            try {
              const id = Crypto.randomUUID();
              for (const packet of this.frames.encode({ id, method: "revoke.ack", input: {} }))
                socket.send(JSON.stringify({ type: "record", packet }));
            } catch {}
            if (!ready) reject(this.authorityError);
            return;
          }
          if (value.type === "ready") {
            if (value.installationId !== this.computer.installationId)
              throw Error("电脑身份不一致");
            if (this.computer.credentialId.startsWith("device-")) {
              const generationMatches =
                value.deviceId === this.computer.credentialId &&
                Number.isInteger(value.epoch) &&
                (this.computer.epoch == null || value.epoch === this.computer.epoch);
              if (!generationMatches) throw Error("mobile_authority_unproven");
            }
            this.onAuthority?.({
              type: "ready",
              installationId: value.installationId,
              deviceId: value.deviceId,
              epoch: value.epoch,
              ...(typeof value.allowApprovals === "boolean" ? { allowApprovals: value.allowApprovals } : {}),
              allowTaskReview: value.allowTaskReview === true,
            });
            // Routing changes arrive only inside the authenticated Noise channel.
            // Never learn a remote address from an unauthenticated discovery peer.
            if (value.relay === null || typeof value.relay === "string") {
              const relay = value.relay ? new URL(value.relay) : undefined;
              if (relay && (relay.protocol !== "wss:" || relay.username || relay.password))
                throw Error("远程连接地址无效");
              const next = relay?.toString();
              if (this.computer.relay !== next) {
                this.computer.relay = next;
                this.onRouteUpdate?.(this.computer);
              }
            }
            clearTimeout(timer);
            ready = true;
            this.ready = true;
            this.connectedRoute = address;
            this.cancelOpen = undefined;
            resolve();
            return;
          }
          const p = this.pending.get(value.id);
          if (p) {
            clearTimeout(p.timer);
            this.pending.delete(value.id);
            value.ok
              ? p.resolve(value.value)
              : p.reject(Error(value.code ?? "操作失败"));
          }
        } catch (e) {
          clearTimeout(timer);
          if (ready) this.disconnect();
          else reject(e);
        }
      };
    });
  }
  async checkAlive(maxIdleMs = 10000) {
    if (!this.isReady || Date.now() - this.lastReceivedAt < maxIdleMs) return;
    if (this.probing) return this.probing;
    const socket = this.socket;
    const received = this.receivedFrames;
    const task = this.call("hello", {}, 4500).then(() => {}, error => {
      if (this.socket !== socket || !(error instanceof Error)) return;
      if (["mobile_auth_required", "mobile_device_revoked"].includes(error.message)) {
        this.authorityError = error;
      } else if (received !== this.receivedFrames || ++this.missedProbes < 2) {
        return;
      }
      this.disconnect(error);
      throw error;
    }).finally(() => {
      if (this.probing === task) this.probing = undefined;
    });
    this.probing = task;
    return task;
  }
  async call(method: string, input: any = {}, timeoutMs = 30000) {
    if (this.authorityError) throw this.authorityError;
    if (this.closed) throw Error("连接已断开");
    if (!this.ready) await this.connect();
    if (!this.isReady || !this.frames || this.socket?.readyState !== WebSocket.OPEN)
      throw Error("连接已断开");
    const id = Crypto.randomUUID();
    return new Promise<any>((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(Error("请求超时，操作结果待核对"));
      }, timeoutMs);
      this.pending.set(id, { resolve, reject, timer });
      try {
        for (const packet of this.frames!.encode({ id, method, input }))
          this.socket!.send(JSON.stringify({ type: "record", packet }));
      } catch (e) {
        clearTimeout(timer);
        this.pending.delete(id);
        reject(e);
      }
    });
  }
  private dropSocket(error = Error("连接已断开，操作结果待核对")) {
    const socket = this.socket;
    this.socket = undefined;
    this.ready = false;
    this.missedProbes = 0;
    this.connectedRoute = undefined;
    this.frames = undefined;
    this.cancelOpen?.();
    this.cancelOpen = undefined;
    for (const p of this.pending.values()) {
      clearTimeout(p.timer);
      p.reject(error);
    }
    this.pending.clear();
    if (socket && socket.readyState < WebSocket.CLOSING) socket.close();
  }
  disconnect(error?: Error, closeCode?: number) {
    this.routeGeneration++;
    this.connecting = undefined;
    if (this.ready && !this.closed) {
      if (this.connectedRoute) this.interruptedRoute = { address: this.connectedRoute, retryAfter: Date.now() + 45000 };
      this.onAuthority?.({ type: "close", code: closeCode });
    }
    this.dropSocket(error);
    if (!this.closed) this.onDisconnect?.(error?.message);
  }
  close() {
    this.closed = true;
    this.disconnect();
    this.discovery?.stop();
    this.discovery?.removeAllListeners();
  }
}
