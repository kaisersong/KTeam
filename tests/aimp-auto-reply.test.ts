import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import {createHash,generateKeyPairSync,verify} from 'node:crypto';
import {createServer} from 'node:http';
import {rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {AimpAutoReply} from '../src/service/aimp-auto-reply.js';
import {AimpNotices} from '../src/service/aimp-notices.js';
import {AimpNetwork} from '../src/service/aimp-network.js';
import {PeerInbox} from '../src/service/peer-inbox.js';
import {envelope} from '../src/service/aimp-message.js';
import {privateTempDir} from './helpers/private-temp.js';

const address='bot@sender.aimp.space',self='desk@receiver.aimp.space';
function device(address:string){
 const pair=generateKeyPairSync('ed25519');
 const raw=Buffer.from(pair.publicKey.export({format:'jwk'}).x!,'base64url');
 const fingerprint='SHA256:'+createHash('sha256').update(raw).digest('base64');
 return {address,fingerprint,key:pair.privateKey.export({format:'pem',type:'pkcs8'}).toString(),public_key_b64:raw.toString('base64')};
}
async function fixture(t:TestContext){
 const root=privateTempDir(join(tmpdir(),'kteam-receiver-'));
 const sender=device(address),recipient=device(self);
 const ctl={reconfirm:undefined as unknown,acks:[] as string[][],wakes:0,mine:'L2',theirs:'L2',turns:0,ack:0,send:0,available:true,offline:false,broken:false,drop:false,fail:false,now:Date.now(),
  during:async()=>{},outbound:[] as any[],messages:[] as any[]};
 writeFileSync(join(root,'aimp-network.json'),JSON.stringify({...recipient,handle:'receiver',status:'connected',device:'local'}),{mode:0o600});
 const server=createServer(async(req,res)=>{
  let raw='';for await(const chunk of req)raw+=chunk;
  const reply=(value:unknown,status=200)=>{res.writeHead(status);res.end(JSON.stringify(value));};
  if(req.url==='/aimp/v1/friends'){
   if(ctl.offline)return reply({},503);
   if(ctl.broken){res.writeHead(200);res.end('{');return;}
   return reply({friends:[{status:'active',handle:'sender',my_exposed_agents:[{address:self,agent_id:'desk',tier:ctl.mine}],
    peer_exposed_agents:[{owner_handle:'sender',agent_id:'bot',address,tier:ctl.theirs}]}]});
  }
  if(req.url==='/aimp/v1/directory/resolve/'+encodeURIComponent(address))return reply({address,devices:[
   {key_fingerprint:sender.fingerprint,public_key_b64:sender.public_key_b64}]});
  if(req.url==='/aimp/v1/messages/pending')return reply({messages:ctl.messages,reconfirm:ctl.reconfirm});
  if(req.url==='/aimp/v1/messages/pending/ack'){
   const payload='AIMP-RELAY/1/http-req\0'+[req.method,req.url,req.headers['x-aimp-timestamp'],req.headers['x-aimp-nonce'],createHash('sha256').update(raw).digest('hex')].join('|');
   assert.equal(req.method,'POST');
   assert.equal(req.headers['x-aimp-device-id'],'local');
   assert.ok(verify(null,Buffer.from(payload),recipient.key,Buffer.from(String(req.headers['x-aimp-signature']),'base64')));
   const {ids}=JSON.parse(raw);
   ctl.acks.push(ids);ctl.ack+=ids.length;return reply({acked:ids.length});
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
 const network=new AimpNetwork(root,'http://127.0.0.1:'+addr.port),box=new PeerInbox(root);
 const turn=async(body:string)=>{
  ctl.turns++;await ctl.during();if(ctl.fail)throw Error('private model detail');return 'reply to '+body;
 };
 const queue=()=>new AimpAutoReply(root,network,turn,()=>ctl.available,()=>{},()=>ctl.now);
 let worker=queue();
 const notices=()=>new AimpNotices(network,box,()=>{ctl.wakes++;},worker);
 let listener=notices();
 t.after(async()=>{await listener.close();box.close();server.close();rmSync(root,{recursive:true,force:true});});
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
 return {ctl,network,scan,policy,status,add,restart,box,root};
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
