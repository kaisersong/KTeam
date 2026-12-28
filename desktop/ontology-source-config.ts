import {lstat,open,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {hostRequest} from '../src/service/client.js';
import {KTeamError} from '../src/errors.js';
import {assertWindowsPrivate} from '../src/service/windows-security.js';

export async function writeSourceConfig(root:string,path:string,label:string,executable:string,resources:string){
  const file=await open(path,'wx',0o600).catch(()=>{throw new KTeamError('ontology_config_file_exists');});
  let grant:{id:string;revision:number;token:string}|undefined;
  const isDestination=async()=>{
    const before=await file.stat();
    const after=await lstat(path);
    return before.dev===after.dev&&before.ino===after.ino&&after.nlink===1&&after.isFile();
  };
  try{
    if(process.platform==='win32')assertWindowsPrivate(path,false);
    const reply=await hostRequest(root,'kteam-main','/v1/ontology',{action:'source-grant',label});
    grant=reply.result as typeof grant;
    if(!grant||!/^[a-f0-9]{64}$/.test(grant.token))throw new KTeamError('ontology_config_failed');
    const config={mcpServers:{['kteam-source-'+grant.id.slice(0,8)]:{
      command:executable,args:[join(resources,'app.asar.unpacked','build','ontology-source.cjs')],
      env:{ELECTRON_RUN_AS_NODE:'1',KTEAM_DATA_DIR:root,KTEAM_ONTOLOGY_SOURCE_TOKEN:grant.token},
    }}};
    await file.writeFile(JSON.stringify(config,null,2)+'\n');
    await file.sync();
    if(!await isDestination())throw new KTeamError('ontology_config_failed');
    await file.close();
    return {created:true};
  }catch(e){
    if(await isDestination().catch(()=>false))await unlink(path).catch(()=>{});
    await file.close().catch(()=>{});
    if(grant)await hostRequest(root,'kteam-main','/v1/ontology',{action:'relations',operation:'revoke',
      id:grant.id,revision:grant.revision}).catch(()=>{});
    throw e;
  }
}
