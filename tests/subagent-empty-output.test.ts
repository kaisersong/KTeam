import assert from 'node:assert/strict';
import test from 'node:test';
import { sharedRuntime } from '../src/runtime/native.js';

const empty = 'SUBAGENT_EMPTY_OUTPUT: Subtask finished with no output and was marked as failed';
const afterTool = empty + ' (tool calls were already executed during this turn; verify state before retrying)';

type StreamChunk =
  | { type: 'text'; delta: string }
  | { type: 'thinking'; delta: string }
  | { type: 'tool_use'; id: string; name: string; input: Record<string, never> }
  | { type: 'done' };

async function fixture(respond: (stream: number) => StreamChunk[]) {
  const core = await sharedRuntime();
  const finished: string[] = [];
  const counts = { streams: 0, tools: 0, completed: 0 };
  const adapter = {
    getModelName: () => 'test-model',
    async *stream() {
      counts.streams++;
      for (const chunk of respond(counts.streams)) yield chunk;
      yield { type: 'done' };
    },
  };
  const options = {
    sessionId: 'child',
    agentDef: { name: 'child', systemPrompt: '' },
    prompt: 'Run task',
    adapter: () => adapter,
    buildSystemPrompt: async () => 'test',
    createRegistry() {
      const registry = new core.ToolRegistry({ autoMode: true });
      registry.registerTool({
        permission: 'safe',
        definition: { name: 'record_action', description: 'Record action', inputSchema: { type: 'object', properties: {} } },
        async execute() { counts.tools++; return 'recorded'; },
      });
      return registry;
    },
    onCompleted() { counts.completed++; },
    onSubAgentEvent(event: { kind: string; status: string }) {
      if (event.kind === 'finished') finished.push(event.status);
    },
  };
  return { core, options, counts, finished };
}

function textOrEmpty(text: string): StreamChunk[] {
  return text ? [{ type: 'text', delta: text }] : [];
}

test('subagent returns trimmed text and completes once', async () => {
  const { core, options, counts, finished } = await fixture(() => textOrEmpty(' done '));
  assert.equal(await core.executeNamedSubAgent(options), 'done');
  assert.deepEqual(counts, { streams: 1, tools: 0, completed: 1 });
  assert.deepEqual(finished, ['completed']);
});

test('subagent retries an empty model response and then succeeds', async () => {
  const { core, options, counts, finished } = await fixture((stream) => (
    stream === 1 ? [] : textOrEmpty('recovered')
  ));
  assert.equal(await core.executeNamedSubAgent(options), 'recovered');
  assert.deepEqual(counts, { streams: 2, tools: 0, completed: 1 });
  assert.deepEqual(finished, ['completed']);
});

test('subagent fails after retrying empty output', async () => {
  const { core, options, counts, finished } = await fixture(() => []);
  await assert.rejects(core.executeNamedSubAgent(options), { message: empty });
  assert.deepEqual(counts, { streams: 3, tools: 0, completed: 0 });
  assert.deepEqual(finished, ['failed']);
});

test('subagent fails on whitespace output without retrying', async () => {
  const { core, options, counts, finished } = await fixture(() => textOrEmpty('  \n'));
  await assert.rejects(core.executeNamedSubAgent(options), { message: empty });
  assert.deepEqual(counts, { streams: 1, tools: 0, completed: 0 });
  assert.deepEqual(finished, ['failed']);
});

test('subagent warns about executed tools without replaying the action', async () => {
  const { core, options, counts, finished } = await fixture((stream) => (
    stream === 1 ? [{ type: 'tool_use', id: 'call-1', name: 'record_action', input: {} }] : []
  ));
  await assert.rejects(core.executeNamedSubAgent(options), { message: afterTool });
  assert.deepEqual(counts, { streams: 4, tools: 1, completed: 0 });
  assert.deepEqual(finished, ['failed']);
});

test('subagent fails when the final reply is empty after progress text and a tool call', async () => {
  const { core, options, counts, finished } = await fixture((stream) => (
    stream === 1
      ? [
          { type: 'text', delta: '我先读取文件。' },
          { type: 'tool_use', id: 'call-1', name: 'record_action', input: {} },
        ]
      : []
  ));
  await assert.rejects(core.executeNamedSubAgent(options), { message: afterTool });
  assert.deepEqual(counts, { streams: 4, tools: 1, completed: 0 });
  assert.deepEqual(finished, ['failed']);
});

