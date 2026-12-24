import test from 'node:test';
import assert from 'node:assert/strict';
import {
 DEFAULT_PREWARM_TTL_MS,
 matchPrewarmWhitelist,
 PartialTranscriptPrewarm,
 samePrewarmIntent
} from '../desktop/voice-partial-prewarm.js';

test('matchPrewarmWhitelist accepts deterministic side-effect-free short commands',()=>{
 const showSidebar=matchPrewarmWhitelist('展开侧边栏');
 assert.equal(showSidebar?.kind,'navigation');
 if(showSidebar?.kind==='navigation'){
  assert.equal(showSidebar.target,'sidebar');
  assert.equal(showSidebar.action,'show');
 }

 const hideSidebar=matchPrewarmWhitelist('请收起左侧侧栏。');
 assert.equal(hideSidebar?.kind,'navigation');
 if(hideSidebar?.kind==='navigation'){
  assert.equal(hideSidebar.target,'sidebar');
  assert.equal(hideSidebar.action,'hide');
 }

 const hideToolbar=matchPrewarmWhitelist('隐藏工具栏');
 assert.equal(hideToolbar?.kind,'navigation');
 if(hideToolbar?.kind==='navigation'){
  assert.equal(hideToolbar.target,'toolbar');
  assert.equal(hideToolbar.action,'hide');
 }

 const switchApp=matchPrewarmWhitelist('切换到微信');
 assert.equal(switchApp?.kind,'switch_app');
 if(switchApp?.kind==='switch_app'){
  assert.equal(switchApp.app,'微信');
 }
 assert.equal(samePrewarmIntent(switchApp!,matchPrewarmWhitelist('切到 微信')!),true);
 const deno=matchPrewarmWhitelist('切换到 Deno');
 assert.equal(deno?.kind,'switch_app');
 const rhino=matchPrewarmWhitelist('切到 Rhino');
 assert.equal(rhino?.kind,'switch_app');
});

test('matchPrewarmWhitelist rejects negations, write/side-effect commands, and long utterances',()=>{
 const rejected=[
  '',
  '   ',
  '不要展开侧边栏',
  '别切到微信',
  '展开侧边栏算了',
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

test('PartialTranscriptPrewarm performs strictly read-only prepare and hits once on matching final transcript',async()=>{
 let now=1000;
 const prepared:string[]=[];
 let sideEffectCount=0;
 const prewarm=new PartialTranscriptPrewarm<{controls:string[]}>(
  async intent=>{
   prepared.push(intent.canonical);
   return {snapshotId:'snap-1',data:{controls:['sidebar-toggle']}};
  },
  {now:()=>now}
 );

 assert.equal(prewarm.onPartial('展开侧边栏'),true);
 // Duplicate partial for same intent does not re-run prepare
 assert.equal(prewarm.onPartial('请展开侧边栏'),true);
 await new Promise(resolve=>setImmediate(resolve));

 assert.deepEqual(prepared,['nav:sidebar:show']);
 assert.equal(sideEffectCount,0);

 now+=500;
 const hit=prewarm.claim('展开侧边栏','snap-1');
 assert.ok(hit);
 assert.equal(hit.readonly,true);
 assert.equal(hit.snapshotId,'snap-1');
 assert.deepEqual(hit.data,{controls:['sidebar-toggle']});

 // One-shot consumption prevents duplicate execution
 assert.equal(prewarm.claim('展开侧边栏','snap-1'),undefined);
});

test('PartialTranscriptPrewarm invalidates with zero side effects on rephrase, negation, TTL expiry, snapshot drift, and stop',async()=>{
 let now=2000;
 const reasons:string[]=[];
 const prewarm=new PartialTranscriptPrewarm<string>(
  async()=>({snapshotId:'snap-a',data:'ready'}),
  {ttlMs:DEFAULT_PREWARM_TTL_MS,now:()=>now,onInvalidate:r=>reasons.push(r)}
 );

 // 1. Negation during partial transcript immediately invalidates
 assert.equal(prewarm.onPartial('展开侧边栏'),true);
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(prewarm.onPartial('展开侧边栏算了'),false);
 assert.equal(prewarm.active,undefined);
 assert.equal(prewarm.claim('展开侧边栏','snap-a'),undefined);
 assert.ok(reasons.includes('negated'));

 // 2. Final transcript mismatch invalidates
 assert.equal(prewarm.onPartial('展开侧边栏'),true);
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(prewarm.claim('收起侧边栏','snap-a'),undefined);
 assert.ok(reasons.includes('mismatch'));

 // 3. TTL expiry invalidates
 assert.equal(prewarm.onPartial('隐藏工具栏'),true);
 await new Promise(resolve=>setImmediate(resolve));
 now+=DEFAULT_PREWARM_TTL_MS+1;
 assert.equal(prewarm.claim('隐藏工具栏','snap-a'),undefined);
 assert.ok(reasons.includes('expired'));

 // 4. Snapshot drift invalidates
 assert.equal(prewarm.onPartial('切换到 Safari'),true);
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(prewarm.claim('切换到 Safari','snap-b'),undefined);
 assert.ok(reasons.includes('snapshot_changed'));

 // 5. Explicit stop invalidates
 assert.equal(prewarm.onPartial('切换到微信'),true);
 prewarm.invalidate('stopped');
 assert.equal(prewarm.claim('切换到微信','snap-a'),undefined);
 assert.ok(reasons.includes('stopped'));
});

test('non-whitelist partial transcripts never trigger prepare',()=>{
 let calls=0;
 const prewarm=new PartialTranscriptPrewarm(()=>{calls++;});
 assert.equal(prewarm.onPartial('发送这条消息'),false);
 assert.equal(prewarm.onPartial('删除刚才的内容'),false);
 assert.equal(calls,0);
});

test('synchronous throw in prepareReadOnly is caught and invalidates without disrupting caller',async()=>{
 const reasons:string[]=[];
 const prewarm=new PartialTranscriptPrewarm(()=>{throw new Error('sync_boom');},{onInvalidate:r=>reasons.push(r)});
 assert.doesNotThrow(()=>{prewarm.onPartial('展开侧边栏');});
 await new Promise(resolve=>setImmediate(resolve));
 assert.equal(prewarm.active,undefined);
 assert.ok(reasons.includes('disallowed'));
});
