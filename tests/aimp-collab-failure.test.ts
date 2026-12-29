import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync} from 'node:crypto';
import {rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {test,type TestContext} from 'node:test';
import {collaborationFailure} from '../src/protocol/aimp-collab-failure.js';
import {AimpCollaboration} from '../src/service/aimp-collaboration.js';
import {envelope} from '../src/service/aimp-message.js';
import {AimpNetwork} from '../src/service/aimp-network.js';
import {AimpNotices} from '../src/service/aimp-notices.js';
import {PeerInbox} from '../src/service/peer-inbox.js';
import {privateTempDir} from './helpers/private-temp.js';

const prefix='AIMP-COLLAB/1\n';
const failure=(id:string,slot='a')=>({step:'review',attempt:2,kind:'failure',slot,code:'timeout',id});
const message=(data:object)=>prefix+JSON.stringify(data);

test('failure reports are closed, order independent and cannot carry arbitrary diagnostics',()=>{
 const id='d'.repeat(32),data=failure(id);
 const read=(body:string)=>collaborationFailure(body,id,'a');
 assert.equal(read(prefix+JSON.stringify(data,null,2)),'互评阶段模型处理超时，已尝试 2 次。');
 assert.equal(read(message({...data,step:'draft',code:'model_error',attempt:1})),'初稿阶段模型调用失败，已尝试 1 次。');
 assert.equal(read(message({...data,step:'result',code:'invalid_output'})),'修订阶段模型输出未通过校验，已尝试 2 次。');
 for(const delta of [
  {id:'e'.repeat(32)},{kind:'result'},{slot:'b'},{step:'constructor'},{step:['draft']},{step:'plan'},
  {attempt:'2'},{attempt:0},{attempt:3},{attempt:true},{attempt:undefined},{code:'__proto__'},
  {code:'raw private error'},{code:['timeout']},{error:'private error'},
 ])assert.equal(read(message({...data,...delta})),undefined);
 for(const body of [prefix+'{',JSON.stringify(data),message(data).replace('{','{"step":"draft",'),
  message(data).replace('{','{"attempt":1,'),message(data).replace('AIMP-COLLAB/1','AIMP-COLLAB/2')]){
  assert.equal(read(body),undefined);
 }
});

function device(address:string){
 const pair=generateKeyPairSync('ed25519');
 const raw=Buffer.from(pair.publicKey.export({format:'jwk'}).x!,'base64url');
 const fingerprint='SHA256:'+createHash('sha256').update(raw).digest('base64');
 const key=pair.privateKey.export({format:'pem',type:'pkcs8'}).toString();
 return {address,key,fingerprint,device_id:'device-'+address,key_fingerprint:fingerprint,public_key_b64:raw.toString('base64')};
}

// Isolate the relay boundary only. Use the production sender, signature
// validation, directory bindings, inbox, scheduler and on-disk journal.
async function fixture(t:TestContext){
 const root=privateTempDir(join(tmpdir(),'kteam-failure-'));
 const local=device('desk@local.aimp.space');
 const peers=['first','second'].map(handle=>device('bot@'+handle+'.aimp.space'));
 const friends=peers.map(({address},i)=>{
  const handle=i?'second':'first';
  return {status:'active',handle,owner_link:{id:String(i+1).repeat(32),status:'active',requester:handle},
   my_exposed_agents:[{address:local.address,agent_id:'desk',tier:'L3'}],
   peer_exposed_agents:[{owner_handle:handle,agent_id:'bot',address,tier:'L3'}]};
 });
 writeFileSync(join(root,'aimp-network.json'),JSON.stringify({...local,status:'connected',device:'local',handle:'local'}),{mode:0o600});
 const state={messages:[] as {id:string;status:string;envelope:ReturnType<typeof envelope>}[],
  acks:new Map<string,string>(),sent:0,turns:[] as string[],changed:0,unavailable:false,
  onDirectory:async(_address:string)=>{}};
 t.mock.method(globalThis,'fetch',async(url:string,init:RequestInit)=>{
  const path=new URL(url).pathname;
  if(path==='/aimp/v1/friends')return Response.json({friends});
  if(path==='/aimp/v1/messages')return Response.json({id:'assignment_'+(++state.sent),status:'waiting'});
  if(path==='/aimp/v1/messages/pending')return Response.json({messages:state.messages});
  if(path==='/aimp/v1/messages/pending/ack'){
   const db=new DatabaseSync(join(root,'aimp-collaboration.sqlite'),{readOnly:true});
   try{
    const row=db.prepare('SELECT data FROM deliveries').get()!;
    for(const id of JSON.parse(String(init.body)).ids)state.acks.set(id,JSON.parse(String(row.data)).phase);
   }finally{db.close();}
   return Response.json({});
  }
  for(const peer of peers)if(path==='/aimp/v1/directory/resolve/'+encodeURIComponent(peer.address)){
   if(state.unavailable)return Response.json({},{status:503});
   const {address,device_id,key_fingerprint,public_key_b64}=peer;
   await state.onDirectory(address);
   return Response.json({address,devices:[{device_id,key_fingerprint,public_key_b64}]});
  }
  throw Error('unexpected relay path '+path);
 });
 const network=new AimpNetwork(root),box=new PeerInbox(root);
 const open=()=>new AimpCollaboration(root,network,async(_body,_signal,purpose)=>{
  state.turns.push(purpose);
  return JSON.stringify({a:'Review the contract',b:'Check deployment steps'});
 },()=>true,()=>{state.changed++;});
 let host=open(),listener=new AimpNotices(network,box,()=>{},undefined,host);
 t.after(async()=>{await listener.close();network.close();box.close();rmSync(root,{recursive:true,force:true});});
 for(const {address} of peers)await network.run({action:'autoReply',address,enabled:true,revision:network.conversation().revision});
 const current=async()=>(await host.action({action:'list'})).jobs[0]!;
 await host.action({action:'start',goal:'Review a release',peers:peers.map(p=>p.address),revision:network.conversation().revision});
 await host.drain();
 const job=await current();
 assert.equal(job.phase,'waiting');
 const thread=(i:number)=>'collab_'+job.id+'_'+(i?'b':'a');
 function signed(i:number,data:object,key=thread(i),time=Date.now()){
  return envelope(peers[i]!,local.address,message(data),new Date(time).toISOString(),key,'deliver');
 }
 async function scan(id:string,mail:ReturnType<typeof envelope>){
  state.messages=[{id,status:'waiting',envelope:mail}];await listener.scan();await host.drain();
 }
 async function restart(){
  await listener.close();host=open();listener=new AimpNotices(network,box,()=>{},undefined,host);
 }
 return {get host(){return host;},current,job,peers,network,friends,state,scan,thread,signed,restart};
}

test('signed delivery is persisted before ACK, refreshes once, and cannot restart or discard an accepted result',async t=>{
 const f=await fixture(t);
 const {id}=f.job;
 const report=f.signed(0,failure(id));
 const result={kind:'result',id,slot:'b',draft:'draft',review:'review',revision:'retained'};
 await f.scan('result',f.signed(1,result));
 const before=f.state.changed;
 await f.scan('late',f.signed(1,failure(id,'b')));
 await f.scan('bad_sig',{...report,sig:Buffer.alloc(64).toString('base64')});
 await f.scan('tampered',{...report,payload:{...report.payload,body:message({...failure(id),attempt:1})}});
 await f.scan('wrong_sender',f.signed(1,failure(id),f.thread(0)));
 await f.scan('wrong_thread',f.signed(0,failure(id),f.thread(1)));
 await f.scan('wrong_job',f.signed(0,failure('c'.repeat(32))));
 await f.scan('stale',f.signed(0,failure(id),f.thread(0),f.job.created-60001));
 await f.scan('extra',f.signed(0,{...failure(id),error:'private details'}));
 f.peers[0]!.device_id+='-new';
 await f.scan('rebound',report);
 f.peers[0]!.device_id=f.peers[0]!.device_id.replace(/-new$/,'');
 f.friends[1]!.peer_exposed_agents[0]!.tier='L2';
 await f.scan('denied',report);
 f.friends[1]!.peer_exposed_agents[0]!.tier='L3';
 f.state.unavailable=true;
 await f.scan('report',report);
 assert.equal((await f.current()).phase,'waiting');assert.equal(f.state.changed,before);
 assert.ok(!f.state.acks.has('report'));
 await f.restart();f.state.unavailable=false;
 await f.scan('report',report);
 const failed=await f.current();
 assert.equal(failed.phase,'failed');
 assert.equal(failed.error,f.peers[0]!.address+' 在互评阶段模型处理超时，已尝试 2 次。');
 assert.equal(failed.members[1]!.revision,'retained');
 assert.equal(f.state.acks.get('report'),'failed');assert.equal(f.state.changed,before+1);
 await f.restart();await f.scan('duplicate',report);
 await f.scan('late_result',f.signed(0,{...result,slot:'a'}));
 assert.deepEqual(await f.current(),failed);assert.equal(f.state.changed,before+1);
 assert.deepEqual(f.state.turns,['plan']);assert.equal(f.state.sent,2);
});

test('re-enabling a peer during the last directory lookup cannot authorize an old failure',async t=>{
 const f=await fixture(t);
 let changed=false;
 f.state.onDirectory=async address=>{
  if(address!==f.peers[1]!.address)return;
  for(const enabled of [false,true]){
   await f.network.run({action:'autoReply',enabled,address,revision:f.network.conversation().revision});
  }
  changed=true;
 };
 await f.scan('rebound',f.signed(0,failure(f.job.id)));
 assert.ok(changed);
 assert.equal((await f.current()).phase,'waiting');
});

for(const winner of ['cancel','result','failure']){
 test('a concurrent '+winner+' cannot be overwritten while the failure awaits authorization',async t=>{
  const f=await fixture(t);
  const {id}=f.job;
  const original=f.network.collaborationAuthority.bind(f.network);
  const before=f.state.changed;
  t.mock.method(f.network,'collaborationAuthority',async(...args:Parameters<typeof original>)=>{
   const auth=await original(...args);
   if(winner==='cancel')await f.host.action({action:'cancel',id});
   else{
    const competing=winner==='result'?{id,slot:'a',kind:'result',draft:'d',review:'r',revision:'accepted'}
     :{...failure(id),step:'draft',code:'model_error',attempt:1};
    await f.host.receive(auth.scope,f.peers[0]!.address,f.thread(0),f.signed(0,competing));
   }
   return auth;
  },{times:1});
  await f.scan('report',f.signed(0,failure(id)));
  const job=await f.current();
  if(winner==='cancel')assert.equal(job.phase,'cancelled');
  else if(winner==='result'){
   assert.equal(job.phase,'waiting');assert.equal(job.members[0]!.revision,'accepted');
  }else{
   assert.equal(job.phase,'failed');assert.match(job.error!,/初稿阶段模型调用失败，已尝试 1 次/);
  }
  assert.equal(f.state.changed,before+1);assert.equal(f.state.sent,2);assert.deepEqual(f.state.turns,['plan']);
 });
}
