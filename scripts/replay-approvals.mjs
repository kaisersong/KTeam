// Run after build with a private, reviewed fixture outside the checkout.
// No command execution, model calls, approval writes or raw inputs in logs.
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {createHarness} from '../dist/src/runtime/harness.js';

const [file,digest]=process.argv.slice(2);
const bytes=readFileSync(file);
if(createHash('sha256').update(bytes).digest('hex')!==digest)throw Error('approval_sample_digest_changed');
const {space,root,cases}=JSON.parse(bytes);
if(!cases.length||new Set(cases.map(c=>c.hash)).size!==cases.length)throw Error('invalid_approval_samples');
const counts={},failed=[],sessions=new Map();
for(const [index,{input,scope,expected}] of cases.entries()){
 const {jobId,roomId,botId,bindingRevision,profileRevision,modelFingerprint,cwd}=scope;
 const key=JSON.stringify([jobId,roomId,botId,cwd]);
 if(!sessions.has(key))sessions.set(key,await createHarness({workspace:cwd,defaultWorkspaceRoot:space,
  automationRun:jobId,scope:{root,roomId,botId,bindingRevision,profileRevision,fingerprint:modelFingerprint},
  signal:AbortSignal.timeout(120000),assertCurrent:async()=>{}}));
 const pm=sessions.get(key).registryOptions.permissionManager;
 const verdict=await pm.check('bash',input);
 const hint=verdict==='deny'?pm.denialMessage('bash',input):'';
 const route=hint?.includes('kteam-inspect')?'inspection':hint?.includes('web_fetch')?'web':
  hint?.includes('read_runtime_output')?'output':verdict;
 counts[route]=(counts[route]??0)+1;
 if(route!==expected)failed.push({case:index+1,expected,route});
}
console.log(JSON.stringify({total:cases.length,counts,failed}));
if(failed.length)process.exitCode=1;
