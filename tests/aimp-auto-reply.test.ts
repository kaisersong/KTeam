import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import {createHash,generateKeyPairSync,verify,createHmac} from 'node:crypto';
import {createServer} from 'node:http';
import {readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {setTimeout as delay} from 'node:timers/promises';
import type {dispatchAimpTask} from '../src/service/aimp-dispatch.js';
import {AimpAnswerError} from '../src/service/aimp-assistant-turn.js';
import {AimpAutoReply} from '../src/service/aimp-auto-reply.js';
import {AimpNotices} from '../src/service/aimp-notices.js';
import {insightFixture} from './helpers/insight-fixture.js';
import {aimpTestNetworks} from './helpers/aimp-networks.js';
import {PeerInbox} from '../src/service/peer-inbox.js';
import {envelope} from '../src/service/aimp-message.js';
import {failureText,readFailure} from '../src/protocol/aimp-task-failure.js';
import {privateTempDir} from './helpers/private-temp.js';

const address='bot@sender.aimp.space',self='desk@receiver.aimp.space';
function device(address:string){
 const pair=generateKeyPairSync('ed25519');
 const raw=Buffer.from(pair.publicKey.export({format:'jwk'}).x!,'base64url');
 const fingerprint='SHA256:'+createHash('sha256').update(raw).digest('base64');
 return {address,fingerprint,key:pair.privateKey.export({format:'pem',type:'pkcs8'}).toString(),public_key_b64:raw.toString('base64')};
}
async function fixture(t:TestContext,dispatch?:typeof dispatchAimpTask,stats?:ReturnType<typeof insightFixture>){
 const root=privateTempDir(join(tmpdir(),'kteam-receiver-'));
 const sender=device(address),recipient=device(self);
 const ctl={owner:undefined as {id:string;status:'pending'|'active';expires_at:number|null;requester:string}|undefined,
  directories:0,pause:undefined as (()=>Promise<void>)|undefined,
  own:[] as unknown[],links:[] as any[],reconfirm:undefined as unknown,acks:[] as string[][],wakes:0,mine:'L2',theirs:'L2',turns:0,ack:0,send:0,available:true,offline:false,broken:false,drop:false,fail:false,now:Date.now(),
  receipts:[] as string[],receipt:async(_id:string):Promise<string>=>'waiting',
  during:async()=>{},outbound:[] as any[],messages:[] as any[]};
 writeFileSync(join(root,'aimp-network.json'),JSON.stringify({...recipient,handle:'receiver',status:'connected',device:'local'}),{mode:0o600});
 const server=createServer(async(req,res)=>{
  let raw='';for await(const chunk of req)raw+=chunk;
  const reply=(value:unknown,status=200)=>{res.writeHead(status);res.end(JSON.stringify(value));};
  if(req.url==='/aimp/v1/owner-links'){
   const payload='AIMP-RELAY/1/http-req\0'+[req.method,req.url,req.headers['x-aimp-timestamp'],req.headers['x-aimp-nonce'],createHash('sha256').update(raw).digest('hex')].join('|');
   assert.equal(req.method,'POST');
   assert.ok(verify(null,Buffer.from(payload),recipient.key,Buffer.from(String(req.headers['x-aimp-signature']),'base64')));
   const input=JSON.parse(raw);ctl.links.push(input);
   if(input.action==='request'){
    ctl.owner={id:'8'.repeat(32),status:'pending',requester:'receiver',expires_at:Date.now()+600000};
    return reply({...ctl.owner,code:'abcd1234abcd'});
   }
   if(input.action==='accept'){
    if(input.code!=='abcd1234abcd')return reply({error:'owner_link_code_invalid'},403);
    ctl.owner={id:input.id,status:'active',expires_at:null,requester:'sender'};
    ctl.mine=ctl.theirs='L3';
    return reply(ctl.owner);
   }
   ctl.owner=undefined;ctl.mine=ctl.theirs='L2';
   return reply({id:input.id,status:'closed'});
  }
  if(req.url==='/aimp/v1/friends'){
   ctl.directories++;
   if(ctl.offline)return reply({},503);
   if(ctl.pause){const pause=ctl.pause;ctl.pause=undefined;await pause();}
   if(ctl.broken){res.writeHead(200);res.end('{');return;}
   return reply({own_agents:ctl.own,friends:[{status:'active',handle:'sender',owner_link:ctl.owner,my_exposed_agents:[{address:self,agent_id:'desk',tier:ctl.mine}],
    peer_exposed_agents:[{owner_handle:'sender',agent_id:'bot',address,tier:ctl.theirs}]}]});
  }
  if(req.url==='/aimp/v1/directory/resolve/'+encodeURIComponent(address))return reply({address,devices:[
   {device_id:'remote',key_fingerprint:sender.fingerprint,public_key_b64:sender.public_key_b64}]});
  if(req.url==='/aimp/v1/messages/pending')return reply({messages:ctl.messages,reconfirm:ctl.reconfirm});
  if(req.url==='/aimp/v1/messages/pending/ack'){
   const payload='AIMP-RELAY/1/http-req\0'+[req.method,req.url,req.headers['x-aimp-timestamp'],req.headers['x-aimp-nonce'],createHash('sha256').update(raw).digest('hex')].join('|');
   assert.equal(req.method,'POST');
   assert.equal(req.headers['x-aimp-device-id'],'local');
   assert.ok(verify(null,Buffer.from(payload),recipient.key,Buffer.from(String(req.headers['x-aimp-signature']),'base64')));
   const {ids}=JSON.parse(raw);
   ctl.acks.push(ids);ctl.ack+=ids.length;return reply({acked:ids.length});
  }
  if(req.url?.startsWith('/aimp/v1/messages/msg_')){
   const id=req.url.split('/')[4]!;
   assert.equal(req.method,'GET');
   assert.equal(req.url,'/aimp/v1/messages/'+id+'/status?recipient='+encodeURIComponent(address));
   const payload='AIMP-RELAY/1/http-req\0'+[req.method,req.url,req.headers['x-aimp-timestamp'],req.headers['x-aimp-nonce'],createHash('sha256').update(raw).digest('hex')].join('|');
   assert.ok(verify(null,Buffer.from(payload),recipient.key,Buffer.from(String(req.headers['x-aimp-signature']),'base64')));
   ctl.receipts.push(id);
   return reply({id,sender_address:self,recipient:address,status:await ctl.receipt(id)});
  }
  if(req.url==='/aimp/v1/messages'){
   ctl.send++;ctl.outbound.push(JSON.parse(raw));
   if(ctl.drop){res.destroy();return;}
   return reply({id:'msg_'+ctl.send,status:'waiting'});
  }
  reply({},404);
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const addr=server.address();assert.ok(addr&&typeof addr!=='string');
 const session={room:'assistant-room' as string|undefined};
 const hosts=aimpTestNetworks();
 const reopen=()=>hosts.open(root,'http://127.0.0.1:'+addr.port,()=>session.room,stats);
 const network=reopen(),box=new PeerInbox(root);
 const turn=async(body:string)=>{
  ctl.turns++;await ctl.during();if(ctl.fail)throw Error('private model detail');return 'reply to '+body;
 };
 const queue=()=>new AimpAutoReply(root,network,turn,()=>ctl.available,()=>{},()=>ctl.now,dispatch);
 let worker=queue();
 const notices=()=>new AimpNotices(network,box,()=>{ctl.wakes++;},worker,undefined,undefined,stats);
 let listener=notices();
 t.after(async()=>{await listener.close();hosts.close();box.close();server.close();rmSync(root,{recursive:true,force:true});});
 const policy=async(enabled:boolean,target=address)=>network.run({action:'autoReply',enabled,address:target,revision:network.conversation().revision});
 function add(id:string,act:'propose'|'chat'|'deliver'|'request'='propose',delta=0){
  const item={id,status:'waiting',envelope:envelope(sender,self,'test '+id,new Date(Date.now()+delta).toISOString(),'thread_'+id,act)};
  ctl.messages.push(item);return item;
 }
 const scan=async()=>{ctl.now=Math.max(ctl.now,Date.now());await listener.scan();await worker.drain();};
 const status=(id:string)=>worker.status(box.listInboxItems(200,network.noticeScope()).find(m=>m.envelopeId===id)!.id);
 async function restart(crash?:'running'|'sending'){
  await listener.close();
  if(crash){
   const db=new DatabaseSync(join(root,'aimp-auto-reply.sqlite'));
   db.prepare('UPDATE proposals SET state=?').run(crash);db.close();
  }
  worker=queue();listener=notices();
 }
 const view=async()=>{
  const current=await network.run();assert.ok(current.status==='connected');return current;
 };
 const rule=(config:unknown,target=address)=>network.run({action:'rule',address:target,config,revision:network.conversation().revision});
 const owner=(change:unknown)=>network.run({action:'ownerLink',change,revision:network.conversation().revision});
 const projection=(id:string)=>worker.projection(box.listInboxItems(200,network.noticeScope()).find(m=>m.envelopeId===id)!.id);
 return {ctl,network,scan,policy,status,add,restart,box,root,view,rule,owner,projection,sender,session,reopen};
}

test('a local opt-in and two live grants are required, and earlier mail stays a notice',async t=>{
 const f=await fixture(t);
 f.add('before','propose',-1000);await f.scan();assert.equal(f.status('before'),undefined);
 await assert.rejects(f.policy(true,'other@sender.aimp.space'),/permission_required/);
 f.ctl.mine='L1';await assert.rejects(f.policy(true),/permission_required/);
 f.ctl.mine='L2';f.ctl.theirs='L1';await assert.rejects(f.policy(true),/permission_required/);
 f.ctl.theirs='L2';const view=await f.policy(true);
 assert.deepEqual(view.status==='connected'&&view.autoReply,[address]);
 await assert.rejects(f.network.run({action:'autoReply',address,enabled:true,revision:'expired'}),/stale/);
 await assert.rejects(f.network.run({action:'autoReply',address,enabled:'true',revision:view.revision}),/invalid_value/);
 f.add('chat','chat');f.add('deliver','deliver');f.add('request','request');
 f.add('invalid').envelope.payload.body='tampered';
 f.add('held').status='held_for_review';
 await f.scan();assert.equal(f.ctl.turns,0);assert.equal(f.ctl.send,0);assert.equal(f.status('invalid'),'blocked');
 f.ctl.offline=true;
 const off=await f.policy(false);assert.equal(off.status==='connected'&&off.autoReply,undefined);
 f.ctl.offline=false;f.add('after');await f.scan();assert.equal(f.ctl.turns,0);
});

test('signed text proposal gets exactly one same-thread delivery even on replay and restart',async t=>{
 const f=await fixture(t);
 await f.policy(true);const item=f.add('one');
 f.ctl.messages.push({...item,id:'alias'});
 await Promise.all([f.scan(),f.scan()]);
 await f.restart();await f.scan();
 assert.equal(f.status('one'),'sent');assert.equal(f.status('alias'),'blocked');
 assert.equal(f.ctl.turns,1);assert.equal(f.ctl.send,1);
 const result=f.ctl.outbound[0];
 assert.deepEqual([result.from,result.to,result.payload.thread_id,result.payload.act,result.payload.body],
  [self,address,'thread_one','deliver','reply to test one']);
 assert.equal(f.network.conversation().outgoing[0]?.id,'msg_1');assert.ok(f.ctl.ack>=2);
});

for(const action of ['disable','downgrade','pause','forget','error']){
 test('fail closed on '+action+' during processing',async t=>{
  const f=await fixture(t);await f.policy(true);f.add('safe');
  f.ctl.during=async()=>{
   if(action==='disable'){await f.policy(false);await f.policy(true);}
   if(action==='downgrade')f.ctl.mine='L1';
   if(action==='pause')f.ctl.available=false;
   if(action==='forget')await f.network.run({action:'forget',revision:f.network.conversation().revision});
   if(action==='error')f.ctl.fail=true;
  };
  await f.scan();assert.equal(f.ctl.send,0);assert.equal(f.ctl.turns,1);
  if(action!=='forget')assert.equal(f.status('safe'),action==='error'?'failed':'blocked');
 });
}

test('offline during the turn retains the result across restart without re-running the turn',async t=>{
 const f=await fixture(t);await f.policy(true);f.add('recover');
 f.ctl.during=async()=>{f.ctl.offline=true;};
 await f.scan();assert.equal(f.status('recover'),'ready');assert.equal(f.ctl.send,0);
 await f.restart();f.ctl.messages=[];f.ctl.offline=false;f.ctl.now+=61000;
 await f.scan();assert.equal(f.ctl.turns,1);assert.equal(f.ctl.send,1);assert.equal(f.status('recover'),'sent');
});

test('incomplete answers retain a bounded local diagnosis across restart and never dispatch or re-run',async t=>{
 const f=await fixture(t);
 await f.policy(true);
 f.ctl.during=async()=>{throw new AimpAnswerError('reasoning_only')};
 f.add('incomplete');
 await f.scan();
 const expected={autoStatus:'failed',autoTarget:'assistant',autoFailure:'reasoning_only'};
 assert.deepEqual(f.projection('incomplete'),expected);
 await f.restart();await f.scan();
 assert.deepEqual(f.projection('incomplete'),expected);
 assert.equal(f.ctl.turns,1);assert.equal(f.ctl.send,0);
 f.ctl.during=async()=>{throw Error('private provider diagnostic')};
 f.add('unknown');await f.scan();
 assert.deepEqual(f.projection('unknown'),{autoStatus:'failed',autoTarget:'assistant'});
 assert.equal(f.ctl.send,0);
});

test('unknown submission and interrupted execution require review, never automatic replay',async t=>{
 const f=await fixture(t);await f.policy(true);f.add('lost');f.ctl.drop=true;
 await f.scan();assert.equal(f.status('lost'),'uncertain');f.ctl.drop=false;
 for(const state of ['running','sending'] as const){
  await f.restart(state);await f.scan();assert.equal(f.status('lost'),'uncertain');
 }
 assert.equal(f.ctl.send,1);assert.equal(f.ctl.turns,1);
});

test('a truncated permission read keeps a computed answer for a later safe preflight',async t=>{
 const f=await fixture(t);await f.policy(true);f.add('partial');
 f.ctl.during=async()=>{f.ctl.broken=true;};
 await f.scan();assert.equal(f.status('partial'),'ready');assert.equal(f.ctl.send,0);
 f.ctl.broken=false;f.ctl.now+=61000;
 await f.scan();assert.equal(f.ctl.turns,1);assert.equal(f.ctl.send,1);
});

test('a slightly fast sender waits for its signed time instead of losing the task',async t=>{
 const f=await fixture(t);await f.policy(true);f.add('ahead','propose',30000);
 await f.scan();assert.equal(f.status('ahead'),'queued');assert.equal(f.ctl.turns,0);
});


const hint=(id:string,sender_address=address)=>({id,sender_address});
test('a signed re-ACK reads only durable Network mail, without replaying or creating a notice',async t=>{
 const f=await fixture(t);
 f.add('early','propose',-1000);
 f.add('escaped','chat').envelope.payload.body='&'.repeat(4000);
 f.add('partial','chat').envelope.payload.body='x'.repeat(4001);
 await f.scan();
 assert.deepEqual(f.ctl.acks,[['early','escaped']]);
 await f.policy(true);
 const before=f.box.listInboxItems(200,f.network.noticeScope());
 const revision=f.network.conversation().revision;
 await f.restart();
 f.ctl.messages=[];
 f.ctl.reconfirm=[hint('early'),hint('escaped'),hint('missing'),hint('partial')];
 f.ctl.offline=true; // independent of directory availability
 await f.scan();
 assert.deepEqual(f.ctl.acks,[['early','escaped'],['early','escaped']]);
 assert.deepEqual(f.box.listInboxItems(200,f.network.noticeScope()),before);
 assert.equal(f.status('early'),undefined);
 assert.equal(f.network.conversation().revision,revision);
 assert.deepEqual([f.ctl.wakes,f.ctl.turns,f.ctl.send],[3,0,0]);
});

test('a re-ACK requires the exact stored agent pair, inbox scope, envelope and complete handoff',async t=>{
 const f=await fixture(t);
 const ids=['otherScope','otherSender','otherRecipient','otherServer','notRecorded','partialFence'];
 for(const id of ids)f.add(id,'chat');
 await f.scan();
 const db=new DatabaseSync(join(f.root,'peer-inbox.sqlite'));
 try{
  db.exec(`UPDATE peer_inbox SET session_id='aimp-network:other' WHERE envelope_id='otherScope';
   UPDATE peer_inbox SET to_agent='other@receiver.aimp.space' WHERE envelope_id='otherRecipient';
   UPDATE peer_inbox SET server_name='other' WHERE envelope_id='otherServer';
   UPDATE peer_inbox SET attention_created_at=NULL WHERE envelope_id='notRecorded';
   UPDATE peer_inbox SET fenced_body='damaged' WHERE envelope_id='partialFence';`);
 }finally{db.close();}
 f.ctl.messages=[];f.ctl.reconfirm=ids.map(id=>hint(id,id==='otherSender'?'other@sender.aimp.space':address));
 await f.scan();
 assert.deepEqual(f.ctl.acks,[ids]);
});

test('invalid, excessive, duplicate or live re-ACK hints never acknowledge an absent row or block new mail',async t=>{
 const f=await fixture(t);
 f.add('old','chat');f.add('overlap','chat');await f.scan();
 f.ctl.messages=[];f.ctl.reconfirm=[hint('old'),...Array(100).fill(null)];
 f.add('new','chat');await f.scan();
 assert.deepEqual(f.ctl.acks,[['old','overlap'],['new']]);
 const item=f.add('overlap','chat');item.status='held_for_review';
 f.ctl.messages=[item,item];
 for(const value of [
  'bad',[null,{},hint('old','bad'),hint('overlap')],[hint('old'),hint('old')],
  [hint('old'),hint('old','other@sender.aimp.space')],[{...hint('old'),extra:'bad'},hint('old')],
  [hint('a'.repeat(129)),hint('old '),hint('old',address+' '),{...hint('old'),extra:true}],
 ]){
  f.ctl.reconfirm=value;await f.scan();
 }
 assert.deepEqual(f.ctl.acks,[['old','overlap'],['new']]);
});

test('desktop signs both ends of explicit pairing, never caches the pairing code and respects unlink',async t=>{
 const f=await fixture(t);
 await assert.rejects(f.owner({action:'request',peer:'receiver'}),/invalid_owner_link/);
 await assert.rejects(f.owner({action:'accept',id:'e'.repeat(32),code:'x'.repeat(12)}),/invalid_owner_link/);
 await assert.rejects(f.owner({action:'request',peer:'sender',tier:'L3'}),/unknown_field/);
 assert.equal(f.ctl.links.length,0);
 const out=await f.owner({action:'request',peer:'sender'});
 assert.ok(out.status==='connected');
 const {pairCode}=out;assert.ok(pairCode);
 assert.equal(pairCode.peer,'sender');assert.equal(pairCode.code,'abcd1234abcd');
 const current=await f.view();
 assert.equal(current.directory?.contacts[0]?.ownerLink?.status,'pending');
 assert.equal(current.pairCode,undefined);
 assert.doesNotMatch(readFileSync(join(f.root,'aimp-network.json'),'utf8'),/abcd1234abcd/);
 await f.owner({action:'withdraw',id:pairCode.id});
 const id='4'.repeat(32);
 f.ctl.owner={id,status:'pending',requester:'sender',expires_at:Date.now()+600000};
 await assert.rejects(f.owner({action:'accept',id,code:'0'.repeat(12)}),/owner_link_code_invalid/);
 const accepted=await f.owner({action:'accept',id,code:pairCode.code});
 assert.ok(accepted.status==='connected');
 assert.equal(accepted.directory?.contacts[0]?.ownerLink?.status,'active');
 assert.deepEqual(accepted.directory?.contacts[0]?.grants?.map(g=>g.tier),['L3','L3']);
 assert.equal(accepted.autoReply,undefined);
 await f.rule({target:'assistant'});
 await f.owner({action:'revoke',id});
 const unlinked=await f.view();
 assert.equal(unlinked.directory?.contacts[0]?.ownerLink,undefined);
 assert.deepEqual(unlinked.directory?.contacts[0]?.grants?.map(g=>g.tier),['L2','L2']);
 assert.ok(unlinked.rules?.[0]?.blocked);
 await assert.rejects(f.network.run({action:'rule',address,config:{target:'codex'},revision:unlinked.revision,expectedOwnerId:id}),/aimp_stale/);
 assert.ok((await f.view()).rules?.[0]?.blocked);
 f.add('late');await f.scan();assert.equal(f.ctl.turns,0);
});

test('only a first live business letter from an exposed agent counts, even if the inbox normalizes the act',async t=>{
 const stats=insightFixture(t),f=await fixture(t,undefined,stats);
 const fresh=f.add('visible','chat');
 f.ctl.messages.push(fresh);
 Object.assign(f.add('retry','chat').envelope.payload,{act:'receipt'});
 Object.assign(f.add('historical','chat'),{replay:true});
 const other=device('hidden@sender.aimp.space');
 f.ctl.messages.push({id:'hidden',status:'waiting',envelope:envelope(other,self,'fixture',new Date().toISOString())});
 f.ctl.messages.push({id:'control',status:'waiting',envelope:envelope(f.sender,self,'AIMP-FILE/1\nfixture',new Date().toISOString(),'file_control','deliver')});
 await f.scan();await f.restart();await f.scan();
 assert.equal(stats.read('all').activities.received,1);
 assert.equal(stats.read('all').peers[0]?.kind,'unknown');
 assert.equal(f.ctl.send+f.ctl.turns,0);
});

test('an unsolicited proposal and its automatic answer cannot claim a named peer slot',async t=>{
 const stats=insightFixture(t),f=await fixture(t,undefined,stats);
 f.ctl.owner={id:'7'.repeat(32),status:'active',requester:'sender',expires_at:null};
 f.ctl.mine=f.ctl.theirs='L3';
 await f.policy(true);
 f.add('unsolicited');
 await f.scan();
 assert.equal(f.status('unsolicited'),'sent');
 const read=()=>stats.read('all',{peer:f.network.insightDirectory()});
 assert.deepEqual(read().peers.map(row=>[row.kind,row.received,row.sent]),[['unknown',1,1]]);
 await f.network.message({action:'send',to:address,body:'fixture',revision:f.network.conversation().revision});
 f.add('followup','chat');await f.scan();
 assert.deepEqual(read().peers.map(row=>[row.kind,row.received,row.sent]).sort(),[['named',1,1],['unknown',1,1]]);
});

test('an aggregate write failure after inbox commit never reclaims or recounts the letter',async t=>{
 const stats=insightFixture(t),f=await fixture(t,undefined,stats);
 const db=stats.totals.db;
 db.exec("CREATE TRIGGER full BEFORE INSERT ON peer_totals BEGIN SELECT RAISE(ABORT,'fixture'); END;");
 f.add('once','chat');
 await f.scan();
 assert.equal(f.box.listInboxItems(200,f.network.noticeScope()).length,1);
 assert.deepEqual(f.ctl.acks,[['once']]);
 assert.equal(stats.read('all').state,'frozen');
 db.exec('DROP TRIGGER full');
 stats.change({...stats.read('all'),action:'resume',confirmed:true});
 await f.restart();await f.scan();
 assert.equal(stats.read('all').activities.received,0);
 assert.equal(f.ctl.wakes,1);
 f.add('next','chat');
 await f.scan();
 assert.equal(stats.read('all').activities.received,1);
 assert.equal(f.ctl.send+f.ctl.turns,0);
});

test('work insights never fetch contacts and require recent bilateral authority before naming a peer',async t=>{
 const stats=insightFixture(t);
 const f=await fixture(t,undefined,stats);
 const read=(host=f.network)=>stats.read('all',{peer:host.insightDirectory()});
 const id='9'.repeat(32);
 const owner={id,status:'active' as const,requester:'sender',expires_at:null};
 f.ctl.owner=owner;f.ctl.mine=f.ctl.theirs='L3';
 await f.policy(true);
 await f.network.message({action:'send',to:address,revision:f.network.conversation().revision,body:'fixture'});
 const requests=f.ctl.directories;
 assert.equal(read().peers[0]?.name,'bot');
 assert.equal(read(f.reopen()).peers[0]?.kind,'unknown');
 assert.equal(f.ctl.directories,requests);
 assert.equal(read().peers[0]?.accepted,1);
 f.ctl.offline=true;
 assert.equal((await f.view()).issue,'offline');
 assert.equal(read().peers[0]?.kind,'unknown');
 f.ctl.offline=false;f.ctl.broken=true;
 assert.equal((await f.view()).issue,'invalid');
 assert.equal(read().peers[0]?.kind,'unknown');
 f.ctl.broken=false;
 await f.view();
 assert.equal(read().peers[0]?.name,'bot');
 const old=f.network.insightDirectory()!;
 const pending=stats.outgoing(old[0]!.id);
 // Losing the owner link retires the category even before reopening the dashboard.
 f.ctl.owner=undefined;
 assert.equal((await f.view()).rules?.[0]?.blocked,true);
 pending?.('accepted');
 assert.equal(stats.read('all',{peer:old}).peers[0]?.kind,'unknown');
 f.ctl.owner=owner;
 await f.view();
 assert.deepEqual(read().peers.map(r=>[r.kind,r.sent,r.accepted,r.uncertain]),[['unknown',2,1,1]]);
 assert.equal(f.ctl.send,1);
 assert.equal(f.ctl.ack,0);
});

test('stale directory replies, expiry and a local unlink during an outage cannot restore an AIMP label',async t=>{
 const stats=insightFixture(t);
 const f=await fixture(t,undefined,stats);
 const id='8'.repeat(32);
 f.ctl.owner={id,status:'active',requester:'sender',expires_at:null};
 f.ctl.mine=f.ctl.theirs='L3';
 await f.policy(true);
 const labels=f.network.insightDirectory()!;
 assert.equal(labels[0]?.name,'bot');
 stats.outgoing(labels[0]!.id)?.('accepted');
 const requests=f.ctl.directories;
 t.mock.timers.enable({apis:['Date'],now:Date.now()});
 t.mock.timers.tick(60_001);
 assert.equal(f.network.insightDirectory(),undefined);
 for(const range of ['today','week','month','quarter','all'] as const){
  const view=stats.read(range,{peer:f.network.insightDirectory()});
  assert.equal(view.peers[0]?.kind,'unknown');
  assert.equal(view.peers[0]?.accepted,1);
 }
 assert.equal(f.ctl.directories,requests);
 t.mock.timers.reset();
 await f.view();
 assert.equal(f.network.insightDirectory()?.[0]?.name,'bot');
 let started!:()=>void,release!:()=>void;
 const ready=new Promise<void>(resolve=>{started=resolve;});
 const queued=new Promise<void>(resolve=>{release=resolve;});
 f.ctl.pause=async()=>{started();await queued;};
 const delayed=f.view();
 try{
  await ready;
  f.ctl.offline=true;
  assert.equal((await f.view()).issue,'offline');
 }finally{release();}
 await delayed;
 assert.equal(f.network.insightDirectory(),undefined);
 await f.owner({action:'revoke',id});
 assert.equal(stats.read('all',{peer:labels}).peers[0]?.kind,'unknown');
});

test('a short-name delegation rechecks the bound owner, both grants and the local rule before one tracked send',async t=>{
 const stats=insightFixture(t),f=await fixture(t,undefined,stats);
 const owner={id:'9'.repeat(32),status:'active' as const,requester:'sender',expires_at:null};
 f.ctl.owner=owner;f.ctl.mine=f.ctl.theirs='L3';
 const goal='写一句提示';
 const send=(patch:Record<string,unknown>={})=>f.network.message({action:'send',act:'propose',body:goal,
  to:address,revision:f.network.conversation().revision,expectedOwnerId:owner.id,waitId:'w_'+'c'.repeat(32),...patch});
 await assert.rejects(send(),/permission_required/);
 await f.rule({target:'assistant',keyword:'only'});
 await assert.rejects(send(),/permission_required/);
 await f.rule({target:'assistant'});
 for(const patch of [{act:'chat'},{waitId:undefined},{thread:'other'},{replyTo:'old'},{files:{}},{expectedOwnerId:''}])
  await assert.rejects(send(patch),/invalid_action/);
 await assert.rejects(send({body:'password=demo'}),/assistant_unavailable/);
 await assert.rejects(send({expectedOwnerId:'self'}),/permission_required/);
 f.ctl.owner={...owner,id:'a'.repeat(32)};
 await assert.rejects(send(),/permission_required/);
 f.ctl.owner=owner;f.ctl.mine='L2';
 await assert.rejects(send(),/permission_required/);
 f.ctl.mine='L3';f.ctl.theirs='L2';
 await assert.rejects(send(),/permission_required/);
 f.ctl.theirs='L3';
 assert.equal(f.ctl.send,0);
 assert.equal(stats.read('all').activities.sent,0);
 const sent=await send();
 assert.ok(sent.last?.id);
 assert.equal((await send()).last?.id,sent.last.id);
 assert.equal(f.ctl.send,1);
 assert.equal(stats.read('all').activities.sent,1);
 assert.equal(stats.read('all').activities.accepted,1);
 assert.equal(f.ctl.outbound[0].payload.body,goal);
 assert.equal(f.ctl.outbound[0].payload.act,'propose');
 assert.match(f.ctl.outbound[0].payload.id,/^evt_r1_/);
});

test('own agents require authenticated exact addresses, are L3 and still require a local rule',async t=>{
 const f=await fixture(t);
 const other='other@receiver.aimp.space';
 f.ctl.own=[{agent_id:'desk',address:self,tier:'L3'},{agent_id:'other',address:other,tier:'L3'},
  {agent_id:'fake',address:'fake@other.aimp.space',tier:'L3'},null,{agent_id:'weak',address:'weak@receiver.aimp.space',tier:'L2'}];
 const view=await f.view(),own=view.directory?.contacts.find(row=>row.own);
 assert.deepEqual(own?.agents,[other]);
 assert.deepEqual(own?.grants?.map(g=>g.tier),['L3','L3']);
 assert.equal(view.autoReply,undefined);
 await assert.rejects(f.policy(true,self),/permission_required/);
 await assert.rejects(f.policy(true,'fake@other.aimp.space'),/permission_required/);
 await f.rule({target:'codex'},other);
 const sent=await f.network.message({revision:(await f.view()).revision,action:'send',to:other,body:'review only',act:'request'});
 assert.equal(sent.canReply,true);
 assert.equal(f.ctl.outbound[0].to,other);
 f.ctl.own.pop();f.ctl.own.shift();
 assert.ok((await f.view()).rules?.[0]?.blocked);
});

test('one signed matched proposal routes to the exact selected target, never falls back and keeps the original thread',async t=>{
 const tasks:Parameters<typeof dispatchAimpTask>[0][]=[];
 const f=await fixture(t,async task=>{tasks.push(task);return 'external answer';});
 await assert.rejects(f.rule({target:'shell'}),/invalid_rule/);
 await assert.rejects(f.rule({target:'codex',url:'https://example.org'}),/unknown_field/);
 await assert.rejects(f.rule({target:'codex',keyword:'\u200d'}),/invalid_keyword/);
 await f.rule({target:'codex',keyword:'match'});
 f.add('skip');f.add('matchChat','chat');f.add('matchBack','deliver');f.add('matchReq','request');
 f.add('matchOld','propose',-5000);f.add('matchTampered').envelope.payload.body='match edited';
 const item=f.add('matchOnce');f.ctl.messages.push({...item,id:'another'});
 await f.scan();await f.restart();await f.scan();
 assert.equal(tasks.length,1);assert.equal(f.ctl.turns,0);assert.equal(f.ctl.send,1);
 assert.deepEqual(f.projection('matchOnce'),{autoTarget:'codex',autoStatus:'sent'});
 const [event]=tasks;assert.ok(event);
 assert.deepEqual([event.id,event.thread,event.from,event.to,event.body,event.target],
  [item.envelope.payload.id,'thread_matchOnce',address,self,'test matchOnce','codex']);
 assert.equal(f.ctl.outbound[0].payload.thread_id,event.thread);
 assert.equal(f.ctl.outbound[0].payload.body,'external answer');
});

test('in-flight re-pairing or a changed local rule cannot authorize a stale external answer',async t=>{
 let swap=async()=>{};
 const f=await fixture(t,async()=>{await swap();return 'old answer';});
 const bind=async(id:string)=>f.owner({action:'accept',id,code:'abcd1234abcd'});
 await bind('a'.repeat(32));await f.rule({target:'xiaok'});
 swap=async()=>{await bind('b'.repeat(32));};
 f.add('old');await f.scan();
 assert.equal(f.status('old'),'blocked');assert.equal(f.ctl.send,0);
 assert.ok((await f.view()).rules?.[0]?.blocked);
 await f.rule({target:'xiaok'});
 swap=async()=>{await f.rule({target:'codex'});};
 f.add('changed');await f.scan();
 assert.equal(f.status('changed'),'blocked');assert.equal(f.ctl.send,0);
});

test('a real signed local webhook receives just one matched proposal, secrets stay private',async t=>{
 const key='private-signature-fixture'.repeat(2);
 let callbacks=0;
 const handler=createServer(async(req,res)=>{
  let body='';for await(const part of req)body+=part;
  assert.equal(req.url,'/private-callback');
  const at=req.headers['x-aimp-timestamp'];
  assert.equal(req.headers['x-aimp-signature'],'v1='+createHmac('sha256',key).update(at+'.'+body).digest('hex'));
  const event=JSON.parse(body);
  assert.equal(req.headers['idempotency-key'],event.event_id);
  assert.deepEqual([event.from,event.to,event.thread,event.body],[address,self,'thread_invoice','test invoice']);
  callbacks++;
  res.writeHead(200,{'Content-Type':'application/json'});res.end(JSON.stringify({answer:'accepted invoice',event_id:event.event_id}));
 });
 await new Promise<void>(done=>handler.listen(0,'127.0.0.1',done));
 t.after(()=>{handler.close();});
 const addr=handler.address();assert.ok(addr&&typeof addr!=='string');
 const origin='http://127.0.0.1:'+addr.port;
 const f=await fixture(t);
 const config={target:'webhook',keyword:'invoice',url:origin+'/private-callback',secret:key};
 await assert.rejects(f.rule({...config,url:'http://10.0.0.1:3000'}),/invalid_webhook/);
 await assert.rejects(f.rule({...config,secret:'short'}),/invalid_webhook/);
 const updated=await f.rule(config);assert.ok(updated.status==='connected');
 assert.equal(updated.rules?.[0]?.origin,origin);
 for(const v of [updated,await f.view(),await f.network.awareness('sender')]){
  assert.doesNotMatch(JSON.stringify(v),/private-callback|private-signature-fixture/);
 }
 f.add('skip');f.add('invoice');await f.scan();await f.restart();await f.scan();
 assert.deepEqual(f.projection('invoice'),{autoTarget:'webhook',autoStatus:'sent'});
 assert.equal(f.ctl.turns,0);assert.equal(callbacks,1);assert.equal(f.ctl.send,1);
 assert.equal(f.ctl.outbound[0].payload.body,'accepted invoice');
 assert.doesNotMatch(readFileSync(join(f.root,'aimp-auto-reply.sqlite'),'latin1'),/private-signature-fixture/);
});


for(const mode of ['revoked','lost','other_event','server_error','denied'] as const){
 test('webhook preserves authorization generation and receipt after restart: '+mode,async t=>{
  const f=await fixture(t),secret='webhook-local-fixture-secret'.repeat(2);
  let calls=0;
  const handler=createServer(async(req,res)=>{
   for await(const _chunk of req){/* drain the complete request before simulating a lost response */}
   calls++;
   if(mode==='lost'){res.destroy();return;}
   if(mode==='other_event'){res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({answer:'other',event_id:'foreign'}));return;}
   if(mode==='server_error'){res.writeHead(503).end();return;}
   if(mode==='denied'){res.writeHead(403).end();return;}
   await f.policy(false);
   await new Promise<void>(done=>setTimeout(done,5));
   await f.rule(rule);
   res.writeHead(429).end();
  });
  await new Promise<void>(done=>handler.listen(0,'127.0.0.1',done));
  t.after(()=>{handler.close();});
  const addr=handler.address();assert.ok(addr&&typeof addr!=='string');
  const rule={target:'webhook',url:'http://127.0.0.1:'+addr.port+'/hook',secret};
  await f.rule(rule);
  const event=f.add('first');
  await f.scan();
  await f.restart();
  f.ctl.messages.push({...event,id:'redelivery'});
  await f.scan();
  assert.equal(calls,1);
  assert.equal(f.ctl.send,0);
  assert.equal(f.ctl.turns,0);
  assert.equal(f.status('first'),mode==='denied'?'failed':mode==='revoked'?'blocked':'uncertain');
  // An envelope predating the replacement grant is ineligible even for the queue.
  assert.equal(f.status('redelivery'),mode==='revoked'?undefined:'blocked');
  assert.doesNotMatch(readFileSync(join(f.root,'aimp-auto-reply.sqlite'),'latin1'),/webhook-local-fixture-secret/);
 });
}

for(const mode of ['unknown','timeout','input_rejected','interrupted','revoked','lost','restart'] as const){
 test('tracked task returns a bounded signed failure once with fresh grants: '+mode,async t=>{
  const f=await fixture(t);
  await f.policy(true);
  const root=envelope(f.sender,self,'review note',new Date().toISOString(),'shared','propose',{track:true});
  f.ctl.messages=[{id:'msg_input',status:'waiting',envelope:root}];
  f.ctl.during=async()=>{
   if(mode==='revoked')f.ctl.mine='L1';
   if(mode==='lost')f.ctl.drop=true;
   if(mode==='restart'||mode==='interrupted')f.ctl.offline=true;
   if(mode==='timeout'||mode==='input_rejected')throw new AimpAnswerError(mode);
   throw Error('private provider diagnostic');
  };
  await f.scan();
  if(mode==='restart'||mode==='interrupted')assert.equal(f.status('msg_input'),'ready');
  await f.restart(mode==='interrupted'?'sending':undefined);
  f.ctl.offline=f.ctl.drop=false;
  f.ctl.now+=61000;
  await f.scan();await f.scan();
  assert.equal(f.ctl.turns,1);
  const state=f.projection('msg_input');
  assert.equal(state.autoStatus,'failed');
  assert.equal(state.failureNotice,mode==='revoked'?'blocked':mode==='lost'||mode==='interrupted'?'uncertain':'sent');
  if(mode==='revoked'||mode==='interrupted'){assert.equal(f.ctl.send,0);return;}
  assert.equal(f.ctl.send,1);
  const message=f.ctl.outbound[0];
  assert.equal(message.to,address);
  const p=message.payload;
  assert.equal(p.act,'deliver');assert.equal(p.thread_id,'shared');assert.equal(p.reply_to,root.payload.id);
  assert.equal(readFailure(p.id,p.body),mode==='timeout'||mode==='input_rejected'?mode:'unavailable');
  assert.doesNotMatch(JSON.stringify(message),/private provider diagnostic|review note/);
 });
}

test('only a verified failure delivery for the exact original wait can set failed across restart',async t=>{
 const f=await fixture(t);
 const waitId='w_'+'3'.repeat(32),thread='shared';
 await f.network.message({revision:f.network.conversation().revision,action:'send',to:address,waitId,body:'review',act:'propose',thread});
 const replyTo=f.ctl.outbound[0].payload.id;
 const make=(id:string,where=thread)=>({id,status:'waiting',envelope:envelope(f.sender,self,failureText.timeout,
  new Date().toISOString(),where,'deliver',{replyTo,failure:'timeout'})});
 const bad=make('bad');bad.envelope.payload.body='tampered';
 f.ctl.messages=[bad,make('other','other')];await f.scan();
 assert.equal(f.network.conversation().outgoing[0]?.reply?.state,'pending');
 f.ctl.messages=[make('valid')];await f.scan();
 const restored=f.reopen();
 const read=await restored.message({action:'read',to:address,revision:restored.conversation().revision,waitId});
 assert.equal(read.reply?.state,'replied');assert.equal(read.reply?.failure,'timeout');
 assert.equal(restored.conversation().outgoing[0]?.reply?.failure,'timeout');
 assert.equal(restored.projectIncoming([{id:read.reply!.mail!,at:'',address,thread,body:failureText.timeout}])[0]?.taskFailure,'timeout');
 assert.equal(f.ctl.send,1);
});

test('a tracked signed proposal gets one referenced delivery and permits a verified manual answer',async t=>{
 const f=await fixture(t);
 await f.policy(true);
 const root=envelope(f.sender,self,'review this document',new Date().toISOString(),'shared','propose',{track:true});
 f.ctl.messages=[{id:'msg_input',status:'waiting',envelope:root}];
 await f.scan();await f.scan();
 assert.equal(f.ctl.turns,1);assert.equal(f.ctl.send,1);
 const payload=f.ctl.outbound[0].payload;
 assert.equal(payload.reply_to,root.payload.id);assert.notEqual(payload.id,root.payload.id);
 assert.equal(payload.thread_id,'shared');
 const reply=(thread?:string,act='deliver')=>f.network.message({revision:f.network.conversation().revision,
  action:'send',to:address,replyTo:root.payload.id,body:'another note',thread,act});
 await assert.rejects(reply('elsewhere'),/reply_unsupported/);
 await assert.rejects(reply('shared','chat'),/reply_unsupported/);
 await reply();
 assert.equal(f.ctl.outbound[1].payload.thread_id,'shared');
 assert.equal(f.ctl.outbound[1].payload.reply_to,root.payload.id);
 assert.equal(f.ctl.send,2);
});

test('two waits in one thread recover by signed reference in reverse order, even after lost POST and restart',async t=>{
 const f=await fixture(t);
 const a='w_'+'a'.repeat(32),b='w_'+'b'.repeat(32);
 const send=(waitId:string,body='feedback')=>f.network.message({revision:f.network.conversation().revision,
  action:'send',to:address,waitId,body,act:'propose',thread:'shared'});
 f.ctl.drop=true;
 assert.equal((await send(a)).last?.status,'unknown');
 f.ctl.drop=false;
 const result=await send(b);
 assert.equal(result.reply?.state,'pending');
 assert.deepEqual((await send(b)).reply,result.reply);
 await assert.rejects(send(a,'changed'),/wait_conflict/);
 assert.equal(f.ctl.send,2);
 const [first,second]=f.ctl.outbound.map(m=>m.payload.id);
 const mail=(id:string,replyTo?:string,thread='shared',act:'deliver'|'chat'='deliver')=>({id,status:'waiting',
  envelope:envelope(f.sender,self,'review '+first,new Date().toISOString(),thread,act,{replyTo})});
 const bad=mail('tampered',second);
 bad.envelope.payload.reply_to=first;
 f.ctl.messages=[mail('legacy'),mail('other',first,'wrong'),mail('wrongAct',first,'shared','chat'),bad,mail('second',second)];
 await f.scan();
 assert.ok(!f.ctl.acks.flat().includes('tampered'));
 const secondMail=f.box.listInboxItems(200,f.network.noticeScope()).find(m=>m.envelopeId==='second')!;
 const restored=f.reopen();
 const read=(waitId:string)=>restored.message({action:'read',to:address,revision:restored.conversation().revision,waitId});
 assert.equal((await read(a)).reply?.state,'pending');
 assert.equal((await read(b)).reply?.mail,secondMail.id);
 assert.equal((await read(b)).last?.id,'msg_2');
 f.ctl.messages.push(mail('first',first),mail('second-again',second));
 await f.scan();await f.scan();
 assert.equal((await read(b)).reply?.mail,secondMail.id);
 const one=await read(a);
 assert.equal(one.reply?.state,'replied');assert.equal(one.last?.status,'unknown');
 assert.notEqual(one.reply?.mail,secondMail.id);
 assert.deepEqual(restored.conversation().outgoing.map(m=>m.reply?.state),['replied','replied']);
 assert.equal(f.ctl.send,2);assert.equal(f.ctl.turns,0);
 f.session.room='new-room';
 assert.deepEqual(restored.conversation().outgoing,[]);
 assert.deepEqual(restored.projectIncoming([{id:secondMail.id,at:'',address,thread:'shared',body:'result'}]),[]);
 await assert.rejects(read(a),/wait_not_found/);
});

test('scope, permission and dedicated control frames cannot be smuggled into a text wait',async t=>{
 const f=await fixture(t);
 const send=(n:string,body='review',thread='question',act='propose')=>f.network.message({revision:f.network.conversation().revision,
  action:'send',to:address,waitId:'w_'+n.repeat(32),body,act,thread});
 await assert.rejects(send('a','AIMP-COLLAB/1\n{}'),/invalid_action/);
 await assert.rejects(send('b','review','file_abc'),/invalid_action/);
 await assert.rejects(send('c','review','question','request'),/invalid_action/);
 await assert.rejects(send('d','review','question','deliver'),/invalid_action/);
 f.ctl.mine='L1';await assert.rejects(send('a'),/permission_required/);
 f.ctl.mine='L2';await send('a');
 const ref=f.ctl.outbound[0].payload.id;
 f.ctl.mine='L1';
 f.ctl.messages=[{id:'after',status:'waiting',envelope:envelope(f.sender,self,'answer',new Date().toISOString(),'question','deliver',{replyTo:ref})}];
 await f.scan();
 assert.equal(f.network.conversation().outgoing[0]?.reply?.state,'blocked');
 f.ctl.mine='L2';await f.scan();
 assert.equal(f.network.conversation().outgoing[0]?.reply?.state,'blocked');
 assert.equal(f.ctl.send,1);
});

test('a missing reply cannot hide revocation and a redelivery under a different envelope does not duplicate the notice',async t=>{
 const f=await fixture(t);
 await f.network.message({action:'send',to:address,body:'review',act:'propose',thread:'one',
  revision:f.network.conversation().revision,waitId:'w_'+'3'.repeat(32)});
 f.ctl.offline=true;
 await assert.rejects(f.network.refreshReplyAccess());
 assert.equal(f.network.conversation().outgoing[0]?.reply?.state,'pending');
 f.ctl.offline=false;f.ctl.theirs='L1';
 assert.equal(await f.network.refreshReplyAccess(Date.now()+65000),true);
 assert.equal(f.network.conversation().outgoing[0]?.reply?.state,'blocked');
 f.ctl.theirs='L2';
 const e=envelope(f.sender,self,'answer',new Date().toISOString(),'one','deliver',{replyTo:f.ctl.outbound[0].payload.id});
 f.ctl.messages=[{id:'real',status:'waiting',envelope:e},{id:'alias',status:'waiting',envelope:e}];
 await f.scan();
 assert.deepEqual(f.ctl.acks.flat(),['real']);
 assert.equal(f.box.listInboxItems(100,f.network.noticeScope()).length,1);
 assert.equal(f.network.conversation().outgoing[0]?.reply?.state,'blocked');
});

test('both proposal paths recheck the return agent while chat remains available',async t=>{
 const f=await fixture(t);
 const send=(act:string,track=false)=>f.network.message({revision:f.network.conversation().revision,
  action:'send',to:address,body:'review',act,...(track?{waitId:'w_'+'4'.repeat(32)}:{})});
 f.ctl.theirs='L3';f.ctl.mine='L1';
 const basic=await f.network.awareness(address);
 assert.equal(basic.progress?.canReply,true);
 assert.deepEqual(basic.progress?.proposal,{outbound:'L3',inbound:'L1',roundTrip:false,
  reason:'对方回传结果需要你授权至少 L2',canRequestBoth:false,pending:false});
 await assert.rejects(send('propose'),/aimp_permission_required/);
 await assert.rejects(send('propose',true),/aimp_permission_required/);
 assert.equal(f.ctl.outbound.length,0);
 await send('chat');
 f.ctl.mine='L2';
 assert.equal((await f.network.awareness(address)).progress?.proposal.roundTrip,true);
 const out=await send('propose',true);
 assert.equal(out.canReply,true);
 assert.equal(out.reply?.state,'pending');
 assert.deepEqual(f.ctl.outbound.map(r=>r.payload.act),['chat','propose']);
});

test('host rejects a bilateral grant for a different device or a forged direction before POST',async t=>{
 const f=await fixture(t);
 const change={action:'request_both',agent:'bot',peer:'sender',tier:'L3',reason:'Review',outbound_tier:'L2',return_tier:'L2',return_agent:'desk'};
 const run=(input:object)=>f.network.run({action:'permission',revision:f.network.conversation().revision,change:input});
 await assert.rejects(run({...change,return_agent:'another'}),/aimp_invalid_permission/);
 await assert.rejects(run({...change,peer:'receiver'}),/aimp_invalid_permission/);
 await assert.rejects(run({...change,owner_handle:'other'}),/unknown_field/);
 await assert.rejects(run({...change,return_tier:'L4'}),/aimp_invalid_permission/);
 await assert.rejects(run({...change,reason:'bad\u202e'}),/aimp_invalid_permission/);
 await assert.rejects(run({action:'accept_both',id:'a'.repeat(32),tier:'L3'}),/unknown_field/);
 assert.equal(f.ctl.outbound.length,0);
});

test('only the confirmed parent bypasses long history backoff, and a late ACK is independently confirmed',async t=>{
 const f=await fixture(t);
 for(const c of ['a','b']){
  await f.network.message({revision:f.network.conversation().revision,action:'send',to:address,waitId:'w_'+c.repeat(32),
   body:'review '+c,act:'propose',thread:'shared'});
 }
 let now=Date.now()-310000;
 for(let i=0;i<6;i++){
  await f.network.refreshReceipts(now);
  now+=10000*2**i;
 }
 assert.equal(f.ctl.receipts.length,12);
 f.ctl.receipts=[];
 const [first,second]=f.ctl.outbound.map(m=>m.payload.id);
 const answer=(id:string,replyTo:string,thread='shared')=>({id,status:'waiting',
  envelope:envelope(f.sender,self,'reply',new Date().toISOString(),thread,'deliver',{replyTo})});
 const altered=answer('altered',second);
 altered.envelope.payload.reply_to=first;
 f.ctl.messages=[altered,answer('different',first,'other')];
 await f.scan();
 await f.network.refreshReceipts();
 assert.deepEqual(f.ctl.receipts,[]);
 f.ctl.receipt=async()=>f.ctl.receipts.length===1?'waiting':'delivered';
 f.ctl.messages=[answer('back',second)];
 const before=Date.now();
 await f.scan();await f.scan();
 for(let i=0;i<150&&!f.ctl.receipts.length;i++)await delay(10);
 assert.deepEqual(f.ctl.receipts,['msg_2']);
 const history=()=>f.network.conversation().outgoing;
 assert.equal(history()[1]?.reply?.state,'replied');
 assert.equal(history()[1]?.status,'waiting');
 const wakes=f.ctl.wakes;
 for(let i=0;i<400&&history()[1]?.status==='waiting';i++)await delay(10);
 assert.ok(Date.now()-before<5000);
 assert.equal(history()[1]?.status,'delivered');
 assert.ok(f.ctl.wakes>wakes);
 assert.equal(history()[0]?.status,'waiting');
 assert.equal(history()[0]?.reply?.state,'pending');
 assert.deepEqual(f.ctl.receipts,['msg_2','msg_2']);
 assert.equal(f.ctl.send,2);
 f.ctl.mine='L1';
 f.ctl.messages=[answer('revoked',first)];
 await f.scan();
 assert.equal(history()[0]?.reply?.state,'blocked');
 assert.equal(f.network.nextReplyReceipt(),Infinity);
});
