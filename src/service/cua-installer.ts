import {mkdtemp,writeFile,rm} from 'node:fs/promises';
import {homedir,tmpdir} from 'node:os';
import {join} from 'node:path';
import {runLocal} from '../runtime/local-process.js';
import {KTeamError} from '../errors.js';
const INSTALLER='https://raw.githubusercontent.com/trycua/cua/main/libs/cua-driver/scripts/install.sh';
const updateArguments=['update','--apply'];

function runnerOptions(signal:AbortSignal){
 return {cwd:homedir(),env:process.env,signal,timeoutMs:120_000};
}

async function runInstaller(signal:AbortSignal){
 const response=await fetch(INSTALLER,{signal:AbortSignal.any([signal,AbortSignal.timeout(30_000)])});
 if(!response.ok||!response.body)throw new KTeamError('cua_install_failed',502);
 const chunks:Uint8Array[]=[];let bytes=0;
 for await(const chunk of response.body){
  bytes+=chunk.length;
  if(bytes>2*1024*1024)throw new KTeamError('cua_install_failed',502);
  chunks.push(chunk);
 }
 const root=await mkdtemp(join(tmpdir(),'kteam-cua-'));
 try{
  const file=join(root,'install.sh');
  await writeFile(file,Buffer.concat(chunks),{mode:0o600,flag:'wx'});
  const result=await runLocal('/bin/bash',[file],runnerOptions(signal));
  if(result.code!==0)throw new KTeamError('cua_install_failed',502);
 }finally{await rm(root,{recursive:true,force:true});}
}

export async function installCuaDriver(signal:AbortSignal,installedDriver=''){
 if(process.platform!=='darwin')throw new KTeamError('cua_macos_required');
 try{
  await applyDriverUpdate(installedDriver,signal);
 }catch(error){
  if(signal.aborted)throw error;
  throw new KTeamError(installedDriver?'cua_update_failed':'cua_install_failed',502);
 }
}

async function applyDriverUpdate(driver:string,signal:AbortSignal){
 if(driver){
  const result=await runLocal(driver,updateArguments,runnerOptions(signal));
  if(result.code===0)return;
  // Older compatible binaries predate the update command. Only that rejection
  // is safe to fall back from, since a failed update may already have written.
  if(!/(?:unknown|unrecognized|invalid) (?:subcommand|command) ['"`]?update\b/i.test(result.stderr+'\n'+result.stdout))throw new KTeamError('cua_update_failed',502);
 }
 await runInstaller(signal);
}
