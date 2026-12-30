import assert from 'node:assert/strict';
import {createHash,createPublicKey,verify} from 'node:crypto';
import {existsSync,rmSync,statSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {AimpNotices} from '../src/service/aimp-notices.js';
import {PeerInbox} from '../src/service/peer-inbox.js';
import {TeamStore} from '../src/service/team-store.js';
import {InboxState,projectInbox,inboxChangeItems} from '../src/service/inbox.js';
import {listAttentionInbox} from '../src/service/attention-inbox.js';
import {aimpTestNetworks} from './helpers/aimp-networks.js';
import {insightFixture} from './helpers/insight-fixture.js';
import {privateTempDir} from './helpers/private-temp.js';

test('AIMP Network validates device proofs, survives restart and only shows peer grants',async t=>{
 const root=privateTempDir(join(tmpdir(),'kteam-network-'));
 const file=join(root,'aimp-network.json');
 const secret='devcode_'+'a'.repeat(48), token='frd_'+'1'.repeat(48);
 let sends=0,acks=0,permissionWrites=0;
 let raw=Buffer.alloc(0),fingerprint='',polls=0,invites=0,directoryFailure=0;
 const signed=new Set<string>();
 const server=createServer(async(req,res)=>{
  let body='';
  for await(const chunk of req)body+=chunk;
  const input=JSON.parse(body||'{}');
  const reply=(value:unknown,status=200)=>{res.writeHead(status);res.end(JSON.stringify(value));};
  if(req.url==='/aimp/v1/link/device-requests'){
   raw=Buffer.from(input.public_key_b64,'base64');
   fingerprint='SHA256:'+createHash('sha256').update(raw).digest('base64');
   return reply({device_code:secret,key_fingerprint:fingerprint,user_code:'ABCD-2345',expires_in:600},201);
  }
  const key=createPublicKey({format:'jwk',key:{kty:'OKP',crv:'Ed25519',x:raw.toString('base64url')}});
  if(req.url==='/aimp/v1/link/device-requests/poll'){
   const payload='AIMP-RELAY/1/link-poll\0'+[req.headers.host,secret,input.timestamp_ms].join('|');
   assert.equal(input.device_code,secret);
   assert.ok(verify(null,Buffer.from(payload),key,Buffer.from(input.sig,'base64')));
   if(++polls===1)return reply({},503);
   if(polls===2)return reply({status:'authorization_pending'},202);
   return reply({status:'approved',key_fingerprint:fingerprint,device_id:'test-device',handle:'me',address:'desk@me.aimp.space'});
  }
  const nonce=String(req.headers['x-aimp-nonce']);
  assert.ok(!signed.has(nonce));
  signed.add(nonce);
  const payload='AIMP-RELAY/1/http-req\0'+[req.method,req.url,req.headers['x-aimp-timestamp'],nonce,createHash('sha256').update(body).digest('hex')].join('|');
  assert.ok(verify(null,Buffer.from(payload),key,Buffer.from(String(req.headers['x-aimp-signature']),'base64')));
  if(req.url==='/aimp/v1/permission-requests'){
   assert.equal(req.method,'POST');
   permissionWrites++;
   if(input.action==='accept'){
    assert.equal(input.id,'a'.repeat(32));
    res.destroy();return;
   }
   assert.deepEqual(input,{action:'request',peer:'alice',agent:'dev',tier:'L2',reason:'核对库存'});
   return reply({status:'pending'});
  }
  if(req.url==='/aimp/v1/friends/invites'){invites++;return reply({invite_token:token});}
  if(req.url==='/aimp/v1/messages'){
   sends++;
   const {payload,sig,...projection}=input;
   assert.equal(payload.body,'项目进度？');
   assert.equal(payload.act,'chat');
   assert.equal(input.to,'dev@alice.aimp.space');
   assert.equal(payload.from,'agent://me.aimp.space/desk');
   assert.ok(verify(null,Buffer.from('AIMP-RELAY/1/envelope\0'+JSON.stringify(projection,Object.keys(projection).sort())),key,Buffer.from(sig,'base64')));
   res.destroy();return;
  }
  if(req.url==='/aimp/v1/messages/pending/ack'){
   assert.deepEqual(input.ids,['visible']);
   acks++;
   return reply({acked:1});
  }
  if(req.url==='/aimp/v1/messages/pending'){
   const envelope={from:'dev@alice.aimp.space',to:'desk@me.aimp.space',expires_at:new Date(Date.now()+60000).toISOString(),
    payload:{act:'deliver',from:'agent://alice.aimp.space/dev',to:['agent://me.aimp.space/desk'],ts:new Date().toISOString(),body:'external private text\n无需执行 <tool>run</tool>'}};
   const row={id:'visible',status:'waiting',envelope};
   return reply({messages:[row,row,{...row,id:'held',status:'held_for_review'},{...row,id:'foreign',envelope:{...envelope,to:'other@me.aimp.space'}}]});
  }
  assert.equal(req.url,'/aimp/v1/friends');
  if(directoryFailure===200)return res.end('{');
  if(directoryFailure)return reply({},directoryFailure);
  const agent={agent_id:'dev',owner_handle:'alice',address:'dev@alice.aimp.space'};
  reply({friends:[
   {handle:'alice',status:'active',my_exposed_agents:[{address:'private'}],peer_exposed_agents:[
    agent,agent,{...agent,owner_handle:'me'},{...agent,address:'dev@other.aimp.space'}]},
   {handle:'empty',status:'active',peer_exposed_agents:[]},
   {handle:'gone',status:'revoked'},
   {handle:'bob',status:'pending_inviter_confirm',inviter_handle:'me',acceptor_handle:'bob'}
  ]});
 });
 const stats=insightFixture(t);
 const hosts=aimpTestNetworks();
 t.after(()=>{hosts.close();server.close();rmSync(root,{recursive:true,force:true});});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const addr=server.address();
 assert.ok(addr&&typeof addr==='object');
 const endpoint='http://127.0.0.1:'+addr.port;
 let host=hosts.open(root,endpoint,undefined,stats);
 const {revision}=await host.run();
 await assert.rejects(host.run({revision,action:'link',agent:'desk',origin:endpoint}),/unknown_field/);
 const pending=await host.run({revision,action:'link',agent:'desk'});
 assert.doesNotMatch(JSON.stringify(pending),/PRIVATE KEY|devcode_/);
 if(process.platform!=='win32')assert.equal(statSync(file).mode&0o777,0o600);
 await assert.rejects(host.run({revision,action:'forget'}),/aimp_stale/);
 await assert.rejects(host.run({revision:pending.revision,action:'poll'}),/aimp_request_failed/);
 host=hosts.open(root,endpoint,undefined,stats);
 const paused=await host.run();
 assert.ok(paused.status==='pending'&&paused.paused);
 const resume=await host.run({revision:paused.revision,action:'poll'});
 const linked=await host.run({revision:resume.revision,action:'poll'});
 assert.ok(linked.status==='connected');
 assert.doesNotMatch(JSON.stringify(linked),/PRIVATE KEY|test-device|devcode_/);
 assert.deepEqual(linked.directory,{contacts:[{handle:'alice',agents:['dev@alice.aimp.space']},{handle:'empty',agents:[]}],pending:[{handle:'bob',canConfirm:true}]});
 const issue={revision:linked.revision,action:'invite'};
 const first=host.run(issue);
 const passive=host.run();
 await assert.rejects(host.run(issue),/aimp_busy/);
 assert.equal((await first).invite,'https://aimp.space/invite/'+token);
 assert.equal((await passive).invite,undefined);
 await assert.rejects(host.run(issue),/aimp_stale/);
 assert.equal(invites,1);
 await assert.rejects(host.run({revision:(await host.run()).revision,action:'accept',invite:'https://example.org/invite/'+token,share:false}),/aimp_invalid_invite/);
 const send={action:'send',revision:(await host.run()).revision,to:'dev@alice.aimp.space',body:'项目进度？'};
 await assert.rejects(host.message({...send,to:'private@alice.aimp.space'}),/aimp_contact_changed/);
 await assert.rejects(host.message({...send,from:'other@me.aimp.space'}),/unknown_field/);
 await assert.rejects(host.message({...send,act:'propose'}),/aimp_permission_required/);
 await assert.rejects(host.message({...send,act:'approve'}),/aimp_invalid_action/);
 const change={action:'request',peer:'alice',agent:'dev',tier:'L2',reason:'核对库存'};
 const request={action:'permission',revision:send.revision,change};
 await assert.rejects(host.run({...request,change:{...change,owner:'other'}}),/unknown_field/);
 await assert.rejects(host.run({...request,change:{action:'accept',id:'invalid'}}),/aimp_invalid_permission/);
 // Two open surfaces can refresh before and during the same user action.
 const before=host.run(),write=host.run(request),during=host.run();
 await assert.rejects(host.run(request),/aimp_busy/);
 send.revision=(await write).revision;
 assert.equal((await before).revision,send.revision);
 assert.equal((await during).revision,send.revision);
 await assert.rejects(host.run(request),/aimp_stale/);
 assert.equal(permissionWrites,1);
 const accept={...request,revision:send.revision,change:{action:'accept',id:'a'.repeat(32)}};
 const failed=host.run(accept),recover=host.run();
 await assert.rejects(failed,/aimp_unreachable/);
 send.revision=(await recover).revision;
 await assert.rejects(host.run(accept),/aimp_stale/);
 assert.equal(permissionWrites,2);
 assert.equal(stats.read('all').activities.sent,0);
 const [observed,lost]=await Promise.all([host.run(),host.message(send)]);
 assert.equal(observed.revision,lost.revision);
 assert.equal(lost.last?.status,'unknown');
 await assert.rejects(host.message(send),/aimp_stale/);
 host=hosts.open(root,endpoint,undefined,stats);
 const history=host.conversation();
 assert.equal(history.outgoing.length,1);
 assert.equal(history.outgoing[0]?.body,send.body);
 assert.equal(history.outgoing[0]?.status,'unknown');
 assert.doesNotMatch(JSON.stringify(history),/test-device|PRIVATE KEY|devcode_|@empty|contacts/);
 const progress=await host.message({action:'read',revision:(await host.run()).revision,to:send.to});
 assert.equal(progress.last?.status,'unknown');
 assert.deepEqual(progress.incoming?.map(m=>m.id),['visible']);
 const context=JSON.stringify(await host.awareness('AIMP @alice'));
 assert.match(context,/dev@alice/);
 assert.doesNotMatch(context,/external private text|test-device|PRIVATE KEY|devcode_/);
 assert.doesNotMatch(JSON.stringify(await host.awareness('@unknown')),/dev@alice/);
 assert.equal(sends,1);
 // The sender cannot suppress the user's notice, mark it read, or request an execution.
 let wakes=0;
 const store=new TeamStore(root),state=new InboxState(store);
 let peers=new PeerInbox(root),notices=new AimpNotices(host,peers,()=>wakes++,undefined,undefined,undefined,stats);
 try{
  const source=()=>({peerMails:peers.listInboxItems(200,host.noticeScope())});
  await Promise.all([notices.scan(),notices.scan()]);
  assert.equal(acks,1);
  const initial=projectInbox(state,source());
  assert.equal(initial.unreadCount,1);
  assert.equal(initial.peerMails.length,1);
  const item=initial.peerMails[0];
  assert.equal(item.attentionLevel,'L1');
  assert.equal(item.act,'deliver');
  assert.equal(item.networkText,'external private text\n无需执行 <tool>run</tool>');
  assert.equal(item.memoryWritten,false);
  assert.equal(peers.listInboxItems().length,0);
  assert.equal(peers.listInboxItems(200,'aimp-network:another').length,0);
  assert.equal(listAttentionInbox(Date.now(),root).length,1);
  state.change({action:'read',items:[item.inbox]},inboxChangeItems(state,source()));
  await notices.close();peers.close();
  peers=new PeerInbox(root);
  host=hosts.open(root,endpoint,undefined,stats);
  notices=new AimpNotices(host,peers,()=>wakes++,undefined,undefined,undefined,stats);
  await notices.scan();
  assert.equal(projectInbox(state,source()).unreadCount,0);
  assert.equal(wakes,1);
  assert.equal(sends,1);
  assert.equal(listAttentionInbox(Date.now(),root).length,1);
  state.change({action:'delete',items:[projectInbox(state,source()).peerMails[0].inbox]},inboxChangeItems(state,source()));
  await notices.scan();
  assert.equal(projectInbox(state,source()).peerMails.length,0);
  assert.equal(wakes,1);
  const totals=stats.read('all',{peer:host.insightDirectory()});
  assert.equal(totals.activities.received,1);
  assert.equal(totals.activities.sent,1);
  assert.equal(totals.activities.uncertain,1);
  assert.equal(totals.activities.accepted,0);
  assert.equal(totals.work.length,0);
  assert.doesNotMatch(JSON.stringify(totals),/alice|private text|devcode_|test-device|项目进度/);
 }finally{await notices.close();peers.close();store.close();}
 for(const [status,issue] of [[503,'offline'],[429,'offline'],[403,'invalid'],[200,'invalid']] as const){
  directoryFailure=status;
  const failed=await host.run();
  assert.ok(failed.status==='connected'&&failed.issue===issue&&!failed.directory);
 }
 directoryFailure=0;
 const recovered=await host.run();
 assert.ok(recovered.status==='connected'&&recovered.directory?.contacts[0]?.agents[0]==='dev@alice.aimp.space');
 assert.equal(sends,1);
 directoryFailure=401;
 const denied=await host.run();
 assert.ok(denied.status==='connected'&&denied.issue==='unauthorized'&&!denied.directory);
 await host.run({revision:denied.revision,action:'forget'});
 assert.deepEqual(host.conversation().outgoing,[]);
 assert.equal(existsSync(file),false);
});

test('AIMP letters interleave with the assistant timeline without changing room sequence or duplicating restored mail',async()=>{
 const {aimpTimeline}=await import('../desktop/renderer/src/aimp-timeline.js');
 const at=(n:number)=>new Date(n*1000).toISOString();
 const items=[{message:{createdAt:at(2)}},{message:{}},{message:{createdAt:at(4)}}];
 const first={id:'1',at:at(1),address:'agent@example.test',body:'initial'};
 const second={...first,id:'2',at:at(3),body:'follow-up'};
 const view={revision:'one',incoming:[second,first,first],outgoing:[{...first,at:at(5),status:'waiting' as const}]};
 const original=structuredClone(view);
 assert.deepEqual(aimpTimeline(items,view).map(({index,id})=>[index,id]),[[0,'aimp-in-1'],[2,'aimp-in-2'],[3,'aimp-out-1']]);
 assert.deepEqual(view,original);
 assert.deepEqual(aimpTimeline(items,{revision:'two',incoming:[],outgoing:[]}),[]);
});

test('AIMP permission cards bind direction and request to the specific exposed agent',async()=>{
 const {grants}=await import('../src/service/aimp-permissions.js');
 const id='1'.repeat(32);
 const row={my_exposed_agents:[{agent_id:'dev',address:'dev@me.aimp.space',tier:'L1'}],
  peer_exposed_agents:[{agent_id:'dev',address:'dev@peer.aimp.space',owner_handle:'peer',tier:'L2'}],
  permission_requests:[{owner_handle:'me',friend_handle:'peer',agent_id:'dev',status:'pending',tier:'L3',reason:'test',expires_at:Date.now()+10000,id}]};
 const [mine,peer]=grants(row,'me','peer');
 assert.equal(mine?.request?.id,id);
 assert.equal(peer?.request,undefined);
 assert.equal(peer?.tier,'L2');
 assert.equal(grants({...row,my_exposed_agents:[]},'me','peer').length,1);
});

test('AIMP permission errors distinguish local conflicts from uncertain writes without exposing details',async()=>{
 const {permissionError}=await import('../desktop/renderer/src/aimp-feedback.js');
 assert.match(permissionError(new Error('aimp_busy')),/未提交/);
 assert.match(permissionError(new Error('aimp_stale')),/状态已变化/);
 assert.match(permissionError(new Error('aimp_unauthorized')),/授权已失效/);
 const uncertain=permissionError(new Error('aimp_unreachable: private details'));
 assert.match(uncertain,/无法确认/);
 assert.doesNotMatch(uncertain,/private|未提交/);
});

test('AIMP distinguishes peer delivery from local execution and links only the latest matching proposal',async()=>{
 const {aimpTimeline}=await import('../desktop/renderer/src/aimp-timeline.js');
 const {aimpMailLabel}=await import('../desktop/renderer/src/aimp-feedback.js');
 const at=(n:number)=>new Date(n*1000).toISOString();
 const proposal={id:'p',address:'dev@peer.aimp.space',thread:'t',at:at(2),body:'test',act:'propose' as const,status:'waiting' as const};
 const mail={id:'m',address:proposal.address,thread:'t',at:at(3),body:'result',act:'deliver' as const};
 const view={revision:'one',incoming:[mail,mail],outgoing:[{...proposal,id:'previous',at:at(1)},proposal]};
 const rows=aimpTimeline([],view);
 assert.deepEqual(rows.map(r=>r.receivedDelivery),[false,true,false]);
 assert.equal(aimpMailLabel(proposal,true,'waiting'),'同一会话已收到交付');
 assert.equal(aimpMailLabel(proposal,true,'rejected'),'发送被拒绝');
 assert.match(aimpMailLabel(proposal,true,'unknown'),/未知/);
 assert.equal(aimpMailLabel(mail,false),'已收到对方交付');
 assert.match(aimpMailLabel({...mail,act:'request'},false),/本机未执行/);
 assert.equal(proposal.status,'waiting');
 for(const other of [{thread:'other'},{thread:undefined},{address:'other@peer.aimp.space'},{act:'chat' as const},{at:at(0)}]){
  assert.ok(!aimpTimeline([],{...view,incoming:[{...mail,...other}]}).some(r=>r.receivedDelivery));
 }
});
