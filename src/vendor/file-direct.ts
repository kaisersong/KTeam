import { Agent, createServer, request, type Server } from "node:https";
import type { IncomingMessage, ServerResponse } from "node:http";
import { BlockList, connect, isIP } from "node:net";
import { connect as secure, type TLSSocket } from "node:tls";
import { once } from "node:events";

export type DirectTarget = { host: string; localAddress: string; port: number; fingerprint: string };
type Action = "probe" | "put" | "status";
type Listener = {
  host: string; port: number; cert: string; key: string; maxFileBytes?: number;
  handle: (action: Action, header: string, data: Buffer, remoteAddress: string) => Promise<string>;
};

const MAX_META = 16 * 1024;
const MAX_FILE = 32 * 1024 * 1024;
const PREFIX = "/aimp-file/v1/";
const deniedCodes = new Set(["denied", "identity_mismatch", "integrity_failed", "expired", "unsupported",
  "quota", "auth_unavailable", "unconfigured"]);
function safeCode(value: string) { return deniedCodes.has(value) ? value : "unknown"; }
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });
const permitted = new BlockList();
permitted.addSubnet("127.0.0.0", 8);
permitted.addSubnet("10.0.0.0", 8);
permitted.addSubnet("172.16.0.0", 12);
permitted.addSubnet("192.168.0.0", 16);
permitted.addSubnet("100.64.0.0", 10);
permitted.addAddress("::1", "ipv6");
permitted.addSubnet("fd7a:115c:a1e0::", 48, "ipv6");
function allowed(ip: string) {
  const family = isIP(ip);
  return !!family && !ip.includes("%") && !(family === 6 && ip.includes(".")) &&
    permitted.check(ip, family === 4 ? "ipv4" : "ipv6");
}

function length(value: string | string[] | undefined, max: number) {
  if (typeof value !== "string" || !/^[1-9]\d{0,7}$/.test(value) || Number(value) > max) throw Error("integrity_failed");
  return Number(value);
}

async function read(message: IncomingMessage, size: number) {
  const data = Buffer.allocUnsafe(size);
  let offset = 0;
  for await (const chunk of message) {
    if (!Buffer.isBuffer(chunk) || offset + chunk.length > size) throw Error("integrity_failed");
    offset += chunk.copy(data, offset);
  }
  if (!message.complete || offset !== size) throw Error("integrity_failed");
  return data;
}

function write(response: ServerResponse, status: number, text: string) {
  const size = Buffer.byteLength(text);
  if (!size || size > MAX_META) throw Error("integrity_failed");
  response.writeHead(status, {
    "Content-Type": "application/octet-stream", "Content-Length": size, "Cache-Control": "no-store", Connection: "close",
  });
  response.end(text);
}

export async function listenDirect({ host, port, key, cert, handle, maxFileBytes = MAX_FILE }: Listener): Promise<Server> {
  if (!allowed(host) || !Number.isSafeInteger(maxFileBytes) || maxFileBytes < 1 || maxFileBytes > MAX_FILE) throw Error("unconfigured");
  let active = 0;
  const server = createServer({
    key, cert, minVersion: "TLSv1.3", handshakeTimeout: 5000, maxHeaderSize: 4096,
    headersTimeout: 5000, requestTimeout: 60000, connectionsCheckingInterval: 1000,
  }, async (req, res) => {
    if (active >= 4) return write(res, 429, "quota");
    active++;
    try {
      const remote = req.socket.remoteAddress;
      if (!remote || !allowed(remote) || req.method !== "POST" || !req.url?.startsWith(PREFIX) ||
          req.headers["transfer-encoding"] || req.headers["content-encoding"]) throw Error("denied");
      const action = req.url.slice(PREFIX.length);
      if (action !== "probe" && action !== "put" && action !== "status") throw Error("unsupported");
      const headerSize = length(req.headers["x-aimp-header-bytes"], MAX_META);
      const size = length(req.headers["content-length"], headerSize + maxFileBytes);
      if (size < headerSize || (action !== "put" && size !== headerSize)) throw Error("integrity_failed");
      const body = await read(req, size);
      const header = utf8.decode(body.subarray(0, headerSize));
      const result = await handle(action, header, body.subarray(headerSize), remote);
      write(res, 200, result);
    } catch (error) {
      if (!res.destroyed && !res.headersSent) write(res, 403, safeCode(error instanceof Error ? error.message : ""));
    } finally {
      active--;
    }
  });
  server.maxConnections = 8;
  server.maxRequestsPerSocket = 1;
  server.setTimeout(30000);
  server.listen({ host, port, exclusive: true });
  await once(server, "listening");
  return server;
}

