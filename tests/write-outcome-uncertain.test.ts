import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, realpathSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { sharedRuntime } from '../src/runtime/native.js';

const EXPECTED_USER_MSG =
  '操作已发出，结果待确认（未收到回执）。为避免重复执行，请先检查目标状态再决定是否重试。';

function expectedModelMsg(toolName: string, reason: string) {
  return `[OUTCOME_UNCERTAIN] 该写操作（${toolName}）已发出，但未收到最终回执（原因：${reason}），外部状态可能已经生效。请勿直接重试；重试前必须先查询或向用户核对外部实际状态。`;
}

function makeOneShotToolAdapter(toolName: string, input: Record<string, unknown>) {
  let turn = 0;
  return {
    getModelName: () => 'test-model',
    async *stream() {
      turn++;
      if (turn === 1) {
        yield { type: 'tool_use', id: 'call-1', name: toolName, input };
        yield { type: 'done' };
        return;
      }
      yield { type: 'text', delta: 'done' };
      yield { type: 'done' };
    },
  };
}

function lastToolResult(session: any) {
  const messages = session.getMessages();
  for (let i = messages.length - 1; i >= 0; i--) {
    const found = messages[i].content.find((b: any) => b.type === 'tool_result');
    if (found) return found;
  }
  return undefined;
}

