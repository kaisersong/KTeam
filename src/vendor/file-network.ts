import { execFile } from "node:child_process";
import { existsSync } from "node:fs";
import { isIP, SocketAddress } from "node:net";
import { networkInterfaces, platform } from "node:os";
import { win32 } from "node:path";

type Endpoint =
  | { code: "ready"; host: string; localAddress: string; path?: "direct" | "peer-relay" | "derp" | "unknown" }
  | { code: "lan_not_found" | "tailscale_unavailable" | "peer_not_found" | "tailscale_stopped" };

type Local = { name: string; address: string; cidr: string | null };
type NodeInfo = {
  TailscaleIPs?: string[]; InNetworkMap?: boolean; Active?: boolean;
  CurAddr?: string; PeerRelay?: string; Relay?: string;
};
type Status = { BackendState?: string; TUN?: boolean; Self?: NodeInfo; Peer?: Record<string, NodeInfo> };

// Never invoke a command selected by a peer or perform hostname resolution.
const macTailscale = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";

function run(file: string, args: string[], signal: AbortSignal): Promise<string> {
  // The macOS app binary defaults to GUI mode in a LaunchAgent or Electron host.
  // Scope the override to this one signed-in client probe, never the parent.
  const env = file === macTailscale ? { ...process.env, TAILSCALE_BE_CLI: "1" } : undefined;
  return new Promise((resolve, reject) => {
    execFile(file, args, { signal, env, timeout: 4000, maxBuffer: 4 * 1024 * 1024, windowsHide: true,
      encoding: "utf8" }, (error, stdout) => error ? reject(error) : resolve(stdout));
  });
}

function normalize(value: string) {
  if (typeof value !== "string" || value.includes("%")) return "";
  if (isIP(value) === 4) return value;
  if (isIP(value) !== 6) return "";
  return new SocketAddress({ family: "ipv6", address: value }).address;
}

function locals(): Local[] {
  return Object.entries(networkInterfaces()).flatMap(([name, addresses]) =>
    (addresses ?? []).filter(a => !a.internal).map(a => ({ name, address: normalize(a.address), cidr: a.cidr })));
}

function tailscaleIp(ip: string) {
  return ip.startsWith("fd7a:115c:a1e0:") || /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(ip);
}

async function status(signal: AbortSignal): Promise<Status> {
  const paths = platform() === "win32"
    ? [win32.join(process.env.ProgramFiles ?? "C:\\Program Files", "Tailscale", "tailscale.exe")]
    : platform() === "darwin"
      ? [macTailscale, "/opt/homebrew/bin/tailscale", "/usr/local/bin/tailscale"]
      : ["/usr/bin/tailscale", "/usr/local/bin/tailscale"];
  const cli = paths.find(path => existsSync(path));
  if (!cli) throw Error("tailscale_unavailable");
  const data: Status = JSON.parse(await run(cli, ["status", "--json"], signal));
  if (typeof data?.BackendState !== "string") throw Error("tailscale_unavailable");
  return data;
}

function localTailnet(status: Status, local: Local[]) {
  if (status.BackendState !== "Running" || status.TUN === false || !Array.isArray(status.Self?.TailscaleIPs)) return [];
  const self = status.Self.TailscaleIPs.map(normalize).filter(tailscaleIp);
  return local.filter(l => self.includes(l.address));
}

function pathHint(node: NodeInfo) {
  if (node.Active !== true) return "unknown";
  if (node.CurAddr) return "direct";
  if (node.PeerRelay) return "peer-relay";
  return node.Relay ? "derp" : "unknown";
}

function powershell(script: string, signal: AbortSignal) {
  const exe = win32.join(process.env.SystemRoot ?? "C:\\Windows", "System32", "WindowsPowerShell", "v1.0", "powershell.exe");
  return run(exe, ["-NoLogo", "-NoProfile", "-NonInteractive", "-Command",
    "$ErrorActionPreference='Stop'; [Console]::OutputEncoding=[Text.UTF8Encoding]::new($false); " + script], signal);
}

// Only directly attached RFC 1918 addresses. Exclude VPN, containers, loopback,
// multicast, benchmarking ranges and point-to-point tunnel addresses.
function privateIp(ip: string) {
  return isIP(ip) === 4 && /^(?:10\.|192\.168\.|172\.(?:1[6-9]|2\d|3[01])\.)/.test(ip);
}

function onLink(local: Local, target: string) {
  if (!privateIp(local.address) || !privateIp(target) || !local.cidr) return false;
  const prefix = Number(local.cidr.split("/")[1]);
  if (!Number.isInteger(prefix) || prefix < 8 || prefix > 30) return false;
  const number = (ip: string) => ip.split(".").reduce((v, n) => v * 256 + Number(n), 0);
  const size = 2 ** (32 - prefix);
  const addr = number(target);
  return Math.floor(addr / size) === Math.floor(number(local.address) / size) &&
    addr % size !== 0 && addr % size !== size - 1;
}

