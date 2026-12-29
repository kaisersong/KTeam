import {test} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {createRequire} from 'node:module';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const yaml=createRequire(import.meta.url)('js-yaml') as {load:(text:string)=>any};
const {FULL_CORE_MATRIX,SLIM_CORE_MATRIX,isReleaseRef,matrixForMode,planCiRun,resolveCiMode}=await import(pathToFileURL(join(root,'scripts/ci-matrix.mjs')).href);
const {GROUPS,SLIM_GROUPS,groupsForMode,missingShardLabels,verifyReports}=await import(pathToFileURL(join(root,'scripts/test-report.mjs')).href);
const {WINDOWS_SMOKE_TESTS}=await import(pathToFileURL(join(root,'scripts/windows-smoke.mjs')).href);

test('CI mode stays slim on pull requests and main, and full on release branches, version tags and default dispatch',()=>{
 assert.equal(resolveCiMode({eventName:'pull_request',ref:'refs/pull/12/merge'}),'slim');
 assert.equal(resolveCiMode({eventName:'push',ref:'refs/heads/main'}),'slim');
 assert.equal(resolveCiMode({eventName:'push',ref:'refs/heads/release/v0.18.0'}),'full');
 assert.equal(resolveCiMode({eventName:'push',ref:'refs/tags/v0.18.0'}),'full');
 assert.equal(resolveCiMode({eventName:'workflow_dispatch'}),'full');
 assert.equal(resolveCiMode({eventName:'workflow_dispatch',requestedMode:'slim'}),'slim');
 assert.equal(resolveCiMode({eventName:'workflow_call',requestedMode:'full'}),'full');
 assert.equal(isReleaseRef('refs/heads/release/0.10.10'),true);
 assert.equal(isReleaseRef('refs/heads/codex/release-0-13-0'),false);
 assert.throws(()=>resolveCiMode({eventName:'push',ref:'refs/heads/main',requestedMode:'nightly'}),/invalid_ci_mode/);
 assert.throws(()=>resolveCiMode({eventName:'schedule',ref:'refs/heads/main'}),/invalid_ci_event/);
});

test('slim matrix keeps Node 24 POSIX full suites and Windows x64 smoke, and full matrix keeps every Windows shard',()=>{
 const slim=matrixForMode('slim');
 const full=matrixForMode('full');
 assert.deepEqual(slim.filter((entry:{os:string})=>entry.os==='ubuntu-latest').map((entry:{node:string})=>entry.node),['24.24.0']);
 assert.deepEqual(slim.filter((entry:{os:string})=>entry.os==='macos-15').map((entry:{node:string})=>entry.node),['24.24.0']);
 assert.equal(slim.some((entry:{node:string})=>entry.node==='22.24.0'),false);
 assert.deepEqual(slim.filter((entry:{suite:string})=>entry.suite==='smoke'),[{os:'windows-2022',arch:'x64',node:'24.24.0',shard:'1/1',suite:'smoke'}]);
 assert.equal(slim.some((entry:{os:string})=>entry.os==='windows-11-arm'),false);
 assert.equal(full.length,12);
 assert.deepEqual(full.filter((entry:{os:string})=>entry.os==='ubuntu-latest').map((entry:{node:string})=>entry.node).sort(),['22.24.0','24.24.0']);
 assert.deepEqual(full.filter((entry:{os:string})=>entry.os==='macos-15').map((entry:{node:string})=>entry.node).sort(),['22.24.0','24.24.0']);
 assert.equal(full.filter((entry:{os:string;arch:string;node:string})=>entry.os==='windows-2022'&&entry.arch==='x64'&&entry.node==='24.24.0').length,4);
 assert.equal(full.filter((entry:{os:string})=>entry.os==='windows-11-arm').length,2);
 assert.equal(full.every((entry:{suite:string})=>entry.suite==='full'),true);
 assert.deepEqual(planCiRun({eventName:'pull_request',ref:'refs/pull/1/merge'}).groups,SLIM_GROUPS);
 assert.deepEqual(SLIM_GROUPS.map((group:{platform:string;node:string})=>`${group.platform}:${group.node}`).sort(),['darwin:24.24.0','linux:24.24.0']);
 assert.deepEqual(groupsForMode('full'),GROUPS);
 assert.equal(SLIM_GROUPS.some((group:{platform:string})=>group.platform==='win32'),false);
 assert.equal(SLIM_GROUPS.some((group:{node:string})=>group.node==='22.24.0'),false);
});

