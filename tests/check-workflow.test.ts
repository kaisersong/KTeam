import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const read=(file:string)=>readFileSync(join(root,file),'utf8');
const yaml=createRequire(import.meta.url)('js-yaml') as {load:(text:string)=>any};
const {FULL_CORE_MATRIX,SLIM_CORE_MATRIX}=await import(new URL('../../scripts/ci-matrix.mjs',import.meta.url).href) as {FULL_CORE_MATRIX:Array<{os:string;arch:string;node:string;shard:string;suite:string}>;SLIM_CORE_MATRIX:Array<{os:string;arch:string;node:string;shard:string;suite:string}>};

const SELF_HOSTED_MAC=['self-hosted','macOS','ARM64','kmm-push'] as const;
const RUNS_ON="${{ matrix.os == 'macos-15' && (github.event_name == 'push' || github.event_name == 'workflow_dispatch' || (github.event_name == 'pull_request' && (github.event.pull_request.head.repo.full_name == github.repository || contains(github.event.pull_request.labels.*.name, 'kmm-approved')))) && fromJSON('[\"self-hosted\", \"macOS\", \"ARM64\", \"kmm-push\"]') || matrix.os }}";
const REPOSITORY='kaisersong/KTeam';

type RouteInput={
 os:string;
 eventName:string;
 headRepo?:string|null;
 labels?:readonly string[];
};

function resolveRunsOn(runsOn:string,input:RouteInput){
 assert.equal(runsOn,RUNS_ON);
 // GitHub && / || return operand values; fromJSON turns the label list into the runs-on array.
 const sameRepo=input.headRepo===REPOSITORY;
 const approved=Boolean(input.labels?.includes('kmm-approved'));
 const trustedMac=input.os==='macos-15'&&(
  input.eventName==='push'
  ||input.eventName==='workflow_dispatch'
  ||(input.eventName==='pull_request'&&(sameRepo||approved))
 );
 return trustedMac?[...SELF_HOSTED_MAC]:input.os;
}

