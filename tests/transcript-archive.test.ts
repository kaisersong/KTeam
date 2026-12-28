import {test} from 'node:test';
import assert from 'node:assert/strict';
import {chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {privateTempDir, assertPrivateMode} from './helpers/private-temp.js';
import {
  TranscriptArchive,
  transcriptArchivePath,
} from '../runtime-core/src/ai/runtime/transcript-archive.js';

const sessionId = 'sess_archive_1';
const compactionId = 'cmp_archive_1';

function fixtureMessages() {
  return [
    {role:'user' as const, content:[
      {type:'text' as const, text:'可见用户要求 KEEP_VISIBLE_TEXT'},
      {type:'image' as const, source:{type:'base64' as const, media_type:'image/png', data:'BINARY_ATTACHMENT_DATA'}},
    ]},
    {role:'assistant' as const, content:[
      {type:'thinking' as const, thinking:'PRIVATE_REASONING_SHOULD_NOT_ARCHIVE'},
      {type:'text' as const, text:'可见助手回复 KEEP_ASSISTANT_TEXT'},
      {type:'tool_use' as const, id:'call-1', name:'bash', input:{command:'SECRET_ARG', approvalId:'approval-internal-9'}},
    ]},
    {role:'user' as const, content:[
      {type:'tool_result' as const, tool_use_id:'call-1', content:'可见工具结果 KEEP_TOOL_RESULT'},
    ]},
  ];
}

test('transcript archive writes 0600 JSONL, strips private blocks, and supports search/readRange', () => {
  const sessionDir = privateTempDir(join(tmpdir(), 'kteam-transcript-'));
  const archive = new TranscriptArchive(sessionDir);
  const records = archive.appendSegment({sessionId, compactionId, messages: fixtureMessages()});
  const file = transcriptArchivePath(sessionDir, sessionId);

  assert.equal(existsSync(file), true);
  if (process.platform !== 'win32') assertPrivateMode(file, 0o600);
  const raw = readFileSync(file, 'utf8');
  assert.match(raw, /KEEP_VISIBLE_TEXT/);
  assert.match(raw, /KEEP_ASSISTANT_TEXT/);
  assert.match(raw, /KEEP_TOOL_RESULT/);
  assert.doesNotMatch(raw, /PRIVATE_REASONING_SHOULD_NOT_ARCHIVE/);
  assert.doesNotMatch(raw, /BINARY_ATTACHMENT_DATA/);
  assert.doesNotMatch(raw, /SECRET_ARG/);
  assert.doesNotMatch(raw, /approval-internal-9/);
  assert.deepEqual(records.map(record => record.kind), ['text', 'text', 'tool_result']);

  const search = archive.search({sessionId, compactionId, query: 'KEEP_TOOL_RESULT', limit: 10});
  assert.equal(search.hits.length, 1);
  assert.equal(search.hits[0]?.kind, 'tool_result');
  assert.match(search.hits[0]?.snippet ?? '', /KEEP_TOOL_RESULT/);

  const capped = archive.search({sessionId, compactionId, query: 'KEEP_', limit: 50});
  assert.ok(capped.hits.length <= 10);

  const range = archive.readRange({sessionId, compactionId, offset: 1, limit: 2});
  assert.equal(range.records.length, 2);
  assert.match(range.text, /KEEP_ASSISTANT_TEXT/);
  assert.match(range.text, /KEEP_TOOL_RESULT/);
  assert.equal(range.nextOffset, null);
});

test('transcript archive search and readRange stay safe on missing, empty, and corrupt files', () => {
  const sessionDir = privateTempDir(join(tmpdir(), 'kteam-transcript-safe-'));
  const archive = new TranscriptArchive(sessionDir);
  assert.deepEqual(archive.search({sessionId, compactionId, query: 'anything'}), {hits: [], truncated: false});
  assert.deepEqual(archive.readRange({sessionId, compactionId}), {records: [], text: '', nextOffset: null});

  mkdirSync(join(sessionDir, 'transcripts'), {recursive: true});
  const file = transcriptArchivePath(sessionDir, sessionId);
  writeFileSync(file, '');
  chmodSync(file, 0o600);
  assert.deepEqual(archive.search({sessionId, compactionId, query: 'KEEP'}), {hits: [], truncated: false});
  assert.equal(archive.readRange({sessionId, compactionId}).text, '');

  writeFileSync(file, '{not-json\n{"sessionId":"other","compactionId":"cmp_archive_1","index":0,"role":"user","kind":"text","text":"LEAK"}\n{"sessionId":"sess_archive_1","compactionId":"cmp_archive_1","index":0,"role":"user","kind":"text","text":"SAFE_LINE"}\n');
  const recovered = archive.readRange({sessionId, compactionId});
  assert.equal(recovered.records.length, 1);
  assert.equal(recovered.records[0]?.text, 'SAFE_LINE');
  assert.doesNotMatch(recovered.text, /LEAK/);
});
