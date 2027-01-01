import assert from 'node:assert/strict';
import {test} from 'node:test';
import {pathToFileURL} from 'node:url';
import {resolve} from 'node:path';

test('发布回归按分片核对，缺失、跳过、重名和只打印用例名均不能通过',async()=>{
 const {releaseChecks,verifyReleaseChecks}=await import(pathToFileURL(resolve('scripts/release-regressions.mjs')).href);
 const files:string[]=releaseChecks.map(([, ,suite]:string[])=>'dist/tests/'+suite+'.test.js');
 const results:string[]=releaseChecks.map(([, , ,title]:string[],i:number)=>'ok '+(i+1)+' - '+title);
 const all=results.join('\n');
 assert.equal(verifyReleaseChecks(files,files,all).length,results.length);
 assert.equal(verifyReleaseChecks(files,[files[0]],results[0]).length,1);
 assert.throws(()=>verifyReleaseChecks(files.slice(1),files.slice(1),all),/release_suite_missing/);
 for(const line of ['# '+results[0],results[0]+' # SKIP',results[0]+' # TODO','not '+results[0],
  '    '+results[0],results[0]+'\n'+results[0]]){
  assert.throws(()=>verifyReleaseChecks(files,[files[0]],line),/release_case_missing/);
 }
});
