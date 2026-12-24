import test from 'node:test';
import assert from 'node:assert/strict';
import {
 DEFAULT_PREWARM_TTL_MS,
 matchPrewarmWhitelist,
 PartialTranscriptPrewarm,
 samePrewarmIntent
} from '../desktop/voice-partial-prewarm.js';

const flush=()=>new Promise(resolve=>setImmediate(resolve));

test('matchPrewarmWhitelist accepts deterministic short commands and does not false-reject Nano/Postman/TextEdit/Deno/Rhino',()=>{
 const showSidebar=matchPrewarmWhitelist('展开侧边栏');
 assert.equal(showSidebar?.kind,'navigation');
 if(showSidebar?.kind==='navigation'){
  assert.equal(showSidebar.target,'sidebar');
  assert.equal(showSidebar.action,'show');
 }

 const hideSidebar=matchPrewarmWhitelist('请收起左侧侧栏。');
 assert.equal(hideSidebar?.kind,'navigation');
 const hideToolbar=matchPrewarmWhitelist('隐藏工具栏');
 assert.equal(hideToolbar?.kind,'navigation');

 const switchApp=matchPrewarmWhitelist('切换到微信');
 assert.equal(switchApp?.kind,'switch_app');
 assert.equal(samePrewarmIntent(switchApp!,matchPrewarmWhitelist('切到 微信')!),true);

 for(const app of ['Deno','Rhino','Nano','Postman','TextEdit']){
  const m=matchPrewarmWhitelist(`切换到 ${app}`);
  assert.equal(m?.kind,'switch_app',`expected whitelist match for app ${app}`);
 }
});

test('matchPrewarmWhitelist rejects negations, write/side-effect commands, and long utterances',()=>{
 const rejected=[
  '',
  '   ',
  '不要展开侧边栏',
  '别切到微信',
  '展开侧边栏算了',
  '展开侧边栏算啦',
  '不想切到微信',
  '等一下',
  '撤回',
  'undo',
  'nope',
  '取消切换',
  '发送消息给张三',
  '删除这条记录',
  '点击确认并支付',
  '保存当前文件',
  '关闭这个窗口',
  '输入你好世界',
  '帮我展开侧边栏顺便看一下今天的日程安排然后发消息给群里'
 ];
 for(const sample of rejected){
  assert.equal(matchPrewarmWhitelist(sample),undefined,`expected rejection for: ${sample}`);
 }
});

test('PartialTranscriptPrewarm rejects in-flight claim, fails closed on missing snapshot, and hits once after resolve',async()=>{
 let now=1000;
 let releasePrepare!:()=>void;
 const prepared:string[]=[];
 const prewarm=new PartialTranscriptPrewarm<{controls:string[]}>(
  async intent=>{
   prepared.push(intent.canonical);
   await new Promise<void>(resolve=>{releasePrepare=resolve;});
   return {snapshotId:'snap-1',data:{controls:['sidebar-toggle']}};
  },
  {now:()=>now}
 );

 // 1. In-flight claim must fail closed (H3b)
 assert.equal(prewarm.onPartial('展开侧边栏'),true);
 assert.equal(prewarm.claim('展开侧边栏','snap-1'),undefined);
 releasePrepare?.();
 await flush();

 // 2. Resolved prepare hits once with matching snapshot and fails closed when snapshot omitted (H3a)
 assert.equal(prewarm.onPartial('展开侧边栏'),true);
 assert.equal(prewarm.onPartial('请展开侧边栏'),true);
 await flush();
 releasePrepare();
 await flush();
 assert.equal(prewarm.claim('展开侧边栏',undefined),undefined);

 assert.equal(prewarm.onPartial('展开侧边栏'),true);
 await flush();
 releasePrepare();
 await flush();
 now+=500;
 const hit=prewarm.claim('展开侧边栏','snap-1');
 assert.ok(hit);
 assert.equal(hit.ready,true);
 assert.equal(hit.readonly,true);
 assert.equal(hit.snapshotId,'snap-1');
 assert.deepEqual(hit.data,{controls:['sidebar-toggle']});
 // One-shot consumption
 assert.equal(prewarm.claim('展开侧边栏','snap-1'),undefined);
});

test('PartialTranscriptPrewarm aborts signal and invalidates with zero side effects on empty partial, rephrase, negation, TTL, snapshot drift, and stop',async()=>{
 let now=2000;
 const reasons:string[]=[];
 const signals:AbortSignal[]=[];
 const prewarm=new PartialTranscriptPrewarm<string>(
  async(_intent,signal)=>{
   signals.push(signal);
   return {snapshotId:'snap-a',data:'ready'};
  },
  {ttlMs:DEFAULT_PREWARM_TTL_MS,now:()=>now,onInvalidate:r=>reasons.push(r)}
 );

 // Empty partial clears active entry and aborts signal
 assert.equal(prewarm.onPartial('展开侧边栏'),true);
 await flush();
 assert.equal(prewarm.onPartial('   '),false);
 assert.equal(prewarm.active,undefined);
 assert.equal(signals[0]?.aborted,true);

 // Negation during partial immediately invalidates
 assert.equal(prewarm.onPartial('展开侧边栏'),true);
 await flush();
 assert.equal(prewarm.onPartial('展开侧边栏算啦'),false);
 assert.equal(prewarm.claim('展开侧边栏','snap-a'),undefined);
 assert.ok(reasons.includes('negated'));

 // Final mismatch invalidates
 assert.equal(prewarm.onPartial('展开侧边栏'),true);
 await flush();
 assert.equal(prewarm.claim('收起侧边栏','snap-a'),undefined);
 assert.ok(reasons.includes('mismatch'));

 // TTL expiry invalidates
 assert.equal(prewarm.onPartial('隐藏工具栏'),true);
 await flush();
 now+=DEFAULT_PREWARM_TTL_MS+1;
 assert.equal(prewarm.claim('隐藏工具栏','snap-a'),undefined);
 assert.ok(reasons.includes('expired'));

 // Snapshot drift invalidates
 assert.equal(prewarm.onPartial('切换到 Safari'),true);
 await flush();
 assert.equal(prewarm.claim('切换到 Safari','snap-b'),undefined);
 assert.ok(reasons.includes('snapshot_changed'));

 // Explicit stop invalidates
 assert.equal(prewarm.onPartial('切换到微信'),true);
 prewarm.invalidate('stopped');
 assert.equal(prewarm.claim('切换到微信','snap-a'),undefined);
 assert.ok(reasons.includes('stopped'));
});

test('synchronous throw in prepareReadOnly is caught and invalidates without disrupting caller',async()=>{
 const reasons:string[]=[];
 const prewarm=new PartialTranscriptPrewarm(()=>{throw new Error('sync_boom');},{onInvalidate:r=>reasons.push(r)});
 assert.doesNotThrow(()=>{prewarm.onPartial('展开侧边栏');});
 await flush();
 assert.equal(prewarm.active,undefined);
 assert.ok(reasons.includes('disallowed'));
});

test('non-whitelist partial transcripts never trigger prepare',()=>{
 let calls=0;
 const prewarm=new PartialTranscriptPrewarm(()=>{calls++;});
 assert.equal(prewarm.onPartial('发送这条消息'),false);
 assert.equal(prewarm.onPartial('删除刚才的内容'),false);
 assert.equal(calls,0);
});
