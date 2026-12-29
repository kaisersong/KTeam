import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import {generateKeyPairSync} from 'node:crypto';
import {createServer} from 'node:http';
import {existsSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as wait} from 'node:timers/promises';
import {aimpTestNetworks} from './helpers/aimp-networks.js';
import {AimpNotices} from '../src/service/aimp-notices.js';
import {PeerInbox} from '../src/service/peer-inbox.js';
import {type SentLetter} from '../src/service/aimp-receipts.js';
import {privateTempDir} from './helpers/private-temp.js';

const self='desk@home.aimp.space',to='desk@peer.aimp.space';
function letter(id:string,status:SentLetter['last']['status']='waiting',address=to):SentLetter{
 return {to:address,body:'letter '+id,thread:'reused',act:'deliver',last:{id:id||undefined,at:'2025-01-01T01:00:00.000Z',status}};
}
function gate(){
 let release!:()=>void;
 const ready=new Promise<void>(resolve=>{release=resolve;});
 return {ready,release};
}
async function setup(t:TestContext,sent:SentLetter[]){
 const root=privateTempDir(join(tmpdir(),'kteam-receipts-')),file=join(root,'aimp-network.json');
 const key=generateKeyPairSync('ed25519').privateKey.export({format:'pem',type:'pkcs8'}).toString();
 const initial={key,status:'connected',device:'desk',address:self,fingerprint:'test',handle:'home',sent};
 writeFileSync(file,JSON.stringify(initial),{mode:0o600});
 const calls:string[]=[];
 const ctl={sends:0,reads:0,invalid:false,
  status:async(id:string):Promise<Record<string,unknown>|number>=>({id,sender_address:self,status:'delivered'}),
  sending:async()=>{}};
 const server=createServer(async(req,res)=>{
  const url=new URL(req.url!,'http://localhost');
  const reply=(data:unknown)=>{res.writeHead(typeof data==='number'?data:200);res.end(JSON.stringify(data));};
  if(!req.headers['x-aimp-signature']||req.headers['x-aimp-device-id']!=='desk')ctl.invalid=true;
  const match=url.pathname.match(/^\/aimp\/v1\/messages\/([^/]+)\/status$/);
  if(match){
   const id=match[1]!;
   if(req.method!=='GET'||url.searchParams.get('recipient')!==sent.find(r=>r.last.id===id)?.to&&id!=='new')ctl.invalid=true;
   calls.push(id);
   return reply(await ctl.status(id));
  }
  if(url.pathname==='/aimp/v1/friends')return reply({friends:[{status:'active',handle:'peer',my_exposed_agents:[{address:self}],
   peer_exposed_agents:[{owner_handle:'peer',agent_id:'desk',address:to,tier:'L2'}]}]});
  if(url.pathname==='/aimp/v1/messages/pending'){ctl.reads++;return reply({messages:[]});}
  if(url.pathname==='/aimp/v1/messages'&&req.method==='POST'){
   ctl.sends++;req.resume();await ctl.sending();return reply({id:'new',status:'waiting'});
  }
  ctl.invalid=true;reply(404);
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const addr=server.address();assert.ok(addr&&typeof addr!=='string');
 const hosts=aimpTestNetworks();
 const reopen=()=>hosts.open(root,'http://127.0.0.1:'+addr.port);
 const network=reopen(),conversation=()=>network.conversation();
 t.after(()=>{
  hosts.close();server.closeAllConnections();server.close();rmSync(root,{recursive:true,force:true});
  assert.equal(ctl.invalid,false);
 });
 return {network,reopen,conversation,root,ctl,calls,file};
}

test('host starts status reads even with an empty inbox and no automatic replies, and retains all historical receipts on restart',async t=>{
 const {root,network,ctl,conversation,calls,reopen}=await setup(t,[letter('first'),letter('second'),letter('third','unknown','bot@other.aimp.space'),letter('held','held_for_review')]);
 const revision=conversation().revision,peer=new PeerInbox(root);
 let changes=0;
 const listener=new AimpNotices(network,peer,()=>{changes++;});
 try{
  listener.start();
  for(let i=0;i<300&&!changes;i++)await wait(10);
  assert.equal(changes,1);
 }finally{await listener.close();peer.close();}
 assert.equal(ctl.reads,1);assert.equal(ctl.sends,0);
 assert.equal(conversation().revision,revision);
 assert.deepEqual(calls.sort(),['first','held','second','third']);
 const restored=reopen();
 assert.deepEqual(restored.conversation().outgoing.map(m=>m.status),Array(4).fill('delivered'));
 assert.equal(await restored.refreshReceipts(),false);
 assert.equal(calls.length,4);
});

test('bound each round, prioritize unseen mail, back off, and never query or replay ambiguous local sends',async t=>{
 const {network,calls,ctl,conversation}=await setup(t,[letter('','unknown'),letter('done','delivered'),letter('expired','expired'),letter('no','rejected'),
  ...Array.from({length:9},(_,i)=>letter('old'+i))]);
 ctl.status=async()=>503;
 assert.equal(await network.refreshReceipts(100),false);
 assert.equal(calls.length,4);
 await network.refreshReceipts(101);await network.refreshReceipts(102);await network.refreshReceipts(103);
 assert.equal(calls.length,9);assert.equal(new Set(calls).size,9);
 assert.ok(calls.every(id=>id.startsWith('old')));
 assert.equal(conversation().outgoing[0]?.status,'unknown');
 ctl.status=async id=>({id,sender_address:self,status:'expired'});
 for(let i=0;i<3;i++)assert.equal(await network.refreshReceipts(20100+i),true);
 assert.equal(conversation().outgoing.filter(m=>m.status==='expired').length,10);
 assert.equal(ctl.sends,0);
});

test('mismatched, missing and malformed receipts do not fabricate outcomes, a later read recovers',async t=>{
 const {network,conversation,ctl}=await setup(t,['missing','wrong-id','wrong-owner','unknown'].map(id=>letter(id)));
 ctl.status=async id=>id==='missing'?404:{id:id==='wrong-id'?'foreign':id,sender_address:id==='wrong-owner'?to:self,status:id==='unknown'?'ok':'delivered'};
 assert.equal(await network.refreshReceipts(0),false);
 const read=await network.message({revision:conversation().revision,action:'read',to});
 assert.equal(read.last?.status,'unknown');
 assert.deepEqual(conversation().outgoing.map(m=>m.status),Array(4).fill('waiting'));
 ctl.status=async id=>({id,sender_address:self,status:'delivered'});
 assert.equal(await network.refreshReceipts(10000),true);
 assert.equal(ctl.sends,0);
});

test('background and manual receipt reads cannot roll back a newer send, its review revision or a terminal result',async t=>{
 const {network,conversation,ctl,reopen}=await setup(t,[letter('first')]);
 const lock=gate(),started=gate();
 ctl.sending=async()=>{started.release();await lock.ready;};
 const send=network.message({revision:conversation().revision,action:'send',to,body:'a different message'});
 await started.ready;
 const updated=network.refreshReceipts(0);
 lock.release();
 const result=await send;
 assert.equal(await updated,true);
 assert.equal(result.revision,conversation().revision);
 assert.deepEqual(conversation().outgoing.map(m=>m.status),['delivered','waiting']);
 const queried=gate(),finish=gate();
 let first=true;
 ctl.status=async id=>{
  if(first){first=false;queried.release();await finish.ready;return {id,sender_address:self,status:'waiting'};}
  return {id,sender_address:self,status:'delivered'};
 };
 const late=network.refreshReceipts(10000);
 await queried.ready;
 const manual=await network.message({revision:result.revision,action:'read',to});
 finish.release();
 assert.equal(manual.last?.status,'delivered');
 assert.equal(await late,false);
 assert.deepEqual(reopen().conversation().outgoing.map(m=>m.status),['delivered','delivered']);
 assert.equal(ctl.sends,1);
});

test('a late status response cannot restore a disconnected device',async t=>{
 const {network,conversation,ctl,file}=await setup(t,[letter('old')]);
 const lock=gate(),started=gate();
 ctl.status=async id=>{started.release();await lock.ready;return {id,sender_address:self,status:'delivered'};};
 const task=network.refreshReceipts();
 await started.ready;
 await network.run({revision:conversation().revision,action:'forget'});
 lock.release();
 assert.equal(await task,false);
 assert.equal(existsSync(file),false);
 assert.deepEqual(conversation().outgoing,[]);
});
