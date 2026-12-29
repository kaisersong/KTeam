import {spawn} from 'node:child_process';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {startHost} from '../../src/service/server.js';
import {hostRequest} from '../../src/service/client.js';

/** Exercise the packaged host with dedicated fixture credentials, never the user's profile. */
export async function proofHost(root:string,configRoot:string,upstream:Parameters<typeof startHost>[0]['upstream']){
 const app=process.env.KTEAM_PACKAGED_APP;
 if(!app)return startHost({root,upstream});
 const build=join(app,'Contents/Resources/app.asar.unpacked/build');
 let output='';
 const child=spawn(join(app,'Contents/MacOS/KTeam'),[join(build,'host.cjs')],{
  env:{...process.env,ELECTRON_RUN_AS_NODE:'1',KTEAM_DATA_DIR:root,KTEAM_MODEL_CONFIG_DIR:configRoot,
   KTEAM_RUNTIME_ENTRY:join(build,'shared/kteam-runtime.mjs'),KTEAM_NATIVE_CHILD:join(build,'native-child.cjs')},
  stdio:['ignore','pipe','pipe'],
 });
 const collect=(data:Buffer)=>{output=(output+data).slice(-8000);};
 child.stdout.on('data',collect);child.stderr.on('data',collect);
 let failure:Error|undefined;
 child.once('error',error=>{failure=error;});
 const closed=new Promise<void>(done=>child.once('close',()=>done()));
 const close=async()=>{
  if(child.pid&&child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');
  const timer=setTimeout(()=>{if(child.pid)child.kill('SIGKILL');},8000);
  try{await closed;}finally{clearTimeout(timer);}
 };
 try{
  const end=Date.now()+(process.platform==='win32'?60000:20000);
  while(Date.now()<end){
   if(failure)throw failure;
   if(child.exitCode!==null||child.signalCode!==null)throw Error('proof_host_exited:'+output);
   try{
    const {ownerEpoch}=await hostRequest(root,'kteam-main','/v1/handshake');
    if(typeof ownerEpoch!=='number'||!Number.isSafeInteger(ownerEpoch))throw Error('proof_epoch_invalid');
    return {close,epoch:ownerEpoch};
   }catch{await delay(40);}
  }
  throw Error('proof_host_timeout:'+output);
 }catch(error){await close();throw error;}
}
