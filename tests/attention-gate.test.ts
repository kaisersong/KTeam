import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {attentionLevel} from '../src/service/attention-level.js';
import {admitAttention,L2_BATCH_MS} from '../src/service/attention-gate.js';
import {enqueueAttentionInbox,listAttentionInbox} from '../src/service/attention-inbox.js';
import {privateTempDir as mkdtempSync} from './helpers/private-temp.js';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {rmSync} from 'node:fs';

test('attentionLevel classifies questions, approvals, blocks and accepted deliveries as L2',()=>{
 assert.equal(attentionLevel({kind:'question'}),'L2');
 assert.equal(attentionLevel({kind:'input_required'}),'L2');
 assert.equal(attentionLevel({kind:'approval'}),'L2');
 assert.equal(attentionLevel({kind:'blocked'}),'L2');
 assert.equal(attentionLevel({kind:'failed'}),'L2');
 assert.equal(attentionLevel({kind:'completed',accepted:true}),'L2');
 assert.equal(attentionLevel({kind:'completed',taskState:'accepted'}),'L2');
 assert.equal(attentionLevel({executionState:'input_required'}),'L2');
});

test('attentionLevel classifies ordinary completion and progress as L1',()=>{
 assert.equal(attentionLevel({kind:'completed'}),'L1');
 assert.equal(attentionLevel({kind:'progress'}),'L1');
 assert.equal(attentionLevel({kind:'cancelled'}),'L1');
 assert.equal(attentionLevel({kind:'assistant',progress:true}),'L1');
 assert.equal(attentionLevel({executionState:'running'}),'L1');
});

test('attentionLevel classifies peer intermediate states and unchanged routine runs as L0',()=>{
 assert.equal(attentionLevel({kind:'progress',peer:true}),'L0');
 assert.equal(attentionLevel({kind:'started',peer:true}),'L0');
 assert.equal(attentionLevel({executionState:'running',peer:true}),'L0');
 assert.equal(attentionLevel({kind:'completed',routine:true,unchanged:true}),'L0');
 assert.equal(attentionLevel({kind:'heartbeat'}),'L0');
});

test('admitAttention drops L0, batches L2 for 2s, and defers L1 while typing',()=>{
 const now=1_000_000;
 assert.equal(admitAttention({kind:'progress',peer:true},{now}).decision,'drop');
 assert.equal(admitAttention({kind:'approval'},{now,l2WindowStartedAt:now}).reason,'l2_batch');
 assert.equal(admitAttention({kind:'approval'},{now:now+L2_BATCH_MS,l2WindowStartedAt:now}).decision,'admit');
 assert.equal(admitAttention({kind:'completed'},{now,typing:true}).reason,'typing');
 assert.equal(admitAttention({kind:'completed'},{now,typing:false}).decision,'admit');
 assert.equal(admitAttention({kind:'approval'},{now:now+L2_BATCH_MS,l2WindowStartedAt:now,typing:true}).decision,'admit');
});

test('admitAttention still applies quiet, foreground suppression and the per-minute rate limit',()=>{
 const now=2_000_000;
 assert.equal(admitAttention({kind:'completed'},{now,quiet:true}).reason,'quiet');
 assert.equal(admitAttention({kind:'question'},{now,foreground:true,l2WindowStartedAt:now-L2_BATCH_MS}).reason,'foreground');
 assert.equal(admitAttention({kind:'completed'},{now,applyRateLimit:true,attemptsInLastMinute:3}).reason,'rate_limited');
 assert.equal(admitAttention({kind:'completed'},{now,enabled:false}).reason,'disabled');
});

test('conversation-activity owner notification no longer calls the system notifier directly',()=>{
 const source=readFileSync('runtime-core/src/runtime/conversation-activity/owner-notification.ts','utf8');
 assert.doesNotMatch(source,/osascript|notify-send|display notification/);
 assert.match(source,/admitAttention/);
 assert.match(source,/enqueueAttentionInbox/);
 assert.match(source,/attentionLevel|attentionFactFromActivity/);
});

test('owner hand-off writes the shared inbox instead of presenting an OS notification',()=>{
 const root=mkdtempSync(join(tmpdir(),'kteam-attention-inbox-'));
 try{
  const item=enqueueAttentionInbox({key:'activity:demo',fact:{kind:'completed'},title:'kteam 工作状态已更新',body:'会话中有新的工作进展，请打开原会话查看。',at:Date.now()},root);
  const listed=listAttentionInbox(Date.now(),root);
  assert.equal(listed.length,1);
  assert.equal(listed[0]!.key,item.key);
  assert.equal(attentionLevel(listed[0]!.fact),'L1');
 }finally{rmSync(root,{recursive:true,force:true});}
});
