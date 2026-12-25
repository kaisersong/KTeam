import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const read=(file:string)=>readFileSync(join(root,file),'utf8');
const yaml=createRequire(import.meta.url)('js-yaml') as {load:(text:string)=>any};

const SELF_HOSTED_MAC=['self-hosted','macOS','ARM64','kmm-push'] as const;
const RUNS_ON="${{ matrix.os == 'macos-15' && (github.event_name == 'push' || github.event_name == 'workflow_dispatch') && fromJSON('[\"self-hosted\", \"macOS\", \"ARM64\", \"kmm-push\"]') || matrix.os }}";

function resolveRunsOn(runsOn:string,os:string,eventName:string){
 assert.equal(runsOn,RUNS_ON);
 // GitHub && / || return operand values; fromJSON turns the label list into the runs-on array.
 const trustedMac=os==='macos-15'&&(eventName==='push'||eventName==='workflow_dispatch');
 return trustedMac?[...SELF_HOSTED_MAC]:os;
}

test('macOS check jobs keep macos-15 matrix labels and route only trusted events to the self-hosted runner',()=>{
 const workflow=yaml.load(read('.github/workflows/check.yml'));
 const core=workflow.jobs.core;
 assert.equal(core['runs-on'],RUNS_ON);
 const macEntries=core.strategy.matrix.include.filter((entry:{os:string})=>entry.os==='macos-15');
 assert.deepEqual(macEntries.map((entry:{node:string})=>entry.node).sort(),['22.24.0','24.24.0']);
 for(const entry of macEntries)assert.equal(entry.arch,'arm64');
 assert.match(read('.github/workflows/check.yml'),/name: test-report-\$\{\{ matrix\.os \}\}-\$\{\{ matrix\.node \}\}-\$\{\{ strategy\.job-index \}\}/);
 assert.match(read('scripts/aggregate-test-reports.mjs'),/verifyReports\(reports,revision\)/);
 assert.equal(workflow.on.pull_request,null);
 assert.ok(workflow.on.push);
 assert.equal(workflow.on.workflow_dispatch,null);
 assert.ok(workflow.on.workflow_call);

 const events=['push','workflow_dispatch','pull_request','pull_request_target','workflow_call'];
 const systems=[...new Set(core.strategy.matrix.include.map((entry:{os:string})=>entry.os))] as string[];
 for(const os of systems){
  for(const eventName of events){
   const resolved=resolveRunsOn(core['runs-on'],os,eventName);
   if(os==='macos-15'&&(eventName==='push'||eventName==='workflow_dispatch'))assert.deepEqual(resolved,[...SELF_HOSTED_MAC],`${os} ${eventName}`);
   else assert.equal(resolved,os,`${os} ${eventName}`);
   if(eventName==='pull_request'||eventName==='pull_request_target')assert.equal(Array.isArray(resolved),false,`${os} ${eventName}`);
  }
 }
});

test('desktop release signing stays on hosted macos-15 and still calls the shared check workflow',()=>{
 const release=yaml.load(read('.github/workflows/release.yml'));
 assert.equal(release.jobs['build-mac']['runs-on'],'macos-15');
 assert.equal(release.jobs['release-checks'].uses,'./.github/workflows/check.yml');
 assert.doesNotMatch(read('.github/workflows/release.yml'),/self-hosted|kmm-push/);
});