test('macOS check jobs keep macos-15 matrix labels and route trusted events plus approved pull requests to the self-hosted runner',()=>{
 const workflow=yaml.load(read('.github/workflows/check.yml'));
 const core=workflow.jobs.core;
 assert.equal(core['runs-on'],RUNS_ON);
 const macEntries=FULL_CORE_MATRIX.filter((entry:{os:string})=>entry.os==='macos-15');
 assert.deepEqual(macEntries.map((entry:{node:string})=>entry.node).sort(),['22.24.0','24.24.0']);
 for(const entry of macEntries)assert.equal(entry.arch,'arm64');
 assert.deepEqual(SLIM_CORE_MATRIX.filter((entry:{os:string})=>entry.os==='macos-15').map((entry:{node:string})=>entry.node),['24.24.0']);
 assert.equal(SLIM_CORE_MATRIX.some((entry:{node:string})=>entry.node==='22.24.0'),false);
 assert.equal(core.strategy.matrix,'${{ fromJSON(needs.plan.outputs.matrix) }}');
 assert.match(read('.github/workflows/check.yml'),/name: test-report-\$\{\{ matrix\.os \}\}-\$\{\{ matrix\.node \}\}-\$\{\{ strategy\.job-index \}\}/);
 assert.match(read('scripts/aggregate-test-reports.mjs'),/verifyReports\(reports,revision,groupsForMode\(mode\)\)/);
 assert.deepEqual(workflow.on.pull_request.types,['opened','synchronize','reopened','labeled','unlabeled']);
 assert.ok(workflow.on.push);
 assert.equal(workflow.on.workflow_dispatch.inputs.mode.default,'full');
 assert.ok(workflow.on.workflow_call);
 assert.match(RUNS_ON,/github\.event\.pull_request\.head\.repo\.full_name == github\.repository/);
 assert.match(RUNS_ON,/contains\(github\.event\.pull_request\.labels\.\*\.name, 'kmm-approved'\)/);

 const systems=[...new Set(FULL_CORE_MATRIX.map((entry:{os:string})=>entry.os))] as string[];
 const cases:Array<RouteInput&{selfHosted:boolean}>=[
  {os:'macos-15',eventName:'push',selfHosted:true},
  {os:'macos-15',eventName:'workflow_dispatch',selfHosted:true},
  {os:'macos-15',eventName:'workflow_call',selfHosted:false},
  {os:'macos-15',eventName:'pull_request_target',headRepo:REPOSITORY,selfHosted:false},
  {os:'macos-15',eventName:'pull_request',headRepo:REPOSITORY,selfHosted:true},
  {os:'macos-15',eventName:'pull_request',headRepo:REPOSITORY,labels:['kmm-approved'],selfHosted:true},
  {os:'macos-15',eventName:'pull_request',headRepo:'contributor/KTeam',selfHosted:false},
  {os:'macos-15',eventName:'pull_request',headRepo:'contributor/KTeam',labels:['bug'],selfHosted:false},
  {os:'macos-15',eventName:'pull_request',headRepo:'contributor/KTeam',labels:['kmm-approved'],selfHosted:true},
  {os:'macos-15',eventName:'pull_request',headRepo:null,selfHosted:false},
  {os:'macos-15',eventName:'pull_request',headRepo:null,labels:['kmm-approved'],selfHosted:true},
 ];
 for(const os of systems){
  for(const eventName of ['push','workflow_dispatch','pull_request','pull_request_target','workflow_call']){
   const resolved=resolveRunsOn(core['runs-on'],{os,eventName,headRepo:eventName==='pull_request'?REPOSITORY:undefined});
   const expectSelfHosted=os==='macos-15'&&(eventName==='push'||eventName==='workflow_dispatch'||eventName==='pull_request');
   if(expectSelfHosted)assert.deepEqual(resolved,[...SELF_HOSTED_MAC],`${os} ${eventName}`);
   else assert.equal(resolved,os,`${os} ${eventName}`);
  }
 }
 for(const entry of cases){
  const resolved=resolveRunsOn(core['runs-on'],entry);
  if(entry.selfHosted)assert.deepEqual(resolved,[...SELF_HOSTED_MAC],JSON.stringify(entry));
  else assert.equal(resolved,entry.os,JSON.stringify(entry));
 }
 for(const os of systems.filter(name=>name!=='macos-15')){
  assert.equal(resolveRunsOn(core['runs-on'],{os,eventName:'pull_request',headRepo:REPOSITORY}),os);
  assert.equal(resolveRunsOn(core['runs-on'],{os,eventName:'pull_request',headRepo:'contributor/KTeam',labels:['kmm-approved']}),os);
 }
});

test('desktop release signing stays on hosted macos-15 and still calls the shared check workflow',()=>{
 const release=yaml.load(read('.github/workflows/release.yml'));
 assert.equal(release.jobs['build-mac']['runs-on'],'macos-15');
 assert.equal(release.jobs['release-checks'].uses,'./.github/workflows/check.yml');
 assert.equal(release.jobs['release-checks'].with.mode,'full');
 assert.doesNotMatch(read('.github/workflows/release.yml'),/self-hosted|kmm-push/);
});

test('checks and both desktop builds fetch the same pinned public plugins without private credentials',()=>{
 const checks=yaml.load(read('.github/workflows/check.yml'));
 const release=yaml.load(read('.github/workflows/release.yml'));
 assert.equal(release.jobs['release-checks'].secrets,undefined);
 for(const job of [checks.jobs.core,release.jobs['build-mac'],release.jobs['build-windows']]){
  const plugins=job.steps.filter((step:{with?:{path?:string}})=>step.with?.path==='creator-plugins');
  assert.equal(plugins.length,1);
  assert.match(plugins[0].uses,/^actions\/checkout@/);
  assert.deepEqual(plugins[0].with,{
   repository:'kaisersong/kai-xiaok-plugins',
   ref:'${{ steps.pins.outputs.creator_plugins }}',
   path:'creator-plugins',
   'persist-credentials':false,
  });
 }
});
