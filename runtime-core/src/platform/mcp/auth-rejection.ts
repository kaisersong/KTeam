import { UnauthorizedError } from "@modelcontextprotocol/client";

const NON_AUTH_401_EXCLUSION = /\b(?:403|forbidden|session\s+expired|invalid\s+session|mcp-session-id)\b/i;
const TRANSPORT_HTTP_401_PATTERN = /\b(?:HTTP\s+401|status(?:\s+code)?\s*[:=]?\s*401|\(401\)|\b401\s+Unauthorized\b)/i;

function readNumericStatus(rec: Record<string, unknown>): number | undefined {
  for (const key of ["status", "statusCode", "code"]) {
    const val = rec[key];
    if (typeof val === "number" && Number.isInteger(val) && val >= 100 && val <= 599) {
      return val;
    }
  }
  return undefined;
}

/**
 * Strictly identify transport-level HTTP 401 authentication rejection from MCP SDK/HTTP errors.
 * Never classifies HTTP 403, tool business error text, 5xx errors, or session expiry as 401.
 */
export function isMcpHttp401AuthError(error: unknown, depth = 0): boolean {
  if (!error || typeof error !== "object" || depth > 3) return false;

  const rec = error as Record<string, unknown>;
  // A JSON-RPC error describes the tool, not the HTTP status of its response.
  if (typeof rec.code === "number" && rec.code < 0 && rec.status == null && rec.statusCode == null) return false;
  if (typeof rec.message === "string" && NON_AUTH_401_EXCLUSION.test(rec.message)) {
    return false;
  }

  if (UnauthorizedError.isInstance(error)) return true;

  const numericStatus = readNumericStatus(rec);
  if (numericStatus !== undefined) {
    if (numericStatus === 401) return true;
    // Explicit non-401 HTTP status (e.g. 403, 404, 500) must never be misclassified as 401.
    return false;
  }

  if (rec.name === "UnauthorizedError" || rec.code === "CLIENT_HTTP_AUTHENTICATION") {
    return true;
  }

  if (typeof rec.message === "string" && TRANSPORT_HTTP_401_PATTERN.test(rec.message)) {
    return true;
  }

  if (rec.cause && rec.cause !== error) {
    return isMcpHttp401AuthError(rec.cause, depth + 1);
  }
  return false;
}

export function formatMcpAuthRejectedMessage(serverName: string): string {
  return `MCP 服务器「${serverName}」拒绝了当前保存的凭据（HTTP 401）。请前往「设置 → MCP 服务器 → ${serverName} → 编辑」更新凭据。请勿使用当前凭据重试该工具调用。`;
}

export class McpAuthRejectedError extends Error {
  readonly serverName: string;
  readonly status = 401;
  readonly code = "MCP_AUTH_REJECTED";

  constructor(serverName: string, cause?: unknown) {
    super(formatMcpAuthRejectedMessage(serverName), cause !== undefined ? { cause } : undefined);
    this.name = "McpAuthRejectedError";
    this.serverName = serverName;
  }
}
