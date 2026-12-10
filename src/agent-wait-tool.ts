import {existsSync,lstatSync,mkdirSync,readFileSync,realpathSync,writeFileSync} from 'node:fs';
import {dirname,join,resolve} from 'node:path';
import {pathToFileURL} from 'node:url';
import {KTeamError} from './errors.js';

export function installWaitTool(connection:any, connectionFile:string, sessionId:string, entry:string) {
 if(connection.status!=='connected'||connection.driver!=='lingee'||!/^ses_[a-zA-Z0-9]+$/.test(sessionId)||
    !/^invite-[a-f0-9]{32}$/.test(connection.id)||!connection.roomId)throw new KTeamError('agent_wait_binding_invalid');
 const workspace=realpathSync(connection.candidate.workspace);
 if(realpathSync(process.cwd())!==workspace)throw new KTeamError('agent_wait_workspace_changed',409);
 const resources=resolve(dirname(entry),'../..');
 const module=join(resources,'skills','kteam-collaboration','wait-tool.mjs');
 if(!existsSync(entry)||!existsSync(module))throw new KTeamError('packaged_wait_tool_required');
 let directory=workspace;
 for(const part of ['.lingeebuild','plugins']){
  directory=join(directory,part);
  mkdirSync(directory,{recursive:true,mode:0o700});
  if(!lstatSync(directory).isDirectory()||realpathSync(directory)!==directory)throw new KTeamError('agent_wait_workspace_changed',409);
 }
 const path=join(directory,'kteam-wait-'+connection.id+'.js');
 const binding={executable:process.execPath,cliEntry:realpathSync(entry),workspace,connectionFile:realpathSync(connectionFile),sessionId,linkId:connection.id,roomId:connection.roomId};
 const content='import {projectWaitTool} from '+JSON.stringify(pathToFileURL(module).href)+';\n'+
  'export const KTeamWait = project => projectWaitTool(project, '+JSON.stringify(binding)+');\n';
 try{writeFileSync(path,content,{flag:'wx',mode:0o600});}
 catch(error){
  if((error as NodeJS.ErrnoException).code!=='EEXIST'||!lstatSync(path).isFile()||readFileSync(path,'utf8')!==content)
   throw new KTeamError('agent_wait_install_conflict',409);
 }
 return {ok:true,plugin:path,tool:'kteam_wait_'+connection.id.slice(-12),sessionId};
}
