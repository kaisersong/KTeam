import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,readFileSync,realpathSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {privateTempDir} from './helpers/private-temp.js';
import {installWaitTool} from '../src/agent-wait-tool.js';

test('a project receiver pins one approved session and never installs credentials or overwrites another plugin',()=>{
 const root=realpathSync(privateTempDir(join(tmpdir(),'kteam-plugin-'))),original=process.cwd();
 try{
  const workspace=join(root,'project'),resources=join(root,'Resources'),entry=join(resources,'unpacked/build/agent-cli.cjs');
  const connection={id:'invite-'+'a'.repeat(32),roomId:'room-1',status:'connected',driver:'lingee',candidate:{workspace}};
  mkdirSync(workspace);mkdirSync(join(resources,'unpacked/build'),{recursive:true});writeFileSync(entry,'');mkdirSync(join(resources,'bin'),{recursive:true});mkdirSync(join(resources,'skills/kteam-collaboration'),{recursive:true});
  writeFileSync(join(resources,'bin/kteam'),'');writeFileSync(join(resources,'skills/kteam-collaboration/wait-tool.mjs'),'');
  const credential=join(root,'private.json');writeFileSync(credential,'private-credential',{mode:0o600});
  assert.throws(()=>installWaitTool(connection,credential,'ses_original',entry),/workspace_changed/);
  process.chdir(workspace);
  assert.throws(()=>installWaitTool({...connection,status:'revoked'},credential,'ses_original',entry),/wait_binding_invalid/);
  const result=installWaitTool(connection,credential,'ses_original',entry);
  assert.deepEqual(installWaitTool(connection,credential,'ses_original',entry),result);
  const loader=readFileSync(result.plugin,'utf8');assert.match(loader,/ses_original/);assert.doesNotMatch(loader,/private-credential/);
  assert.throws(()=>installWaitTool(connection,credential,'ses_other',entry),/install_conflict/);
  assert.equal(readFileSync(result.plugin,'utf8'),loader);
  if(process.platform!=='win32'){
   rmSync(join(workspace,'.lingeebuild'),{recursive:true});symlinkSync(root,join(workspace,'.lingeebuild'));
   assert.throws(()=>installWaitTool(connection,credential,'ses_original',entry),/workspace_changed/);
  }
 }finally{process.chdir(original);rmSync(root,{recursive:true,force:true});}
});

test('a wait invoked from another session or cancelled by its owner never starts the connector',async()=>{
 const {pathToFileURL}=await import('node:url');
 const module=await import(pathToFileURL(join(process.cwd(),'desktop/skills/kteam-collaboration/wait-tool.mjs')).href);
 const workspace=realpathSync(process.cwd()),sessionId='ses_original',controller=new AbortController();
 const binding={workspace,sessionId,linkId:'invite-'+'a'.repeat(32),executable:'intentionally-missing'};
 const plugin=await module.projectWaitTool({directory:workspace},binding);
 const tool=plugin.tool.kteam_wait_aaaaaaaaaaaa;
 await assert.rejects(tool.execute({},{sessionID:'ses_other',abort:controller.signal}),/原任务/);
 controller.abort();
 await assert.rejects(tool.execute({},{sessionID:sessionId,abort:controller.signal}),{name:'AbortError'});
});

test('waiting survives a temporary host outage and returns only unanswered messages from the bound room',async()=>{
 const {pathToFileURL}=await import('node:url');
 const {projectWaitTool}=await import(pathToFileURL(join(process.cwd(),'desktop/skills/kteam-collaboration/wait-tool.mjs')).href);
 const root=realpathSync(privateTempDir(join(tmpdir(),'kteam-wait-')));
 try{
  const cliEntry=join(root,'fixture.cjs'),roomId='room-wait',sessionId='ses_original',linkId='invite-'+'a'.repeat(32);
  const connectionFile=join(root,'connection.json');
  writeFileSync(cliEntry,`
const fs=require('node:fs');
const [category,command,flag,connection,roomFlag,room,waitFlag,seconds]=process.argv.slice(2);
if(category!=='agent'||command!=='listen'||flag!=='--connection'||roomFlag!=='--room'||room!=='room-wait'||waitFlag!=='--wait'||seconds!=='10')process.exit(2);
if(!fs.existsSync(connection)){fs.writeFileSync(connection,'retry');console.error(JSON.stringify({code:'ECONNREFUSED'}));process.exit(1);}
const id='invite-'+'a'.repeat(32),mode=fs.readFileSync(connection,'utf8');
if(mode==='revoked'){console.error(JSON.stringify({code:'agent_link_revoked'}));process.exit(1);}
console.log(JSON.stringify({connection:{status:'connected',id,roomId:room},roomId:mode==='foreign'?'other':room,messages:[],requests:[{answered:true,text:'old'},{answered:false,text:'new'}]}));
`);
  const plugin=await projectWaitTool({directory:root},{workspace:root,executable:process.execPath,cliEntry,sessionId,linkId,roomId,connectionFile});
  const context={sessionID:sessionId,abort:new AbortController().signal};
  const execute=()=>plugin.tool.kteam_wait_aaaaaaaaaaaa.execute({},context);
  assert.deepEqual(JSON.parse(await execute()).requests,[{answered:false,text:'new'}]);
  writeFileSync(connectionFile,'foreign');await assert.rejects(execute(),/连接已变更/);
  writeFileSync(connectionFile,'revoked');await assert.rejects(execute(),/agent_link_revoked/);
 }finally{rmSync(root,{recursive:true,force:true});}
});
