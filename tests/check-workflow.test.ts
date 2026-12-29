import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';

const root=resolve(dirname(fileURLToPath(import.meta.url)),'../..');
const read=(file:string)=>readFileSync(join(root,file),'utf8');
const yaml=createRequire(import.meta.url)('js-yaml') as {load:(text:string)=>any};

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
 const macEntries=core.strategy.matrix.include.filter((entry:{os:string})=>entry.os==='macos-15');
 assert.deepEqual(macEntries.map((entry:{node:string})=>entry.node).sort(),['22.24.0','24.24.0']);
 for(const entry of macEntries)assert.equal(entry.arch,'arm64');
 assert.match(read('.github/workflows/check.yml'),/name: test-report-\$\{\{ matrix\.os \}\}-\$\{\{ matrix\.node \}\}-\$\{\{ strategy\.job-index \}\}/);
 assert.match(read('scripts/aggregate-test-reports.mjs'),/verifyReports\(reports,revision\)/);
 assert.deepEqual(workflow.on.pull_request.types,['opened','synchronize','reopened','labeled','unlabeled']);
 assert.ok(workflow.on.push);
 assert.equal(workflow.on.workflow_dispatch,null);
 assert.ok(workflow.on.workflow_call);
 assert.match(RUNS_ON,/github\.event\.pull_request\.head\.repo\.full_name == github\.repository/);
 assert.match(RUNS_ON,/contains\(github\.event\.pull_request\.labels\.\*\.name, 'kmm-approved'\)/);

 const systems=[...new Set(core.strategy.matrix.include.map((entry:{os:string})=>entry.os))] as string[];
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

test('a TestFlight-only build verifies the requested main revision and pins signing to the verified checkout',()=>{
 const mobile=yaml.load(read('.github/workflows/mobile.yml'));
 const inputs=mobile.on.workflow_dispatch.inputs;
 assert.equal(inputs.tag.required,true);
 assert.equal(inputs.mobile_revision.required,false);
 assert.deepEqual(mobile.permissions,{contents:'read'});
 assert.equal(mobile.on.push,undefined);
 const {verify,testflight}=mobile.jobs;
 assert.equal(testflight.if,"github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main' && !inputs.inspect_run");
 assert.equal(testflight.needs,'verify');
 const [guard,checkout]=verify.steps;
 assert.equal(guard.if,"github.event_name == 'workflow_dispatch' && (inputs.mobile_revision != '' || inputs.inspect_run != '')");
 assert.equal(guard.env.MOBILE_REVISION,'${{ inputs.mobile_revision }}');
 assert.ok(guard.run.includes('test "$GITHUB_REF" = refs/heads/main'));
 assert.ok(guard.run.includes('test "$MOBILE_REVISION" = "$GITHUB_SHA"'));
 assert.equal(checkout.id,'source');
 assert.equal(checkout.with.ref,"${{ github.event_name == 'workflow_dispatch' && !inputs.mobile_revision && format('refs/tags/{0}', inputs.tag) || github.sha }}");
 assert.equal(verify.outputs.revision,'${{ steps.source.outputs.commit }}');
 assert.equal(testflight.steps[0].with.ref,'${{ needs.verify.outputs.revision }}');
 assert.equal(testflight.steps[0].with['fetch-depth'],0);
});

test('TestFlight keeps the published version, ancestry, identity and Apple processing checks in both paths',()=>{
 const steps=yaml.load(read('.github/workflows/mobile.yml')).jobs.testflight.steps;
 const gate=steps[1];
 assert.equal(gate.env.VERIFIED_REVISION,'${{ needs.verify.outputs.revision }}');
 assert.equal(gate.env.MOBILE_REVISION,'${{ inputs.mobile_revision }}');
 for(const check of [
  'test "$(git rev-parse HEAD)" = "$VERIFIED_REVISION"',
  'git merge-base --is-ancestor HEAD origin/main',
  'mobile_release_identity_mismatch',
  'refs/tags/$RELEASE_TAG^{commit}',
  'test "$VERIFIED_REVISION" = "$MOBILE_REVISION"',
  'git merge-base --is-ancestor "$base" HEAD',
  'test "$VERIFIED_REVISION" = "$base"',
  "'.isDraft or .isPrerelease'",
 ])assert.ok(gate.run.includes(check),check);
 const upload=steps.at(-1).run as string;
 assert.match(upload,/testflight-status\.mjs ensure-new[\s\S]*xcodebuild -exportArchive[\s\S]*testflight-status\.mjs wait/);
});

