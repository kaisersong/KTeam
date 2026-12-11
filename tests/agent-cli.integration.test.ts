import {assertPrivateMode} from './helpers/private-temp.js';
import{test}from'node:test';import assert from'node:assert/strict';import{spawn}from'node:child_process';import{mkdirSync,readFileSync,statSync}from'node:fs';import{resolve,join}from'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {createDesktopAPI} from '../desktop/semantic-api.js';
import {LINGEE_SESSION_AGENT,SESSION_AGENT_SOURCES} from '../src/session-agent-sources.js';import{realUpstreams}from'./helpers/real-upstreams.js';import{initConfig}from'../src/service/config.js';import{startHost}from'../src/service/server.js';import{hostRequest}from'../src/service/client.js';
function command(root:string,args:string[]){return new Promise<{code:number|null;stdout:string;stderr:string}>(resolvePromise=>{const child=spawn(process.execPath,[resolve('dist/src/agent-cli.js'),'agent',...args],{cwd:root,env:{...process.env,KTEAM_AGENT_STATE_DIR:join(root,'private-connections')},timeout:60000,stdio:['ignore','pipe','pipe']});let stdout='',stderr='';child.stdout.on('data',b=>stdout+=b);child.stderr.on('data',b=>stderr+=b);child.on('exit',code=>resolvePromise({code,stdout,stderr}));});}
function agentPrompt(instruction:string,driver:string){
 const prefix="lingee-cli run --runtime local --interactive -- '";
 assert.equal(instruction.startsWith(prefix),driver===LINGEE_SESSION_AGENT);
 if(driver!==LINGEE_SESSION_AGENT)return instruction;
 assert.ok(instruction.endsWith("'"));
 return instruction.slice(prefix.length,-1).replaceAll("'\\''", "'");
}
test('official CLI launch command preserves PowerShell quoting in its single prompt argument',async()=>{
 const api=createDesktopAPI(async()=>({dataRoot:"C:\\Kai's files",connection:{id:'invite-test',driver:LINGEE_SESSION_AGENT,status:'issued'}}),
  {agentLauncherShell:'powershell',agentLauncher:["C:\\Program Files\\KTeam's CLI.exe"]});
 const invite=await api.agentInvitation('invite-test');
 const prefix="lingee-cli run --runtime local --interactive -- '";
 assert.ok(invite.instruction.startsWith(prefix)&&invite.instruction.endsWith("'"));
 const prompt=invite.instruction.slice(prefix.length,-1).replaceAll("''", "'");
 assert.ok(prompt.includes(invite.command));
 assert.match(invite.command,/KTeam''s CLI\.exe/);
 assert.match(prompt,/'--renew-after' '120'/);
});
for(const {id:driver} of SESSION_AGENT_SOURCES)test(driver+' claims, waits for approval, listens and replies via private scoped credentials',async()=>{const f=await realUpstreams(),root=join(f.root,'client');let host:Awaited<ReturnType<typeof startHost>>|undefined;try{mkdirSync(root,{mode:0o700});const options=(f.upstream as any).options;initConfig(root,{version:1,brokerUrl:options.brokerUrl,kswarmUrl:options.kswarmUrl});host=await startHost({root,upstream:options});const api=createDesktopAPI((route,value)=>hostRequest(root,'kteam-main',route,value));
 const boundedWait=driver==='doubao-work'||driver==='qwen-work';
 const invite=await api.inviteAgent({name:'CLI原会话',driver,requestId:'cli-fixture'});
 const initialPrompt=agentPrompt(invite.instruction,driver);
 assert.match(invite.command,/'agent' 'connect'/);
 assert.ok(initialPrompt.includes(invite.command));
 assert.match(initialPrompt,/'agent' 'wait-next' '--connection' 'CONNECTION_FILE'/);
 assert.match(initialPrompt,/'--scope' 'joined'/);
 assert.doesNotMatch(initialPrompt,/await-approval/);
 assert.equal(initialPrompt.includes("'--renew-after' '480'"),boundedWait);
 assert.equal(initialPrompt.includes("'--renew-after' '120'"),driver===LINGEE_SESSION_AGENT);
 assert.equal(initialPrompt.includes('run_in_background: true'),driver==='workbuddy'||driver==='doubao-work');
 const claim=await command(root,['connect','--root',root,'--invite',invite.connection.id]);assert.equal(claim.code,0,claim.stderr);const result=JSON.parse(claim.stdout),connection=result.connectionFile,secret=JSON.parse(readFileSync(connection,'utf8'));assertPrivateMode(connection,0o600);assert.equal(result.connection.driver,driver);assert.ok(statSync(result.skillFile).isFile());assert.doesNotMatch(claim.stdout,new RegExp(secret.token));const second=await command(root,['connect','--root',root,'--invite',invite.connection.id]);assert.equal(second.code,1);assert.match(second.stderr,/agent_invite_claimed/);const denied=await command(root,['rooms','--connection',connection]);assert.equal(denied.code,1);assert.match(denied.stderr,/agent_approval_required/);
 const resume=['resume','--root',root,'--invite',invite.connection.id,'--client-id',result.connection.candidate.clientId];
 const premature=await command(root,resume);
 assert.match(premature.stderr,/agent_approval_required/);
 if(boundedWait){
  const idle=await command(root,['wait-next','--connection',connection,'--renew-after','1']);
  assert.equal(idle.code,0,idle.stderr);
  assert.deepEqual(JSON.parse(idle.stdout),{status:'renew_wait'});
  const pending=await api.agentInvitation(invite.connection.id);
  assert.equal(pending.connection.status,'candidate');
  assert.equal(pending.connection.receiving,false);
 }
 const firstWake=boundedWait?command(root,['wait-next','--connection',connection]):undefined;
 if(firstWake)assert.equal(await Promise.race([firstWake.then(()=>false),delay(700,true)]),true);
 const waiting=command(root,['await-approval','--connection',connection,'--wait','30']);
 const view:any=await hostRequest(root,'kteam-main',`/v1/agent-links/${invite.connection.id}/status`);const approved:any=await hostRequest(root,'kteam-main',`/v1/agent-links/${invite.connection.id}/approve`,{expectedHash:view.connection.approvalHash});assert.equal(approved.connection.driver,driver);const roomId=approved.connection.roomId;
 const online=await waiting;
 assert.equal(online.code,0,online.stderr);
 assert.equal(JSON.parse(online.stdout).connection.status,'connected');
 const recovery=await api.agentInvitation(invite.connection.id);
 const recoveryPrompt=agentPrompt(recovery.instruction,driver);
 assert.match(recovery.command,/'agent' 'resume'/);
 assert.ok(recoveryPrompt.includes(recovery.command));
 assert.match(recoveryPrompt,/'agent' 'wait-next' '--connection' 'CONNECTION_FILE'/);
 assert.equal(recoveryPrompt.includes("'--renew-after' '480'"),boundedWait);
 assert.equal(recoveryPrompt.includes("'--renew-after' '120'"),driver===LINGEE_SESSION_AGENT);
 if(boundedWait){
  for(const instruction of [initialPrompt,result.instruction,recoveryPrompt]){
   assert.match(instruction,driver==='qwen-work'?/mcp__workspace__background_bash/:/TaskOutput\(task_id=/);
   assert.match(instruction,driver==='qwen-work'?/10 分钟/:/600000/);
  }
 }
 const resumed=await command(root,resume);
 assert.equal(resumed.code,0,resumed.stderr);
 assert.equal(JSON.parse(resumed.stdout).connectionFile,connection);
 assert.doesNotMatch(resumed.stdout,new RegExp(secret.token));
 const wrongClient=await command(root,[...resume.slice(0,-1),'invalid_client_id_123']);
 assert.match(wrongClient.stderr,/private_connection_required/);
 const message=await api.send({roomId,text:'合成验证：请回复收到。'});
 if(firstWake){
  const wake=await firstWake;
  assert.equal(wake.code,0,wake.stderr);
  assert.deepEqual(JSON.parse(wake.stdout),{status:'message_ready',roomId,origin:message.messageId,after:1});
 }
 const incoming=await command(root,['listen','--connection',connection,'--room',roomId,'--wait','0']);assert.equal(incoming.code,0,incoming.stderr);assert.equal(JSON.parse(incoming.stdout).requests[0].messageId,message.messageId);const reply=await command(root,['reply','--connection',connection,'--room',roomId,'--origin',message.messageId,'--text','收到，来自原CLI进程。']);assert.equal(reply.code,0,reply.stderr);const retry=await command(root,['reply','--connection',connection,'--room',roomId,'--origin',message.messageId,'--text','收到，来自原CLI进程。']);assert.equal(JSON.parse(reply.stdout).messageId,JSON.parse(retry.stdout).messageId);
 if(boundedWait){
  const next=command(root,['reply-and-wait','--connection',connection,'--room',roomId,'--origin',message.messageId,'--text','收到，来自原CLI进程。']);
  const followup=await api.send({roomId,text:'合成验证：第二条消息。'});
  const wake=await next;
  assert.equal(wake.code,0,wake.stderr);
  assert.deepEqual(JSON.parse(wake.stdout),{status:'message_ready',roomId,origin:followup.messageId,after:3});
  const replyArgs=['--connection',connection,'--room',roomId,'--origin',followup.messageId,'--text','第二条也已收到。'];
  const reply=await command(root,driver==='qwen-work'?['reply-and-wait',...replyArgs,'--renew-after','1']:['reply',...replyArgs]);
  assert.equal(reply.code,0,reply.stderr);
  if(driver==='qwen-work')assert.deepEqual(JSON.parse(reply.stdout),{status:'renew_wait'});
 }
 if(boundedWait){
  const group=await api.createTeam({title:'合成群收件',memberAgentIds:[approved.connection.botId],requestId:'external-group'});
  const groupId=group.room.roomId;
  await api.pause(groupId);
  const pending=await api.send({roomId:groupId,text:'合成群消息'});
  const joined=['--connection',connection,'--scope','joined'];
  const idle=await command(root,['wait-next',...joined,'--renew-after','1']);
  assert.equal(idle.code,0,idle.stderr);
  assert.deepEqual(JSON.parse(idle.stdout),{status:'renew_wait'});
  await api.resume(groupId);
  const wake=await command(root,['wait-next',...joined,'--renew-after','6']);
  assert.equal(wake.code,0,wake.stderr);
  assert.deepEqual(JSON.parse(wake.stdout),{status:'message_ready',roomId:groupId,origin:pending.messageId,after:0});
  const next=command(root,['reply-and-wait',...joined,'--room',groupId,'--origin',pending.messageId,'--text','群消息已回执']);
  const direct=await api.send({roomId,text:'群答复后的单聊'});
  const followup=await next;
  assert.equal(followup.code,0,followup.stderr);
  assert.deepEqual(JSON.parse(followup.stdout),{status:'message_ready',roomId,origin:direct.messageId,after:5});
  const groupHistory=await api.messages({roomId:groupId});
  assert.equal(groupHistory.messages.filter((m:any)=>m.replyToMessageId===pending.messageId).length,1);
 }
 if(driver==='workbuddy'){
  assert.match(result.instruction,/TaskOutput/);
  assert.match(recovery.instruction,/run_in_background: true/);
  const joined=['--connection',connection,'--scope','joined'];
  const competing=await Promise.all([1,2].map(()=>command(root,['wait-next',...joined,'--renew-after','2'])));
  assert.deepEqual(competing.map(result=>JSON.parse(result.stdout).status).sort(),['renew_wait','waiting_elsewhere']);
  const rearmed=await command(root,['wait-next',...joined,'--renew-after','1']);
  assert.equal(JSON.parse(rearmed.stdout).status,'renew_wait');
  const args=['--connection',connection,'--room',roomId,'--after','3'];
  const next=command(root,['wait-next',...args]);
  // Let the first ten-second long poll expire before publishing the request.
  await new Promise(resolve=>setTimeout(resolve,11000));
  await host.close();
  host=await startHost({root,upstream:options});
  const sendProbe=(id:string,body:string)=>hostRequest(root,'kteam-main','/v1/messages',{
   aimp:'1.0',id,room_id:roomId,thread_id:'thread-'+roomId,from:'human://kteam.local/user.local',
   to:[],mentions:[],ts:new Date().toISOString(),act:'chat',source_level:'principal',body});
  const first:any=await sendProbe('msg_aaaabbbbccccddddeeeeffff12345679','first private body');
  const wake=await next;
  assert.equal(wake.code,0,wake.stderr);
  assert.deepEqual(JSON.parse(wake.stdout),{status:'message_ready',roomId,origin:first.messageId,after:3});
  const nextAfterReply=command(root,['reply-and-wait',...args,'--origin',first.messageId,'--text','第一条已收到']);
  const second:any=await sendProbe('msg_aaaabbbbccccddddeeeeffff12345680','second private body');
  const secondWake=await nextAfterReply;
  assert.equal(secondWake.code,0,secondWake.stderr);
  const page:any=await hostRequest(root,'kteam-main',`/v1/teams/${roomId}/messages`);
  const seq=page.messages.find((m:any)=>m.messageId===second.messageId).roomSequence;
  assert.deepEqual(JSON.parse(secondWake.stdout),{status:'message_ready',roomId,origin:second.messageId,after:seq-1});
  const receipts=page.messages.filter((m:any)=>m.replyToMessageId===first.messageId);
  assert.equal(receipts.length,1);
  const duplicate=await command(root,['reply','--room',roomId,'--connection',connection,'--origin',first.messageId,'--text','第一条已收到']);
  assert.equal(JSON.parse(duplicate.stdout).messageId,receipts[0].messageId);
  await hostRequest(root,'kteam-main','/v1/work/pause-all',{});
  const paused=await command(root,['wait-next',...args]);
  assert.equal(paused.code,0,paused.stderr);
  assert.deepEqual(JSON.parse(paused.stdout),{status:'paused',roomId});
  const wrongRoom=await command(root,['wait-next','--connection',connection,'--room','unrelated-room']);
  assert.equal(wrongRoom.code,1);
  assert.match(wrongRoom.stderr,/agent_room_forbidden/);
 }
 const disconnect=await command(root,['disconnect','--connection',connection]);assert.equal(disconnect.code,0);assert.equal((await command(root,['listen','--connection',connection,'--room',roomId])).code,1);
 if(boundedWait){
  const revoked=await command(root,['wait-next','--connection',connection]);
  assert.equal(revoked.code,1);
  assert.match(revoked.stderr,/agent_link_revoked/);
 }
 const history:any=await hostRequest(root,'kteam-main',`/v1/teams/${roomId}/messages`);assert.equal(history.messages.length,boundedWait||driver==='workbuddy'?6:3);assert.ok(history.messages[0].introductionSuggestions?.length);assert.equal(history.messages[2].sender.logicalAgentId,approved.connection.botId);assert.equal(history.messages[2].externalSource?.driver,driver);}finally{await host?.close();await f.close();}});