test('Windows smoke inventory covers path, newline, lock, updater and workflow guard tests',()=>{
 for(const file of WINDOWS_SMOKE_TESTS){
  const source=file.replace(/^dist\/tests\//,'tests/').replace(/\.js$/,'.ts');
  assert.equal(existsSync(join(root,source)),true,source);
 }
 for(const required of ['windows-batch-path.test.js','windows-shell.test.js','source-eol.test.js','enterprise-connectors.test.js','updater.test.js','windows-private-host.test.js','decoupling.test.js','check-workflow.test.js']){
  assert.equal(WINDOWS_SMOKE_TESTS.includes('dist/tests/'+required),true,required);
 }
});

test('check workflow plans a dynamic matrix and verifies coverage against the selected mode',()=>{
 const workflow=yaml.load(readFileSync(join(root,'.github/workflows/check.yml'),'utf8'));
 assert.deepEqual(workflow.on.push.branches,['main','release/**']);
 assert.deepEqual(workflow.on.push.tags,['v*']);
 assert.equal(workflow.on.workflow_dispatch.inputs.mode.default,'full');
 assert.deepEqual(workflow.on.workflow_dispatch.inputs.mode.options,['full','slim']);
 assert.equal(workflow.on.workflow_call.inputs.mode.default,'full');
 assert.equal(workflow.jobs.plan.outputs.mode,'${{ steps.plan.outputs.mode }}');
 assert.equal(workflow.jobs.core.needs,'plan');
 assert.equal(workflow.jobs.core.strategy.matrix,'${{ fromJSON(needs.plan.outputs.matrix) }}');
 assert.deepEqual(workflow.jobs['verify-test-coverage'].needs,['plan','core']);
 const aggregate=workflow.jobs['verify-test-coverage'].steps.find((step:{run?:string})=>step.run==='node scripts/aggregate-test-reports.mjs .artifacts/test-reports');
 assert.equal(aggregate.env.KTEAM_CI_MODE,'${{ needs.plan.outputs.mode }}');
 assert.match(readFileSync(join(root,'.github/workflows/check.yml'),'utf8'),/matrix\.suite == 'smoke'/);
 assert.match(readFileSync(join(root,'.github/workflows/release.yml'),'utf8'),/mode: full/);
});

test('coverage aggregation names the missing upstream shard instead of a bare incomplete-set error',()=>{
 const revision='b'.repeat(40);
 const inventory=['a'].map(name=>({name,sha256:'a'.repeat(64)}));
 const report=(group:{platform:string;arch:string;node:string;count:number},index:number)=>({
  revision,platform:group.platform,arch:group.arch,node:group.node,shard:{index,count:group.count},inventory,files:['a'],stats:{tests:800,pass:800,fail:0,cancelled:0,skipped:0,todo:0},
 });
 const slimReports=SLIM_GROUPS.map((group:{platform:string;arch:string;node:string;count:number})=>report(group,1));
 assert.equal(verifyReports(slimReports,revision,SLIM_GROUPS).length,2);
 assert.throws(()=>verifyReports(slimReports,revision,GROUPS),/test_report_set_incomplete missing=.*linux\/x64\/node-22\.24\.0 1\/1/);
 assert.throws(()=>verifyReports(slimReports.slice(0,1),revision,SLIM_GROUPS),/missing=.*node-24\.24\.0 1\/1/);
 const missingArm=GROUPS.flatMap((group:{platform:string;arch:string;node:string;count:number})=>Array.from({length:group.count},(_,i)=>report(group,i+1))).filter((item:{arch:string;platform:string;shard:{index:number}})=>!(item.arch==='arm64'&&item.platform==='win32'&&item.shard.index===2));
 assert.deepEqual(missingShardLabels(missingArm,GROUPS),['win32/arm64/node-24.24.0 2/2']);
 assert.throws(()=>verifyReports(missingArm,revision,GROUPS),/missing=win32\/arm64\/node-24\.24\.0 2\/2/);
});