test('subagent fails when the final reply is thinking-only after progress text and a tool call', async () => {
  const { core, options, counts, finished } = await fixture((stream) => (
    stream === 1
      ? [
          { type: 'text', delta: '我先读取文件。' },
          { type: 'tool_use', id: 'call-1', name: 'record_action', input: {} },
        ]
      : [{ type: 'thinking', delta: 'still working' }]
  ));
  await assert.rejects(core.executeNamedSubAgent(options), { message: afterTool });
  assert.deepEqual(counts, { streams: 4, tools: 1, completed: 0 });
  assert.deepEqual(finished, ['failed']);
});

test('subagent retries an empty final reply after a tool call and then succeeds', async () => {
  const { core, options, counts, finished } = await fixture((stream) => {
    if (stream === 1) {
      return [
        { type: 'text', delta: '我先读取文件。' },
        { type: 'tool_use', id: 'call-1', name: 'record_action', input: {} },
      ];
    }
    if (stream === 2) return [];
    return textOrEmpty('文件已读完。');
  });
  assert.equal(await core.executeNamedSubAgent(options), '我先读取文件。文件已读完。');
  assert.deepEqual(counts, { streams: 3, tools: 1, completed: 1 });
  assert.deepEqual(finished, ['completed']);
});

test('aborting at the end of an empty turn reports interrupted', async t => {
  const { core, options, counts, finished } = await fixture(() => []);
  const controller = new AbortController();
  t.mock.method(core.AgentRuntime.prototype, 'run', async () => { controller.abort(); });
  assert.equal(await core.executeNamedSubAgent({ ...options, signal: controller.signal }), '');
  assert.equal(counts.completed, 0);
  assert.deepEqual(finished, ['interrupted']);
});

test('subagent validates the published delegated result even when text is empty', async () => {
  const { completeSubAgentResult } = await sharedRuntime();
  const structured = JSON.stringify({ files: ['report.txt'] });
  const published: string[] = [];
  const delegated = { async complete(text: string) { published.push(text); return structured; } };
  assert.equal(await completeSubAgentResult('', true, undefined, delegated), structured);
  assert.deepEqual(published, ['']);
  await assert.rejects(completeSubAgentResult('draft', false, undefined, { complete: async () => '' }), { message: empty });
});

test('subagent tool propagates the failure and warning', async () => {
  const { core, options, counts, finished } = await fixture((stream) => (
    stream === 1 ? [{ type: 'tool_use', id: 'call-1', name: 'record_action', input: {} }] : []
  ));
  const tool = core.createSubAgentTool({ ...options, agents: [], source: 'test' });
  await assert.rejects(tool.execute({ prompt: options.prompt }), { message: afterTool });
  assert.deepEqual(counts, { streams: 4, tools: 1, completed: 0 });
  assert.deepEqual(finished, ['failed']);
});

test('parent runtime records the failed subagent as an error tool result', async () => {
  const { core, options, counts, finished } = await fixture(() => []);
  const registry = new core.ToolRegistry({ autoMode: true });
  registry.registerTool(core.createSubAgentTool({ ...options, agents: [], source: 'test' }));
  const session = new core.AgentSessionState();
  let calls = 0;
  const parent = new core.AgentRuntime({
    registry, session, systemPrompt: 'test', controller: new core.AgentRunController(),
    adapter: {
      getModelName: () => 'test-model',
      async *stream() {
        if (++calls === 1) {
          yield { type: 'tool_use', id: 'child-call', name: 'subagent', input: { prompt: options.prompt } };
        } else {
          yield { type: 'text', delta: 'Failure received' };
        }
        yield { type: 'done' };
      },
    },
  });
  try {
    await parent.run('Delegate', () => {});
    const result = session.getMessages().flatMap((message: any) => message.content)
      .find((block: any) => block.tool_use_id === 'child-call');
    assert.equal(result?.is_error, true);
    assert.ok(result.content.includes(empty), result.content);
    assert.equal(counts.streams, 3);
    assert.deepEqual(finished, ['failed']);
  } finally {
    await registry.dispose();
  }
});
