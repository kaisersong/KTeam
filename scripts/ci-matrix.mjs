import {appendFileSync,realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {groupsForMode} from './test-report.mjs';

export const FULL_CORE_MATRIX=[
 {os:'macos-15',arch:'arm64',node:'22.24.0',shard:'1/1',suite:'full'},
 {os:'macos-15',arch:'arm64',node:'24.24.0',shard:'1/1',suite:'full'},
 {os:'ubuntu-latest',arch:'x64',node:'22.24.0',shard:'1/1',suite:'full'},
 {os:'ubuntu-latest',arch:'x64',node:'24.24.0',shard:'1/1',suite:'full'},
 {os:'windows-2022',arch:'x64',node:'22.24.0',shard:'1/2',suite:'full'},
 {os:'windows-2022',arch:'x64',node:'22.24.0',shard:'2/2',suite:'full'},
 {os:'windows-2022',arch:'x64',node:'24.24.0',shard:'1/4',suite:'full'},
 {os:'windows-2022',arch:'x64',node:'24.24.0',shard:'2/4',suite:'full'},
 {os:'windows-2022',arch:'x64',node:'24.24.0',shard:'3/4',suite:'full'},
 {os:'windows-2022',arch:'x64',node:'24.24.0',shard:'4/4',suite:'full'},
 {os:'windows-11-arm',arch:'arm64',node:'24.24.0',shard:'1/2',suite:'full'},
 {os:'windows-11-arm',arch:'arm64',node:'24.24.0',shard:'2/2',suite:'full'},
];

// PR / main keep the POSIX full suites and a single Windows x64 smoke job.
// macOS stays because it is a shipping desktop platform and is not the CI critical path.
export const SLIM_CORE_MATRIX=[
 {os:'macos-15',arch:'arm64',node:'22.24.0',shard:'1/1',suite:'full'},
 {os:'macos-15',arch:'arm64',node:'24.24.0',shard:'1/1',suite:'full'},
 {os:'ubuntu-latest',arch:'x64',node:'22.24.0',shard:'1/1',suite:'full'},
 {os:'ubuntu-latest',arch:'x64',node:'24.24.0',shard:'1/1',suite:'full'},
 {os:'windows-2022',arch:'x64',node:'24.24.0',shard:'1/1',suite:'smoke'},
];

export function isReleaseRef(ref){
 return /^refs\/tags\/v/.test(ref)||/^refs\/heads\/release\//.test(ref);
}

export function resolveCiMode({eventName,ref,requestedMode}={}){
 if(requestedMode!==undefined&&requestedMode!==null&&requestedMode!==''){
  if(requestedMode!=='slim'&&requestedMode!=='full')throw Error('invalid_ci_mode');
  return requestedMode;
 }
 if(eventName==='workflow_dispatch'||eventName==='workflow_call')return 'full';
 if(eventName==='pull_request')return 'slim';
 if(eventName==='push')return isReleaseRef(ref??'')?'full':'slim';
 throw Error('invalid_ci_event');
}

export function matrixForMode(mode){
 if(mode==='full')return FULL_CORE_MATRIX;
 if(mode==='slim')return SLIM_CORE_MATRIX;
 throw Error('invalid_ci_mode');
}

export function planCiRun(input={}){
 const mode=resolveCiMode(input);
 return {mode,matrix:{include:matrixForMode(mode)},groups:groupsForMode(mode)};
}

function writeGithubOutput(plan){
 const output=process.env.GITHUB_OUTPUT;
 if(!output)return;
 appendFileSync(output,`mode=${plan.mode}\n`);
 appendFileSync(output,`matrix=${JSON.stringify(plan.matrix)}\n`);
}

const invoked=process.argv[1]&&realpathSync(process.argv[1])===realpathSync(fileURLToPath(import.meta.url));
if(invoked){
 const plan=planCiRun({
  eventName:process.env.KTEAM_CI_EVENT,
  ref:process.env.KTEAM_CI_REF,
  requestedMode:process.env.KTEAM_CI_MODE,
 });
 writeGithubOutput(plan);
 console.log(JSON.stringify(plan,null,2));
}