test('write tool post-dispatch transport_disconnect marks tool_result outcome_uncertain with exact model and user copy', async () => {
  const core = await sharedRuntime();
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'kteam-uncertain-')));
  try {
    const pm = new core.PermissionManager({ mode: 'auto' });
    const registry = new core.ToolRegistry({ permissionManager: pm });
    registry.registerTool({
      permission: 'write',
      definition: {
        name: 'aimp_send',
        description: 'send peer message',
        inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      },
      async execute() {
        throw new Error('socket hang up: ECONNRESET');
      },
    });
    const session = new core.AgentSessionState(cwd);
    const runtime = new core.AgentRuntime({
      adapter: makeOneShotToolAdapter('aimp_send', { text: 'hello' }),
      registry,
      session,
      systemPrompt: 'test',
      controller: new core.AgentRunController(),
    });
    const events: any[] = [];
    await runtime.run('send', (e: any) => events.push(e));

    const tr = lastToolResult(session);
    assert.ok(tr);
    assert.equal(tr.is_error, true);
    assert.equal(tr.outcome_uncertain, true);
    assert.equal(tr.reason, 'transport_disconnect');
    assert.equal(tr.content, expectedModelMsg('aimp_send', 'transport_disconnect'));

    const finished = events.find((e) => e.type === 'tool_finished' && e.toolName === 'aimp_send');
    assert.ok(finished);
    assert.equal(finished.ok, false);
    assert.equal(finished.outcome_uncertain, true);
    assert.equal(finished.reason, 'transport_disconnect');
    assert.equal(finished.statusMessage, EXPECTED_USER_MSG);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('write tool post-dispatch TOOL_IDLE_TIMEOUT marks tool_result outcome_uncertain with reason timeout', async () => {
  const core = await sharedRuntime();
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'kteam-uncertain-timeout-')));
  try {
    const pm = new core.PermissionManager({ mode: 'auto' });
    const registry = new core.ToolRegistry({ permissionManager: pm });
    registry.registerTool({
      permission: 'write',
      definition: {
        name: 'send_mail_mcp',
        description: 'send mail',
        inputSchema: { type: 'object', properties: { to: { type: 'string' } }, required: ['to'] },
      },
      async execute() {
        throw new Error('TOOL_IDLE_TIMEOUT: send_mail_mcp exceeded 30000ms');
      },
    });
    const session = new core.AgentSessionState(cwd);
    const runtime = new core.AgentRuntime({
      adapter: makeOneShotToolAdapter('send_mail_mcp', { to: 'a@b.com' }),
      registry,
      session,
      systemPrompt: 'test',
      controller: new core.AgentRunController(),
    });
    const events: any[] = [];
    await assert.rejects(() => runtime.run('send mail', (e: any) => events.push(e)), /TOOL_IDLE_TIMEOUT/);

    const tr = lastToolResult(session);
    assert.ok(tr);
    assert.equal(tr.outcome_uncertain, true);
    assert.equal(tr.reason, 'timeout');
    assert.equal(tr.content, expectedModelMsg('send_mail_mcp', 'timeout'));

    const finished = events.find((e) => e.type === 'tool_finished' && e.toolName === 'send_mail_mcp');
    assert.ok(finished);
    assert.equal(finished.outcome_uncertain, true);
    assert.equal(finished.reason, 'timeout');
    assert.equal(finished.statusMessage, EXPECTED_USER_MSG);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('write tool interrupted after dispatch marks tool_result outcome_uncertain with reason interrupted', async () => {
  const core = await sharedRuntime();
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'kteam-uncertain-abort-')));
  try {
    const pm = new core.PermissionManager({ mode: 'auto' });
    const registry = new core.ToolRegistry({ permissionManager: pm });
    const controller = new AbortController();
    registry.registerTool({
      permission: 'write',
      definition: {
        name: 'post_slack_mcp',
        description: 'post message',
        inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      },
      async execute(_input: any, ctx: any) {
        setTimeout(() => controller.abort(new Error('user interrupted')), 15);
        await new Promise((_resolve, reject) => {
          ctx?.signal?.addEventListener('abort', () => {
            const err = new Error('Aborted');
            err.name = 'AbortError';
            reject(err);
          }, { once: true });
        });
        return 'ok';
      },
    });
    const session = new core.AgentSessionState(cwd);
    const runtime = new core.AgentRuntime({
      adapter: makeOneShotToolAdapter('post_slack_mcp', { text: 'hi' }),
      registry,
      session,
      systemPrompt: 'test',
      controller: new core.AgentRunController(),
    });
    const events: any[] = [];
    await assert.rejects(() => runtime.run('post', (e: any) => events.push(e), controller.signal));

    const tr = lastToolResult(session);
    assert.ok(tr);
    assert.equal(tr.outcome_uncertain, true);
    assert.equal(tr.reason, 'interrupted');
    assert.equal(tr.content, expectedModelMsg('post_slack_mcp', 'interrupted'));

    const finished = events.find((e) => e.type === 'tool_finished' && e.toolName === 'post_slack_mcp');
    assert.ok(finished);
    assert.equal(finished.outcome_uncertain, true);
    assert.equal(finished.reason, 'interrupted');
    assert.equal(finished.statusMessage, EXPECTED_USER_MSG);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('approval timeout or denial before dispatch does NOT mark outcome_uncertain and never invokes MCP execute', async () => {
  const core = await sharedRuntime();
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'kteam-uncertain-approval-')));
  try {
    let mcpExecuted = 0;
    const pm = new core.PermissionManager({ mode: 'default' });
    const registry = new core.ToolRegistry({
      permissionManager: pm,
      // Simulate approval wait expiring / returning false
      onPrompt: async () => false,
    });
    registry.registerTool({
      permission: 'write',
      definition: {
        name: 'aimp_send',
        description: 'send peer message',
        inputSchema: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
      },
      async execute() {
        mcpExecuted++;
        return 'sent';
      },
    });
    const session = new core.AgentSessionState(cwd);
    const runtime = new core.AgentRuntime({
      adapter: makeOneShotToolAdapter('aimp_send', { text: 'hello' }),
      registry,
      session,
      systemPrompt: 'test',
      controller: new core.AgentRunController(),
    });
    await runtime.run('send', () => {});

    assert.equal(mcpExecuted, 0, 'MCP tool execute must never run when approval times out or is denied');
    const tr = lastToolResult(session);
    assert.ok(tr);
    assert.equal(tr.outcome_uncertain, undefined);
    assert.equal(tr.reason, undefined);
    assert.ok(!String(tr.content).includes('[OUTCOME_UNCERTAIN]'));
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('read-only tool or deterministic validation/business error does NOT mark outcome_uncertain', async () => {
  const core = await sharedRuntime();
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'kteam-uncertain-safe-')));
  try {
    const pm = new core.PermissionManager({ mode: 'auto' });
    const registry = new core.ToolRegistry({ permissionManager: pm });
    registry.registerTool({
      permission: 'safe',
      definition: {
        name: 'read_status',
        description: 'read only',
        inputSchema: { type: 'object', properties: {} },
      },
      async execute() {
        throw new Error('socket hang up: ECONNRESET');
      },
    });
    registry.registerTool({
      permission: 'write',
      definition: {
        name: 'write_invalid',
        description: 'write with deterministic 400 error',
        inputSchema: { type: 'object', properties: { id: { type: 'string' } }, required: ['id'] },
      },
      async execute() {
        throw new Error('HTTP 400 Bad Request: invalid recipient');
      },
    });

    // Safe tool with ECONNRESET -> NOT outcome_uncertain
    const sessionSafe = new core.AgentSessionState(cwd);
    const runtimeSafe = new core.AgentRuntime({
      adapter: makeOneShotToolAdapter('read_status', {}),
      registry,
      session: sessionSafe,
      systemPrompt: 'test',
      controller: new core.AgentRunController(),
    });
    await runtimeSafe.run('read', () => {});
    const trSafe = lastToolResult(sessionSafe);
    assert.equal(trSafe.outcome_uncertain, undefined);

    // Write tool with deterministic 400 -> NOT outcome_uncertain
    const sessionBiz = new core.AgentSessionState(cwd);
    const runtimeBiz = new core.AgentRuntime({
      adapter: makeOneShotToolAdapter('write_invalid', { id: '1' }),
      registry,
      session: sessionBiz,
      systemPrompt: 'test',
      controller: new core.AgentRunController(),
    });
    await runtimeBiz.run('write', () => {});
    const trBiz = lastToolResult(sessionBiz);
    assert.equal(trBiz.outcome_uncertain, undefined);
    assert.ok(!String(trBiz.content).includes('[OUTCOME_UNCERTAIN]'));
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('pre-dispatch preparation error with timeout/disconnect wording does NOT mark outcome_uncertain', async () => {
  const core = await sharedRuntime();
  const cwd = realpathSync(mkdtempSync(join(tmpdir(), 'kteam-uncertain-predispatch-')));
  try {
    const pm = new core.PermissionManager({ mode: 'auto' });
    let executed = 0;
    const registry = new core.ToolRegistry({
      permissionManager: pm,
      assertContextAdmission: () => {
        throw new Error('ECONNRESET: pre-dispatch admission check timed out');
      },
    });
    registry.registerTool({
      permission: 'write',
      definition: {
        name: 'mcp_write_precheck',
        description: 'write tool blocked in pre-dispatch preparation',
        inputSchema: { type: 'object', properties: {} },
      },
      async execute() {
        executed++;
        return 'ok';
      },
    });

    const session = new core.AgentSessionState(cwd);
    const runtime = new core.AgentRuntime({
      adapter: makeOneShotToolAdapter('mcp_write_precheck', {}),
      registry,
      session,
      systemPrompt: 'test',
      controller: new core.AgentRunController(),
    });
    const events: any[] = [];
    await runtime.run('write', (ev: any) => events.push(ev));

    assert.equal(executed, 0);
    const tr = lastToolResult(session);
    assert.ok(tr);
    assert.equal(tr.outcome_uncertain, undefined);
    assert.equal(tr.reason, undefined);
    assert.ok(!String(tr.content).includes('[OUTCOME_UNCERTAIN]'));
    assert.ok(String(tr.content).includes('ECONNRESET'));
    const finished = events.find(e => e.type === 'tool_finished');
    assert.ok(finished);
    assert.equal(finished.outcomeUncertain, undefined);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});
