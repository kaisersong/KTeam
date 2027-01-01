import type { PermissionClass } from '../../types.js';
import { isAbortError } from './abort-utils.js';

export type OutcomeUncertainReason = 'timeout' | 'transport_disconnect' | 'interrupted';

export interface OutcomeUncertainInfo {
  outcome_uncertain: true;
  reason: OutcomeUncertainReason;
  modelMessage: string;
  userMessage: string;
}

export const OUTCOME_UNCERTAIN_USER_MESSAGE =
  '操作已发出，结果待确认（未收到回执）。为避免重复执行，请先检查目标状态再决定是否重试。';

export function formatOutcomeUncertainModelMessage(
  toolName: string,
  reason: OutcomeUncertainReason,
): string {
  return `[OUTCOME_UNCERTAIN] 该写操作（${toolName}）已发出，但未收到最终回执（原因：${reason}），外部状态可能已经生效。请勿直接重试；重试前必须先查询或向用户核对外部实际状态。`;
}

export function createOutcomeUncertainInfo(
  toolName: string,
  reason: OutcomeUncertainReason,
): OutcomeUncertainInfo {
  return {
    outcome_uncertain: true,
    reason,
    modelMessage: formatOutcomeUncertainModelMessage(toolName, reason),
    userMessage: OUTCOME_UNCERTAIN_USER_MESSAGE,
  };
}

export function isWriteToolPermission(permission: PermissionClass | undefined): boolean {
  return permission !== undefined && permission !== 'safe';
}

const TIMEOUT_PATTERN =
  /\b(?:TOOL_IDLE_TIMEOUT|ETIMEDOUT|ESOCKETTIMEDOUT|UND_ERR_HEADERS_TIMEOUT|UND_ERR_BODY_TIMEOUT|Request timed out|timed?\s*out|timeout)\b|MCP error -32001/i;

const TRANSPORT_DISCONNECT_PATTERN =
  /\b(?:ECONNRESET|EPIPE|ECONNABORTED|ENETRESET|UND_ERR_SOCKET|UND_ERR_CLOSED|socket hang up|fetch failed|network error|stream closed|connection closed|connection reset|premature close|server process exited before responding|transport disposed before responding|MCP server is disconnected|500 Internal Server Error|502 Bad Gateway|503 Service Unavailable|504 Gateway Timeout|HTTP\s+5\d\d|status(?:\s+code)?\s*[:=]?\s*5\d\d)\b/i;

function extractErrorDetails(error: unknown): { message: string; code?: string; status?: number } {
  if (error instanceof Error) {
    const rec = error as Error & { code?: unknown; status?: unknown; statusCode?: unknown; cause?: unknown };
    const causeMsg = rec.cause instanceof Error ? ` ${rec.cause.message}` : '';
    const causeCode =
      rec.cause && typeof rec.cause === 'object' && typeof (rec.cause as { code?: unknown }).code === 'string'
        ? (rec.cause as { code: string }).code
        : undefined;
    const status =
      typeof rec.status === 'number'
        ? rec.status
        : typeof rec.statusCode === 'number'
          ? rec.statusCode
          : undefined;
    return {
      message: `${error.message}${causeMsg}`,
      code: typeof rec.code === 'string' ? rec.code : causeCode,
      status,
    };
  }
  return { message: String(error ?? '') };
}

export function classifyPostDispatchUncertainError(
  error: unknown,
  signalAborted: boolean,
): OutcomeUncertainReason | undefined {
  if (signalAborted || isAbortError(error)) return 'interrupted';
  const { message, code, status } = extractErrorDetails(error);
  // The HTTP peer explicitly declined this call. A "timeout" mentioned
  // inside the rejection body is not evidence of a lost write receipt.
  if ((status === 401 || status === 403) &&
      (code === 'MCP_AUTH_REJECTED' || error instanceof Error && error.name === 'SdkHttpError')) return undefined;
  const combined = code ? `${code} ${message}` : message;
  if (TIMEOUT_PATTERN.test(combined)) return 'timeout';
  if ((typeof status === 'number' && status >= 500 && status <= 599) || TRANSPORT_DISCONNECT_PATTERN.test(combined)) {
    return 'transport_disconnect';
  }
  return undefined;
}
