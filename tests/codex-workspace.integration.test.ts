import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, writeFileSync} from 'node:fs';
import {homedir} from 'node:os';
import {delimiter, join} from 'node:path';
import {test} from 'node:test';
import {setTimeout as wait} from 'node:timers/promises';
import {createDesktopAPI} from '../desktop/semantic-api.js';
import {hostRequest} from '../src/service/client.js';
import {planCodexWorkspace, prepareCodexWorkspace} from '../src/service/codex-workspace.js';
import {saveCodexWriteGrant} from '../src/service/codex-write-grants.js';
import {initConfig} from '../src/service/config.js';
import {startHost} from '../src/service/server.js';
import {TeamStore} from '../src/service/team-store.js';
import {privateTempDir} from './helpers/private-temp.js';
import {realUpstreams} from './helpers/real-upstreams.js';

const actual = process.env.KTEAM_REAL_CODEX_WORKSPACE_TEST === '1';
const git = (path:string,...args:string[]) => execFileSync('/usr/bin/git',args,{cwd:path,encoding:'utf8'}).trim();
const roomTitle = '工作区续作验收';
const fixturePrompt = (text:string) => `这是合成验收仓库。仅把 marker.txt 改成 ${text} 加换行。宿主负责提交。不要访问其它路径。完成后简短报告。`;
function sourceRepository(repo:string){
 mkdirSync(repo);
 git(repo,'init','-q');
 writeFileSync(join(repo,'marker.txt'),'initial\n');
 git(repo,'add','marker.txt');
 git(repo,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false','commit','-m','initial');
 return git(repo,'rev-parse','HEAD');
}

test('a normal group message requests workspace approval and continues on one branch across Host restart',
 {skip:process.platform!=='darwin',timeout:300_000},async()=>{
 const fixture=await realUpstreams();
 const home=realpathSync(privateTempDir(join(homedir(),'.kteam-ws-test-')));
 const data=join(home,'host'),repo=join(home,'source');
 const previousPath=process.env.PATH;
 let host:Awaited<ReturnType<typeof startHost>>|undefined;
 try{
  if(!actual){
   const bin=join(home,'bin');
   mkdirSync(bin);
   writeFileSync(join(bin,'codex'),`#!${process.execPath}
const fs=require('node:fs');
const args=process.argv.slice(2);
if(args.includes('--version')) {console.log('codex-cli fixture 1.0');process.exit(0);}
const prompt=args.at(-1);
const nonce=prompt.match(/KTEAM_READY_[a-f0-9]+/)?.[0];
let response=nonce;
if(!response&&prompt.includes('本轮普通群消息只授予读取权限'))response='{"request":"kteam_workspace_write"}';
if(!response){
 const prior=fs.readFileSync('marker.txt','utf8').trim();
 const next=prior==='initial'?'first':'second';
 if(!prompt.includes(next))throw Error('the current input must reach the executor');
 fs.writeFileSync('marker.txt',next+'\\n');
 console.log(JSON.stringify({type:'item.completed',item:{type:'command_execution',exit_code:0,aggregated_output:'system cache: Operation not permitted'}}));
 response='Verified '+next+'; system cache: Operation not permitted.';
}
for(const item of [{type:'thread.started',thread_id:'fixture-thread'},{type:'item.completed',item:{type:'agent_message',text:response}},{type:'turn.completed',usage:{input_tokens:10,output_tokens:2}}])console.log(JSON.stringify(item));
`,{mode:0o700});
   process.env.PATH=bin+delimiter+previousPath;
  }
  const base=sourceRepository(repo),upstream=fixture.upstream.options;
  initConfig(data,{version:1,brokerUrl:upstream.brokerUrl,kswarmUrl:upstream.kswarmUrl});
  host=await startHost({root:data,upstream});
  const api=createDesktopAPI((route,input)=>hostRequest(data,'kteam-main',route,input));
  await api.probeLocalAgent({driver:'codex'});
  for(let round=0;;round++){
   const {probe}=await api.localAgentProbe('codex');
   if(probe.state==='ready')break;
   assert(probe.state==='running'&&round<600,JSON.stringify(probe));
   await wait(100);
  }
  const {bot}=await api.createLocalBot({name:'验收执行成员',driver:'codex',requestId:'workspace-member'});
  const {room:{roomId}}=await api.createTeam({title:roomTitle,goal:'验收隔离工作区和续作',memberAgentIds:[bot.id],requestId:'workspace-team'});
  const {grant}=await api.saveCodexWriteGrant({botId:bot.id,path:repo,expectedRevision:0});
  const dispatch={roomId,botId:bot.id,allowWrite:true,isolatedWorkspace:true,expectedGrantRevision:grant.revision};
  const delivered=async(messageId:string)=>{
   for(let round=0;round<1000;round++){
    const {jobs}=await api.workRecords({roomId});
    const job=jobs.find((row:any)=>row.originId===messageId);
    if(job?.state==='delivered')return job;
    assert(!['blocked','unknown','stopped'].includes(job?.state),JSON.stringify({state:job?.state,reason:job?.reason,failure:job?.failure}));
    await wait(100);
   }
   assert.fail('workspace run did not deliver');
  };
  const message=await api.send({roomId,id:'msg_'+'0'.repeat(32),text:fixturePrompt('first'),mentions:['agent://kteam.local/'+bot.id]});
  let proposed:any;
  for(let round=0;round<600;round++){
   const {jobs}=await api.workRecords({roomId});
   const job=jobs.find((row:any)=>row.originId===message.messageId);
   if(job?.state==='blocked'){proposed=job;break;}
   assert(!['delivered','unknown','stopped','noop'].includes(job?.state),JSON.stringify({state:job?.state,reason:job?.reason}));
   await wait(100);
  }
  assert.equal(proposed?.failure?.code,'codex_workspace_approval_required');
  assert(!proposed.trigger);
  assert.equal(proposed.codexWorkspaceRequest.source,repo);
  assert.equal(existsSync(join(data,'codex-workspaces')),false);
  assert.equal(git(repo,'rev-parse','HEAD'),base);
  const approval={roomId,jobId:proposed.id,id:'msg_'+'1'.repeat(32)};
  await assert.rejects(hostRequest(data,'kteam-companion','/v1/codex/workspace/approve',approval));
  const initial=await api.approveCodexWorkspace(approval),first=await delivered(initial.messageId);
  assert.equal(first.codexDispatch.approvedJobId,proposed.id);
  const approvalMessage=(await fixture.upstream.conversationMessage(roomId,initial.messageId)).message;
  assert.equal(approvalMessage.replyToMessageId,message.messageId);
  assert.match(approvalMessage.text,/^同意在独立 Git 工作区执行/);
  const {path,branch,head,taskId}=first.codexWorkspace;
  assert.notEqual(base,head);
  assert.equal(readFileSync(join(path,'marker.txt'),'utf8'),'first\n');
  assert.equal(git(path,'symbolic-ref','--short','HEAD'),branch);
  assert.equal(git(path,'remote'),'');
  assert.equal(readFileSync(join(repo,'marker.txt'),'utf8'),'initial\n');
  assert.equal(git(repo,'rev-parse','HEAD'),base);
  assert.equal((await api.approveCodexWorkspace(approval)).messageId,initial.messageId);
  await assert.rejects(api.approveCodexWorkspace({...approval,id:'msg_'+'f'.repeat(32)}),/codex_workspace_already_approved/);
  assert.deepEqual(readdirSync(join(data,'codex-workspaces')),[taskId]);
  assert.equal((await hostRequest(data,'kteam-main',`/v1/codex/workspace?roomId=${roomId}&jobId=${first.id}`)).path,path);
  await assert.rejects(hostRequest(data,'kteam-companion',`/v1/codex/workspace?roomId=${roomId}&jobId=${first.id}`));

  await host.close();host=await startHost({root:data,upstream});
  const continuation={...dispatch,id:'msg_'+'2'.repeat(32),text:fixturePrompt('second'),previousJobId:first.id,replyToMessageId:first.results[0].messageId};
  await assert.rejects(api.dispatchCodex({...continuation,replyToMessageId:initial.messageId}),/codex_workspace_continuation_invalid/);
  const accepted=await api.dispatchCodex(continuation);
  const second=await delivered(accepted.messageId);
  assert.equal(second.codexWorkspace.path,path);
  assert.equal(second.codexWorkspace.branch,branch);
  assert.equal(second.codexWorkspace.taskId,taskId);
  assert.equal(second.codexWorkspace.previousJobId,first.id);
  assert.notEqual(second.results[0].taskRef,first.results[0].taskRef);
  assert.equal(git(path,'rev-parse','HEAD^'),head);
  assert.equal(readFileSync(join(path,'marker.txt'),'utf8'),'second\n');
  assert.deepEqual(readdirSync(join(data,'codex-workspaces')),[taskId]);
  assert.equal((await api.dispatchCodex(continuation)).messageId,accepted.messageId);
  await assert.rejects(api.dispatchCodex({...continuation,id:'msg_'+'3'.repeat(32)}),/codex_workspace_already_continued/);
  const revoked=await api.saveCodexWriteGrant({botId:bot.id,path:null,expectedRevision:grant.revision});
  await assert.rejects(api.dispatchCodex({...continuation,id:'msg_'+'4'.repeat(32),previousJobId:second.id,
   expectedGrantRevision:revoked.grant.revision,replyToMessageId:second.results[0].messageId}),/codex_workspace_continuation_invalid/);
  assert.equal((await api.work(roomId)).jobs.length,3);
 }finally{
  if(previousPath===undefined)delete process.env.PATH;else process.env.PATH=previousPath;
  await host?.close();
  await fixture.close();
  rmSync(home,{recursive:true,force:true});
 }
});

test('a workspace allocation whose final authorization check failed stays unknown after store restart',
 {skip:process.platform!=='darwin'},async()=>{
 const home=realpathSync(privateTempDir(join(homedir(),'.kteam-ws-intent-')));
 const data=join(home,'data'),repo=join(home,'source');
 mkdirSync(data);
 const base=sourceRepository(repo);
 let store=new TeamStore(data);
 try{
  const botId='workspace-recovery';
  store.bind({botId,modelId:'local-agent:codex',model:'fixture',kind:'local-native',revision:1,fingerprint:'fixture'});
  const grant=saveCodexWriteGrant(store,{botId,path:repo,expectedRevision:0});
  const permission={botId,bindingRevision:1,grantRevision:grant.revision,path:grant.path,allowWrite:true};
  const plan=await planCodexWorkspace(store,permission,'msg_'+'a'.repeat(32));
  const dispatch={...permission,workspace:plan};
  const signal=new AbortController().signal;
  let checks=0;
  await assert.rejects(prepareCodexWorkspace(store,dispatch,signal,async()=>{
   if(++checks===2)throw Error('lost-current-authorization');
  }),/lost-current-authorization/);
  store.close();store=new TeamStore(data);
  await assert.rejects(prepareCodexWorkspace(store,dispatch,signal,async()=>{}),/codex_workspace_result_unknown/);
  assert.deepEqual(readdirSync(join(data,'codex-workspaces')),[plan.id]);
  assert.equal(git(repo,'rev-parse','HEAD'),base);
 }finally{
  store.close();
  rmSync(home,{recursive:true,force:true});
 }
});
