export interface McpAuthRejectionRecord {
  serverName: string;
  revision: string;
  rejectedAt: string;
}

const rejections = new Map<string, McpAuthRejectionRecord>();

export function recordMcpAuthRejected(serverName: string, revision: string, rejectedAt = new Date().toISOString()): void {
  if (!serverName) return;
  rejections.set(serverName, { serverName, revision, rejectedAt });
}

export function clearMcpAuthRejected(serverName: string): void {
  if (!serverName) return;
  rejections.delete(serverName);
}

export function getMcpAuthRejection(serverName: string, currentRevision: string): McpAuthRejectionRecord | undefined {
  const entry = rejections.get(serverName);
  if (!entry) return undefined;
  if (entry.revision !== currentRevision) {
    rejections.delete(serverName);
    return undefined;
  }
  return entry;
}

export function resetMcpAuthRejections(): void {
  rejections.clear();
}
