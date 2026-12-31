import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { UnauthorizedError } from '@modelcontextprotocol/client';
import {
  formatMcpAuthRejectedMessage,
  isMcpHttp401AuthError,
  McpAuthRejectedError,
} from '../runtime-core/src/platform/mcp/auth-rejection.js';
import { classifyPostDispatchUncertainError } from '../runtime-core/src/ai/runtime/outcome-uncertain.js';
import {
  clearMcpAuthRejected,
  getMcpAuthRejection,
  recordMcpAuthRejected,
  resetMcpAuthRejections,
} from '../src/service/mcp-auth-state.js';
import { IntegrationSettings } from '../src/service/integration-settings.js';

test('isMcpHttp401AuthError detects explicit HTTP 401 transport errors only', () => {
  assert.equal(isMcpHttp401AuthError(new UnauthorizedError('token expired')), true);
  assert.equal(isMcpHttp401AuthError({ name: 'SdkHttpError', code: 'CLIENT_HTTP_AUTHENTICATION', message: 'auth failed' }), true);
  assert.equal(isMcpHttp401AuthError({ name: 'SseError', code: 401, message: 'SSE error' }), true);
  assert.equal(isMcpHttp401AuthError(Object.assign(new Error('failed'), { status: 401 })), true);
  assert.equal(isMcpHttp401AuthError(new Error('wrapped', { cause: { statusCode: 401 } })), true);
  assert.equal(isMcpHttp401AuthError(new Error('Error POSTing to endpoint (HTTP 401): Unauthorized')), true);
});

test('isMcpHttp401AuthError rejects 403, 5xx, session expiry, and business error strings', () => {
  assert.equal(isMcpHttp401AuthError(Object.assign(new Error('Forbidden'), { status: 403 })), false);
  assert.equal(isMcpHttp401AuthError({ name: 'SseError', code: 403, message: 'Forbidden' }), false);
  assert.equal(isMcpHttp401AuthError(new Error('HTTP 403 Forbidden')), false);
  assert.equal(isMcpHttp401AuthError(Object.assign(new Error('upstream HTTP 401'), { status: 500 })), false);
  assert.equal(isMcpHttp401AuthError(new Error('MCP session expired (HTTP 401)')), false);
  assert.equal(isMcpHttp401AuthError(new Error('Invalid Mcp-Session-Id: HTTP 401')), false);
  assert.equal(isMcpHttp401AuthError({ status: 401, message: 'Session expired (mcp-session-id)' }), false);
  assert.equal(isMcpHttp401AuthError(new UnauthorizedError('Session expired (mcp-session-id)')), false);
  assert.equal(isMcpHttp401AuthError('HTTP 401'), false);
  assert.equal(isMcpHttp401AuthError(null), false);
});

test('McpAuthRejectedError guides model not to retry and never triggers outcome_uncertain on write tools', () => {
  const err = new McpAuthRejectedError('github');
  assert.equal(err.serverName, 'github');
  assert.equal(err.status, 401);
  assert.equal(err.code, 'MCP_AUTH_REJECTED');
  assert.equal(err.message, formatMcpAuthRejectedMessage('github'));
  assert.match(err.message, /HTTP 401/);
  assert.match(err.message, /请勿使用当前凭据重试该工具调用/);
  assert.match(err.message, /设置 → MCP 服务器 → github → 编辑/);
  assert.equal(classifyPostDispatchUncertainError(err), undefined);
});

test('mcp-auth-state tracks rejection per revision and clears on success or revision change', () => {
  resetMcpAuthRejections();
  recordMcpAuthRejected('linear', 'rev-1', '2026-12-31T00:00:00.000Z');
  assert.deepEqual(getMcpAuthRejection('linear', 'rev-1'), {
    serverName: 'linear',
    revision: 'rev-1',
    rejectedAt: '2026-12-31T00:00:00.000Z',
  });
  // Revision change (e.g. config edited) auto-clears stale rejection.
  assert.equal(getMcpAuthRejection('linear', 'rev-2'), undefined);

  // Successful tool call clears rejection immediately.
  recordMcpAuthRejected('linear', 'rev-2', '2026-12-31T00:05:00.000Z');
  clearMcpAuthRejected('linear');
  assert.equal(getMcpAuthRejection('linear', 'rev-2'), undefined);
});

test('IntegrationSettings.view exposes mcpAuthRejections and clears when MCP server is edited', async () => {
  resetMcpAuthRejections();
  const prevHome = process.env.KTEAM_MODEL_CONFIG_DIR;
  const dir = mkdtempSync(join(tmpdir(), 'kteam-mcp-401-'));
  process.env.KTEAM_MODEL_CONFIG_DIR = dir;
  try {
    const settings = new IntegrationSettings();
    const initial = await settings.view();
    const created = await settings.save({
      section: 'mcp',
      expectedRevision: initial.revision,
      value: {
        name: 'linear',
        enabled: true,
        type: 'http',
        url: 'https://mcp.linear.app/mcp',
        headers: { Authorization: 'Bearer old-token' },
      },
    });
    const mcpId = Object.keys(created.settings.mcp)[0]!;
    assert.deepEqual(created.mcpAuthRejections, {});

    recordMcpAuthRejected('linear', created.revision, '2026-12-31T00:10:00.000Z');
    const after401 = await settings.view();
    assert.deepEqual(after401.mcpAuthRejections[mcpId], {
      serverName: 'linear',
      rejectedAt: '2026-12-31T00:10:00.000Z',
    });

    // Editing credentials clears the rejected badge.
    const updated = await settings.save({
      section: 'mcp',
      id: mcpId,
      expectedRevision: after401.revision,
      value: {
        name: 'linear',
        enabled: true,
        type: 'http',
        url: 'https://mcp.linear.app/mcp',
        headers: { Authorization: 'Bearer new-token' },
      },
    });
    assert.deepEqual(updated.mcpAuthRejections, {});
  } finally {
    resetMcpAuthRejections();
    if (prevHome === undefined) delete process.env.KTEAM_MODEL_CONFIG_DIR;
    else process.env.KTEAM_MODEL_CONFIG_DIR = prevHome;
    rmSync(dir, { recursive: true, force: true });
  }
});