test('receipt inspection uses the same verified release but cannot archive, upload or run from a PR',()=>{
 const mobile=yaml.load(read('.github/workflows/mobile.yml'));
 const {inspect,testflight}=mobile.jobs;
 assert.equal(mobile.on.workflow_dispatch.inputs.inspect_run.type,'string');
 assert.equal(inspect.if,"github.event_name == 'workflow_dispatch' && github.ref == 'refs/heads/main' && inputs.inspect_run != ''");
 assert.equal(inspect.needs,'verify');
 assert.deepEqual(inspect.steps.slice(0,2),testflight.steps.slice(0,2));
 assert.deepEqual(inspect.permissions,{contents:'read',actions:'read'});
 assert.equal(testflight.permissions,undefined);
 const steps=inspect.steps;
 assert.equal(steps.length,5);
 assert.equal(steps[3].env.FAILED_RUN,'${{ inputs.inspect_run }}');
 assert.equal(steps[3].run.trim(),'node scripts/inspect-testflight.mjs');
 assert.equal(steps[3].env.APPLE_API_KEY_P8_BASE64,undefined);
 assert.equal(steps[4].env.GH_TOKEN,undefined);
 assert.doesNotMatch(JSON.stringify(steps),/xcodebuild|-exportArchive|-allowProvisioningUpdates|fastlane/);
 assert.match(steps[4].run,/testflight-status\.mjs ensure-new[\s\S]*testflight_build_number_already_present[\s\S]*testflight-status\.mjs wait/);
 assert.match(steps[4].run,/Build lookup failed[\s\S]*exit 1/);
});

const inspector=()=>import(pathToFileURL(join(root,'scripts/inspect-testflight.mjs')).href);

test('only an exact failed upload from this repository and this mobile source is eligible for inspection',async()=>{
 const {failedJob}=await inspector();
 const repo='example/project';
 const run={id:301,head_sha:'a'.repeat(40),repository:{full_name:repo},path:'.github/workflows/mobile.yml',
  event:'workflow_dispatch',head_branch:'main',conclusion:'failure'};
 const job={id:409,run_id:301,name:'testflight',conclusion:'failure',steps:[{name:'Archive and upload to TestFlight',conclusion:'failure'}]};
 const select=(delta={},jobs:unknown[]=[job],same=true)=>failedJob('301',repo,
  (path:string)=>path==='runs/301'?{...run,...delta}:{jobs},(sha:string)=>same&&sha===run.head_sha);
 assert.equal(select(),409);
 assert.equal(select(),409);
 for(const delta of [{id:302},{path:'.github/workflows/release.yml'},{event:'pull_request'},
  {head_branch:'other'},{repository:{full_name:'other/project'}},{conclusion:'success'}])assert.throws(()=>select(delta));
 assert.throws(()=>select({},[job],false));
 for(const jobs of [[],[job,job],[{...job,run_id:302}],[{...job,steps:[]}],[{...job,conclusion:'skipped'}]]){
  assert.throws(()=>select({},jobs));
 }
 for(const id of ['', '0', '../', '30\n1','12?filter=all']){
  assert.throws(()=>failedJob(id,repo,()=>assert.fail('unexpected network access'),()=>false),/invalid_request/);
 }
});

test('release diagnostics use fixed categories and never echo log text or workflow instructions',async()=>{
 const {classify}=await inspector();
 const log='** ARCHIVE SUCCEEDED **\nerror: exportArchive Cloud signing permission error for private@example.test\n'
  +'::error::private error: ITMS-90161 Invalid provisioning profile.\n** EXPORT FAILED **';
 assert.deepEqual(classify(log),['archive_succeeded','export_failed','cloud_signing','access_denied','profile','ITMS-90161']);
 assert.deepEqual(classify('warning: provisioning profile\n::notice::arbitrary'),['unclassified']);
 assert.deepEqual(classify('** ARCHIVE FAILED **\nerror: No signing certificate'),['archive_failed','signing_certificate']);
 assert.deepEqual(classify('** EXPORT SUCCEEDED **\nUpload succeeded'),['export_succeeded','upload_reported']);
});
