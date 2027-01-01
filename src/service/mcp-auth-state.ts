export interface McpAuthRejectionRecord {
  serverName: string;
  revision: string;
  rejectedAt: string;
}

const rejections = new Map<string, McpAuthRejectionRecord>();
const connections = new Map<string, { revision: string }>();

// Capture the configuration that actually opened the connection. An edit
// invalidates its callbacks even if the user later restores the same values.
export function observeMcpAuth(revision: string, servers: string[]) {
  const active = new Map<string, { revision: string }>();
  for (const name of servers) {
    const current = connections.get(name);
    const binding = current?.revision === revision ? current : { revision };
    connections.set(name, binding);
    active.set(name, binding);
  }
  return ({serverName, rejected, rejectedAt}: {serverName:string; rejected:boolean; rejectedAt?:string}) => {
    const binding = active.get(serverName);
    if (!binding || connections.get(serverName) !== binding) return;
    if (rejected) recordMcpAuthRejected(serverName, revision, rejectedAt);
    else if (rejections.get(serverName)?.revision === revision) rejections.delete(serverName);
  };
}

export function recordMcpAuthRejected(serverName: string, revision: string, rejectedAt = new Date().toISOString()): void {
  if (!serverName) return;
  rejections.set(serverName, { serverName, revision, rejectedAt });
}

export function clearMcpAuthRejected(serverName: string): void {
  if (!serverName) return;
  rejections.delete(serverName);
  connections.delete(serverName);
}

export function getMcpAuthRejection(serverName: string, currentRevision: string): McpAuthRejectionRecord | undefined {
  const entry = rejections.get(serverName);
  return entry?.revision === currentRevision ? entry : undefined;
}

export function resetMcpAuthRejections(): void {
  rejections.clear();
  connections.clear();
}
