import {test} from 'node:test';import assert from 'node:assert/strict';import {spawnSync} from 'node:child_process';import {pathToFileURL} from 'node:url';import {resolve} from 'node:path';
import {readFileSync} from 'node:fs';
const {parseStats,assertFloor,partition,verifyReports,GROUPS}=await import(new URL('../../scripts/test-report.mjs',import.meta.url).href);
test('Windows CI shards can run past 45 minutes and leave time for setup and cleanup in the 75 minute step',async()=>{
 const {windowsTestWatchdog}=await import(new URL('../../scripts/run-tests.mjs',import.meta.url).href);
 const minute=60_000;
 assert.deepEqual(windowsTestWatchdog({index:1,count:1}),{timeout:45*minute,killSignal:'SIGKILL'});
 for(const count of [2,4])for(let index=1;index<=count;index++){
  const watchdog=windowsTestWatchdog({index,count});
  assert.equal(watchdog.timeout,60*minute);
  assert.equal(watchdog.killSignal,'SIGKILL');
 }
});
test('declared test counts include platform skips and malformed summaries fail closed',()=>{
 const stats=parseStats('# tests 772\n# pass 752\n# fail 0\n# cancelled 0\n# skipped 20\n# todo 0\n');assert.equal(assertFloor(stats,772).tests,772);assert.equal(stats.skipped,20);assert.throws(()=>parseStats('# tests 772'));assert.throws(()=>assertFloor({...stats,fail:1},772));
});
test('the real floor checker exits nonzero for lost tests or an uncalibrated floor without deleting a test or bypassing the runner',()=>{
 const script=pathToFileURL(resolve('scripts/test-report.mjs')).href;
 for(const [tests,minimum,success] of [[771,772,false],[772,772,true],[772,1,false]]){
  const source=`import {assertFloor} from ${JSON.stringify(script)};assertFloor({tests:${tests},pass:750,fail:0,cancelled:0,skipped:22,todo:0},${minimum})`;
  assert.equal(spawnSync(process.execPath,['--input-type=module','-e',source],{encoding:'utf8'}).status===0,success);
 }
});
test('CI aggregation rejects missing, duplicate and changed shard inventories and counts every assigned file exactly once',()=>{
 const inventory=['a','b','c','d'].map(name=>({name,sha256:'a'.repeat(64)})),revision='b'.repeat(40),group={platform:'win32',arch:'x64',node:'24.24.0',count:2};
 const reports=[1,2].map(index=>({revision,platform:group.platform,arch:group.arch,node:group.node,shard:{index,count:2},inventory,files:partition(inventory.map(i=>i.name),{index,count:2}),stats:{tests:400,pass:390,fail:0,cancelled:0,skipped:10,todo:0}}));
 assert.equal(verifyReports(reports,revision,[group])[0].tests,800);assert.throws(()=>verifyReports(reports.slice(0,1),revision,[group]));assert.throws(()=>verifyReports([reports[0],reports[0]],revision,[group]));assert.throws(()=>verifyReports([reports[0],{...reports[1],arch:'arm64'}],revision,[group]));assert.throws(()=>verifyReports([reports[0],{...reports[1],files:['a','d']}],revision,[group]));assert.throws(()=>verifyReports(reports,'c'.repeat(40),[group]));
});

test('Windows x64 Node 24 covers all four configured jobs and refuses stale two-way reports',async()=>{
 const {FULL_CORE_MATRIX}=await import(new URL('../../scripts/ci-matrix.mjs',import.meta.url).href);
 const shards=FULL_CORE_MATRIX.filter((entry:{os:string;arch:string;node:string;suite:string})=>entry.os==='windows-2022'&&entry.arch==='x64'&&entry.node==='24.24.0'&&entry.suite==='full').map((entry:{shard:string})=>entry.shard);
 assert.deepEqual(shards.sort(),['1/4','2/4','3/4','4/4']);
 assert.equal(FULL_CORE_MATRIX.length,12);
 assert.equal(FULL_CORE_MATRIX.some((entry:{os:string;node:string})=>entry.os==='ubuntu-latest'&&entry.node==='22.24.0'),true);
 assert.equal(FULL_CORE_MATRIX.some((entry:{os:string;node:string})=>entry.os==='macos-15'&&entry.node==='22.24.0'),true);
 assert.match(readFileSync('.github/workflows/check.yml','utf8'),/fromJSON\(needs\.plan\.outputs\.matrix\)/);
 const group=GROUPS.find((g:{platform:string;arch:string;node:string})=>g.platform==='win32'&&g.arch==='x64'&&g.node==='24.24.0');
 assert.equal(group.count,4);
 const revision='b'.repeat(40),names=Array.from({length:11},(_,i)=>'test-'+i);
 const inventory=names.map(name=>({name,sha256:'a'.repeat(64)}));
 const reports=[1,2,3,4].map(index=>{
  const shard={index,count:4};
  return {...group,revision,inventory,shard,files:partition(names,shard),stats:{tests:200,pass:200,fail:0,cancelled:0,skipped:0,todo:0}};
 });
 assert.equal(verifyReports(reports,revision,[group])[0].tests,800);
 assert.deepEqual(reports.flatMap(r=>r.files).sort(),[...names].sort());
 const firstThree=reports.slice(0,3);
 assert.throws(()=>verifyReports(firstThree,revision,[group]),/test_report_set_incomplete missing=win32\/x64\/node-24\.24\.0 4\/4/);
 assert.throws(()=>verifyReports([...firstThree,reports[0]],revision,[group]),/test_shards_missing_or_duplicated/);
 const stale={...reports[3],shard:{index:4,count:2}};
 assert.throws(()=>verifyReports([...firstThree,stale],revision,[group]),/test_shard_coverage_mismatch/);
});
