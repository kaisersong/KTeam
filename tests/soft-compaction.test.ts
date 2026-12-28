import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {privateTempDir} from './helpers/private-temp.js';
import {sharedRuntime} from '../src/runtime/native.js';

const REPORT = [
  '## 目标','完成后台软压缩','## 当前步骤','等待回合边界提交',
  '## 未完成项','保留新增尾部','## 已确认结论','同步硬压缩仍可用',
  '## 来源引用','"SOFT_PREFIX_MARKER"',
].join('\n');

async function prepareSession(name: string) {
  process.env.KTEAM_RUNTIME_ENTRY = resolve('build/shared/kteam-runtime.mjs');
  const core = await sharedRuntime();
  const sessionDir = privateTempDir(join(tmpdir(), `kteam-soft-${name}-`));
  const session = new core.AgentSessionState();
  session.restoreSnapshot({...session.exportSnapshot(), sessionId: `sess_${name}`, cwd: sessionDir});
  session.bindTranscriptDirectory(sessionDir);
  for (let i = 0; i < 10; i++) {
    session.appendUserText(`SOFT_PREFIX_MARKER ${i} ` + 'history '.repeat(60));
    session.appendAssistantBlocks([{type:'text', text:`reply ${i} ` + 'detail '.repeat(40)}]);
  }
  session.replaceUsage({inputTokens: 700, outputTokens: 20});
  return {session, sessionDir, core};
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: unknown) => void;
  const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
  return {promise, resolve, reject};
}

test('soft compaction triggers at >=60%, does not block the next turn, and CAS preserves tail messages', async () => {
  const {session} = await prepareSession('cas');
  const gate = deferred<string>();
  const started = Date.now();
  const scheduled = session.scheduleSoftCompactionAfterTurn({
    contextWindow: 1000,
    summarize: async () => gate.promise,
  });
  assert.equal(scheduled, true);
  assert.equal(session.softCompactionInFlight(), true);

  const pending = session.tryCommitSoftCompactionAtTurnBoundary();
  assert.equal(pending.status, 'pending');
  assert.ok(Date.now() - started < 200, 'turn boundary must not wait for background compaction');

  session.appendUserText('TAIL_AFTER_BASE_REVISION must survive');
  session.appendAssistantBlocks([{type:'text', text:'follow-up reply while compacting'}]);
  const liveDuring = session.getMessages();
  assert.equal(session.tryCommitSoftCompactionAtTurnBoundary().status, 'pending');
  assert.deepEqual(session.getMessages(), liveDuring);

  gate.resolve(REPORT);
  await session.waitForSoftCompaction();
  const committed = session.tryCommitSoftCompactionAtTurnBoundary();
  assert.equal(committed.status, 'committed');
  const messages = session.getMessages();
  assert.match(JSON.stringify(messages), /TAIL_AFTER_BASE_REVISION must survive/);
  assert.match(JSON.stringify(messages), /follow-up reply while compacting/);
  assert.equal(session.getCompactions().length, 1);
});

test('soft compaction does not trigger below threshold, while inFlight, with pending approval, or unpaired tool_use', async () => {
  const low = (await prepareSession('low')).session;
  low.replaceUsage({inputTokens: 599, outputTokens: 1});
  assert.equal(low.scheduleSoftCompactionAfterTurn({
    contextWindow: 1000,
    summarize: async () => REPORT,
  }), false);

  const inflight = (await prepareSession('inflight')).session;
  const gate = deferred<string>();
  assert.equal(inflight.scheduleSoftCompactionAfterTurn({
    contextWindow: 1000,
    summarize: async () => gate.promise,
  }), true);
  assert.equal(inflight.scheduleSoftCompactionAfterTurn({
    contextWindow: 1000,
    summarize: async () => REPORT,
  }), false);
  gate.resolve(REPORT);
  await inflight.waitForSoftCompaction();

  const approval = (await prepareSession('approval')).session;
  assert.equal(approval.scheduleSoftCompactionAfterTurn({
    contextWindow: 1000,
    pendingApproval: true,
    summarize: async () => REPORT,
  }), false);

  const unpaired = (await prepareSession('unpaired')).session;
  unpaired.appendAssistantBlocks([{type:'tool_use', id:'call-open', name:'read', input:{file_path:'a.ts'}}]);
  unpaired.replaceUsage({inputTokens: 800, outputTokens: 1});
  assert.equal(unpaired.scheduleSoftCompactionAfterTurn({
    contextWindow: 1000,
    summarize: async () => REPORT,
  }), false);
});

test('failed, aborted, or conflicted soft compaction leaves the session graph intact and hard compaction still works', async () => {
  const failed = await prepareSession('fail');
  const beforeFail = failed.session.getMessages();
  assert.equal(failed.session.scheduleSoftCompactionAfterTurn({
    contextWindow: 1000,
    summarize: async () => { throw new Error('summary_failed'); },
  }), true);
  await failed.session.waitForSoftCompaction();
  assert.equal(failed.session.tryCommitSoftCompactionAtTurnBoundary().status, 'discarded');
  assert.deepEqual(failed.session.getMessages(), beforeFail);
  assert.equal(failed.session.getCompactions().length, 0);
  assert.equal(failed.session.scheduleSoftCompactionAfterTurn({
    contextWindow: 1000,
    summarize: async () => REPORT,
  }), false, 'cooldown backoff must delay retry');
  const hard = failed.session.applyCompaction(failed.session.planCompaction(0), REPORT);
  assert.equal(hard.status, 'compacted');

  const aborted = await prepareSession('abort');
  const beforeAbort = aborted.session.getMessages();
  const hang = deferred<string>();
  assert.equal(aborted.session.scheduleSoftCompactionAfterTurn({
    contextWindow: 1000,
    summarize: async (_messages: unknown, signal: AbortSignal) => {
      signal.addEventListener('abort', () => hang.reject(new Error('aborted')));
      return hang.promise;
    },
  }), true);
  aborted.session.abortSoftCompaction();
  hang.resolve(REPORT);
  await aborted.session.waitForSoftCompaction();
  assert.equal(aborted.session.tryCommitSoftCompactionAtTurnBoundary().status, 'idle');
  assert.deepEqual(aborted.session.getMessages(), beforeAbort);

  const conflicted = await prepareSession('conflict');
  const gate = deferred<string>();
  assert.equal(conflicted.session.scheduleSoftCompactionAfterTurn({
    contextWindow: 1000,
    summarize: async () => gate.promise,
  }), true);
  gate.resolve(REPORT);
  await conflicted.session.waitForSoftCompaction();
  conflicted.session.replaceMessages([
    {role:'user', content:[{type:'text', text:'PREFIX_REWRITTEN'}]},
    ...conflicted.session.getMessages().slice(1),
  ]);
  const conflictedMessages = conflicted.session.getMessages();
  assert.equal(conflicted.session.tryCommitSoftCompactionAtTurnBoundary().status, 'discarded');
  assert.deepEqual(conflicted.session.getMessages(), conflictedMessages);
  const fallback = conflicted.session.applyCompaction(conflicted.session.planCompaction(0), REPORT);
  assert.equal(fallback.status, 'compacted');
});
