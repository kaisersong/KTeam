import assert from 'node:assert/strict';
import test from 'node:test';
import { sharedRuntime } from '../src/runtime/native.js';

const empty = 'SUBAGENT_EMPTY_OUTPUT: Subtask finished with no output and was marked as failed';
const afterTool = empty + ' (tool calls were already executed during this turn; verify state before retrying)';

async function fixture(text: string, useTool = false) {
  const core = await sharedRuntime();
  const finished: string[] = [];
  const counts = { streams: 0, tools: 0, completed: 0 };
  const adapter = {
    getModelName: () => 'test-model',
    async *stream() {
      counts.streams++;
      if (useTool && counts.streams === 1) {
        yield { type: 'tool_use', id: 'call-1', name: 'record_action', input: {} };
      } else if (text) {
        yield { type: 'text', delta: text };
      }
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

test('subagent returns trimmed text and completes once', async () => {
  const { core, options, counts, finished } = await fixture(' done ');
  assert.equal(await core.executeNamedSubAgent(options), 'done');
  assert.deepEqual(counts, { streams: 1, tools: 0, completed: 1 });
  assert.deepEqual(finished, ['completed']);
});

for (const text of ['', '  \n']) {
  test(`subagent fails without retry on ${text ? 'whitespace' : 'empty output'}`, async () => {
    const { core, options, counts, finished } = await fixture(text);
    await assert.rejects(core.executeNamedSubAgent(options), { message: empty });
    assert.deepEqual(counts, { streams: 1, tools: 0, completed: 0 });
    assert.deepEqual(finished, ['failed']);
  });
}

test('subagent warns about executed tools without replaying the action', async () => {
  const { core, options, counts, finished } = await fixture('', true);
  await assert.rejects(core.executeNamedSubAgent(options), { message: afterTool });
  assert.deepEqual(counts, { streams: 2, tools: 1, completed: 0 });
  assert.deepEqual(finished, ['failed']);
});

test('aborting at the end of an empty turn reports interrupted', async t => {
  const { core, options, counts, finished } = await fixture('');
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
  const { core, options, counts, finished } = await fixture('', true);
  const tool = core.createSubAgentTool({ ...options, agents: [], source: 'test' });
  await assert.rejects(tool.execute({ prompt: options.prompt }), { message: afterTool });
  assert.deepEqual(counts, { streams: 2, tools: 1, completed: 0 });
  assert.deepEqual(finished, ['failed']);
});

test('parent runtime records the failed subagent as an error tool result', async () => {
  const { core, options, counts, finished } = await fixture('');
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
    assert.equal(counts.streams, 1);
    assert.deepEqual(finished, ['failed']);
  } finally {
    await registry.dispose();
  }
});