function exchange(socket: TLSSocket, target: DirectTarget, action: Action, meta: Buffer, data: Buffer, signal: AbortSignal) {
  // This one-shot agent has no DNS, proxy or new socket fallback. Its sole
  // connection has already presented the precise certificate we paired with.
  const agent = new Agent({ keepAlive: false, maxCachedSessions: 0 });
  agent.createConnection = () => socket;
  return new Promise<string>((resolve, reject) => {
    const req = request({
      hostname: target.host, port: target.port, agent, path: PREFIX + action, method: "POST", signal,
      maxHeaderSize: 4096, headers: {
        "X-Aimp-Header-Bytes": meta.length, "Content-Length": meta.length + data.length,
        "Content-Type": "application/octet-stream", Connection: "close",
      },
    }, async res => {
      try {
        const size = length(res.headers["content-length"], MAX_META);
        const result = utf8.decode(await read(res, size));
        if (res.statusCode !== 200) reject(Error(safeCode(result)));
        else resolve(result);
      } catch { reject(Error("integrity_failed")); }
    });
    req.on("error", reject);
    req.write(meta);
    req.end(data);
  }).finally(() => agent.destroy());
}

export async function directRequest(target: DirectTarget, action: Action, header: string, data: Buffer, signal: AbortSignal): Promise<string> {
  if (!allowed(target.host) || !allowed(target.localAddress) || isIP(target.host) !== isIP(target.localAddress)
    || !Number.isInteger(target.port) || target.port < 1 || target.port > 65535) throw Error("unconfigured");
  if (!/^(?:[0-9A-F]{2}:){31}[0-9A-F]{2}$/.test(target.fingerprint)) throw Error("identity_mismatch");
  if (!["probe", "put", "status"].includes(action) || !header || Buffer.byteLength(header) > MAX_META ||
      data.length > MAX_FILE || (action !== "put" && data.length)) throw Error("integrity_failed");

  const deadline = AbortSignal.any([signal, AbortSignal.timeout(90000)]);
  if (deadline.aborted) throw Error("timeout");
  // Cancel the wait and destroy in finally. Aborting the raw socket itself
  // after TLS has taken it over can emit a second, unhandled ABORT_ERR.
  const tcp = connect({ host: target.host, port: target.port, localAddress: target.localAddress });
  let tls: TLSSocket | undefined;
  let pinned = false;
  try {
    await once(tcp, "connect", { signal: deadline });
    // Pairing pins a leaf certificate, including self-signed certificates.
    // No HTTP headers, manifests or file bytes are written before this check.
    tls = secure({ socket: tcp, minVersion: "TLSv1.3", rejectUnauthorized: false });
    await once(tls, "secureConnect", { signal: deadline });
    const cert = tls.getPeerX509Certificate();
    if (!cert || cert.fingerprint256 !== target.fingerprint ||
        !(Date.parse(cert.validFrom) <= Date.now() && Date.now() < Date.parse(cert.validTo))) {
      throw Error("identity_mismatch");
    }
    pinned = true;
    return await exchange(tls, target, action, Buffer.from(header), data, deadline);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (deadline.aborted || code === "ETIMEDOUT") throw Error(tls && !pinned ? "handshake_timeout" : "timeout");
    if (!tls && code === "ECONNREFUSED") throw Error("refused");
    if (!tls && ["ENETUNREACH", "EHOSTUNREACH", "ENETDOWN", "EADDRNOTAVAIL"].includes(code ?? "")) throw Error("unreachable");
    if (tls && !pinned) throw Error("identity_mismatch");
    throw Error(safeCode(error instanceof Error ? error.message : ""));
  } finally {
    tls?.destroy();
    tcp.destroy();
  }
}
