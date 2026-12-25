import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {privateTempDir} from './helpers/private-temp.js';
import {sharedRuntime} from '../src/runtime/native.js';
import {truncateContextContent} from '../runtime-core/src/ai/runtime/context-budget.js';

async function sessionWithArchive(sessionId: string, sessionDir: string) {
  process.env.KTEAM_RUNTIME_ENTRY = resolve('build/shared/kteam-runtime.mjs');
  const core = await sharedRuntime();
  const session = new core.AgentSessionState();
  session.restoreSnapshot({...session.exportSnapshot(), sessionId, cwd: sessionDir});
  session.bindTranscriptDirectory(sessionDir);
  return {core, session};
}

function bulkyHistory(session: any, marker: string) {
  for (let i = 0; i < 8; i++) {
    session.appendUserText(`${marker} user ${i} ` + 'alpha '.repeat(80));
    session.appendAssistantBlocks([{type:'text', text:`${marker} assistant ${i} ` + 'beta '.repeat(80)}]);
  }
}

test('read_compacted_transcript searches and reads by compactionId with truncation caps', async () => {
  const sessionDir = privateTempDir(join(tmpdir(), 'kteam-recall-'));
  const {core, session} = await sessionWithArchive('sess_recall_a', sessionDir);
  bulkyHistory(session, 'RECALL_A');
  const compacted = session.applyCompaction(session.planCompaction(0), '## 目标\n保留检索标记\n## 当前步骤\n归档\n## 未完成项\n无\n## 已确认结论\n完成\n## 来源引用\n"RECALL_A user 0"');
  assert.equal(compacted.status, 'compacted');
  const compactionId = compacted.record.id;
  assert.match(compacted.record.summary, /read_compacted_transcript/);
  assert.match(compacted.record.summary, new RegExp(compactionId));

  const tools = core.buildToolList();
  const tool = tools.find((item: any) => item.definition.name === 'read_compacted_transcript');
  assert.ok(tool);
  const context = {session: session.exportSnapshot()};
  const search = JSON.parse(await tool.execute({mode:'search', compactionId, query:'RECALL_A user 3', limit: 50}, context));
  assert.equal(search.sessionId, 'sess_recall_a');
  assert.ok(search.hits.length >= 1);
  assert.ok(search.hits.length <= 10);
  assert.equal(search.limit, 10);

  const long = 'Z'.repeat(20_000);
  const longSessionDir = privateTempDir(join(tmpdir(), 'kteam-recall-long-'));
  const longSession = (await sessionWithArchive('sess_recall_long', longSessionDir)).session;
  longSession.appendUserText(long);
  longSession.appendAssistantBlocks([{type:'text', text:'short reply'}]);
  longSession.appendUserText('keep recent');
  const longCompacted = longSession.applyCompaction(longSession.planCompaction(2), 'long archive summary '.repeat(20));
  assert.equal(longCompacted.status, 'compacted');
  const longContext = {session: longSession.exportSnapshot()};
  const longTool = tools.find((item: any) => item.definition.name === 'read_compacted_transcript');

  const archived = `[0] user: ${long}`;
  const defaultRead = JSON.parse(await longTool.execute({mode:'read', compactionId: longCompacted.record.id}, longContext));
  assert.equal(defaultRead.truncated, true);
  assert.equal(defaultRead.text, truncateContextContent(archived, 8_000).content);

  const hardCap = JSON.parse(await longTool.execute({mode:'read', compactionId: longCompacted.record.id, maxChars: 99_000}, longContext));
  assert.equal(hardCap.truncated, true);
  assert.equal(hardCap.text, truncateContextContent(archived, 16_000).content);
  assert.ok(hardCap.text.length <= 16_000);
});

test('read_compacted_transcript rejects cross-session access even if sessionId is supplied', async () => {
  const dirA = privateTempDir(join(tmpdir(), 'kteam-recall-a-'));
  const dirB = privateTempDir(join(tmpdir(), 'kteam-recall-b-'));
  const owner = await sessionWithArchive('sess_recall_owner', dirA);
  const peer = await sessionWithArchive('sess_recall_peer', dirB);
  bulkyHistory(owner.session, 'OWNER_ONLY_SECRET');
  bulkyHistory(peer.session, 'PEER_ONLY_SECRET');
  const compactedA = owner.session.applyCompaction(owner.session.planCompaction(0), 'owner summary '.repeat(20));
  const compactedB = peer.session.applyCompaction(peer.session.planCompaction(0), 'peer summary '.repeat(20));
  assert.equal(compactedA.status, 'compacted');
  assert.equal(compactedB.status, 'compacted');

  const tool = owner.core.buildToolList().find((item: any) => item.definition.name === 'read_compacted_transcript');
  const ownerContext = {session: owner.session.exportSnapshot()};
  const rejected = await tool.execute({
    mode:'search', compactionId: compactedB.record.id, query:'PEER_ONLY_SECRET', sessionId:'sess_recall_peer',
  }, ownerContext);
  assert.match(rejected, /sessionId is bound by the runtime/);

  const leaked = JSON.parse(await tool.execute({
    mode:'search', compactionId: compactedB.record.id, query:'PEER_ONLY_SECRET',
  }, ownerContext));
  assert.equal(leaked.hits.length, 0);
  assert.doesNotMatch(JSON.stringify(leaked), /PEER_ONLY_SECRET/);

  const registry = new owner.core.ToolRegistry({autoMode:true}, [tool]);
  const schemaRejected = await registry.executeTool('read_compacted_transcript', {
    mode:'search', compactionId: compactedB.record.id, query:'PEER_ONLY_SECRET', sessionId:'sess_recall_peer',
  }, ownerContext);
  assert.match(String(schemaRejected), /输入校验失败|sessionId/);
  registry.dispose();
});