async function physical(local: Local[], signal: AbortSignal): Promise<Local[]> {
  const candidates = local.filter(l => privateIp(l.address) && onLink(l, l.address));
  if (platform() === "win32") {
    const names = await powershell("Get-NetAdapter -Physical | Where-Object Status -eq 'Up' | ForEach-Object { $_.Name }", signal);
    const allowed = new Set(names.split(/\r?\n/));
    return candidates.filter(l => allowed.has(l.name));
  }
  if (platform() === "darwin") {
    const ports = await run("/usr/sbin/networksetup", ["-listallhardwareports"], signal);
    const allowed = new Set([...ports.matchAll(/^Device: (en\d+)\s*$/gm)].map(m => m[1]));
    return candidates.filter(l => allowed.has(l.name));
  }
  if (platform() === "linux") {
    return candidates.filter(l => /^[a-zA-Z0-9_-]+$/.test(l.name) && existsSync("/sys/class/net/" + l.name + "/device"));
  }
  return [];
}

// Check the kernel's winning route too. A VPN can take precedence over an
// otherwise valid connected prefix. Callers must also bind localAddress.
async function egress(candidates: Local[], target: string, lan: boolean, signal: AbortSignal) {
  if (candidates.length === 0) return;
  if (platform() === "darwin") {
    const output = await run("/sbin/route", ["-n", "get", isIP(target) === 4 ? "-inet" : "-inet6", target], signal);
    const iface = /^\s*interface:\s*(\S+)/m.exec(output)?.[1];
    const flags = /^\s*flags:\s*<([^>]+)>/m.exec(output)?.[1]?.split(",") ?? [];
    if (!flags.includes("UP") || flags.includes("REJECT") || flags.includes("BLACKHOLE") ||
        (lan && flags.includes("GATEWAY"))) return;
    return candidates.find(l => l.name === iface);
  }
  if (platform() === "linux") {
    const ip = ["/usr/sbin/ip", "/sbin/ip", "/usr/bin/ip", "/bin/ip"].find(path => existsSync(path));
    if (!ip) return;
    const [route] = JSON.parse(await run(ip, ["-j", "route", "get", target], signal));
    if (!route || (lan && (route.gateway || route.via))) return;
    return candidates.find(l => l.name === route.dev && (!route.prefsrc || normalize(route.prefsrc) === l.address));
  }
  if (platform() === "win32") {
    // target is canonical numeric IPv4/IPv6 only. Use the adapter index instead
    // of parsing localized route.exe text, and never interpolate interface names.
    const output = await powershell(
      "$r=@(Find-NetRoute -RemoteIPAddress '" + target + "'); " +
      "$src=$r | Where-Object IPAddress; $hop=$r | Where-Object NextHop; " +
      "if ($src -and $hop -and $src.InterfaceIndex -eq $hop.InterfaceIndex" +
      (lan ? " -and $hop.NextHop -eq '0.0.0.0' -and $src.InterfaceIndex -in (Get-NetAdapter -Physical).ifIndex" : "") +
      ") { $src.IPAddress }", signal);
    return candidates.find(l => l.address === normalize(output.trim()));
  }
}

export async function listenAddresses(): Promise<{lan: string[]; tailscale: string[]}> {
  const signal = AbortSignal.timeout(4500);
  const local = locals();
  const [lan, ts] = await Promise.all([
    physical(local, signal).catch(() => []),
    status(signal).then(s => localTailnet(s, local)).catch(() => []),
  ]);
  return { lan: lan.map(l => l.address), tailscale: ts.map(l => l.address) };
}

export async function selectEndpoint(
  route: "lan" | "tailscale", target: string, signal: AbortSignal,
): Promise<Endpoint> {
  const host = normalize(target);
  const local = locals();
  const missing = { code: route === "lan" ? "lan_not_found" : "peer_not_found" } as const;
  if (!host || local.some(l => l.address === host) || signal.aborted) return missing;
  try {
    if (route === "lan") {
      const possible = local.filter(l => onLink(l, host));
      if (!possible.length) return missing;
      // Windows checks the physical adapter and route in one system query.
      const interfaces = platform() === "win32" ? possible : await physical(possible, signal);
      const src = await egress(interfaces, host, true, signal);
      return src ? { code: "ready", host, localAddress: src.address } : missing;
    }
    if (!tailscaleIp(host)) return missing;
    const state = await status(signal);
    if (state.BackendState !== "Running") return { code: "tailscale_stopped" };
    if (!state.Peer || typeof state.Peer !== "object" || Array.isArray(state.Peer)) return { code: "tailscale_unavailable" };
    const peers = Object.values(state.Peer).filter(p => p?.InNetworkMap !== false &&
      Array.isArray(p.TailscaleIPs) && p.TailscaleIPs.some(ip => normalize(ip) === host));
    if (peers.length !== 1) return missing;
    const sources = localTailnet(state, local).filter(l => isIP(l.address) === isIP(host));
    const src = await egress(sources, host, false, signal);
    if (!src) return { code: "tailscale_unavailable" };
    return { code: "ready", host, localAddress: src.address, path: pathHint(peers[0]!) };
  } catch {
    return { code: route === "lan" ? "lan_not_found" : "tailscale_unavailable" };
  }
}
