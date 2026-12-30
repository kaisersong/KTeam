import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,verify} from 'node:crypto';
import {createServer} from 'node:http';
import {rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {AimpNotices} from '../../src/service/aimp-notices.js';
import {AimpNetwork} from '../../src/service/aimp-network.js';
import {PeerInbox} from '../../src/service/peer-inbox.js';
import {TeamStore} from '../../src/service/team-store.js';
import {canonical} from '../../src/vendor/aimp-attachments/contract.js';
import type {envelope} from '../../src/service/aimp-message.js';
import {privateTempDir} from './private-temp.js';

const digest=(body:string)=>createHash('sha256').update(body).digest('hex');
function identity(handle:string){
 const pair=generateKeyPairSync('ed25519');
 const raw=Buffer.from(pair.publicKey.export({format:'jwk'}).x!,'base64url');
 const fingerprint='SHA256:'+createHash('sha256').update(raw).digest('base64');
 return {status:'connected',address:'desk@'+handle+'.aimp.space',device:'dev_'+handle,handle,fingerprint,
  key:pair.privateKey.export({format:'pem',type:'pkcs8'}).toString(),public_key_b64:raw.toString('base64')};
}
type User=ReturnType<typeof identity>;
type Entry={id:string;status:string;envelope:ReturnType<typeof envelope>};

// Two separate device keys, inboxes and stores. The loopback relay accepts only signed requests.
export async function mailPeers(){
 const root=privateTempDir(join(tmpdir(),'kteam-mail-'));
 const a=identity('alpha'),b=identity('bravo'),other=identity('bravo');
 const log:Entry[]=[],ack=new Set<string>(),errors:unknown[]=[];
 const control={tier:'L2',rotate:false,drop:0,reject:0,attempts:0,loseAck:false};
 const server=createServer(async(req,res)=>{
  const reply=(body:unknown,status=200)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(body));};
  try{
   let raw='';for await(const chunk of req)raw+=chunk;
   const url=req.url!;
   for(const user of [a,b]){
    if(url!=='/aimp/v1/directory/resolve/'+encodeURIComponent(user.address))continue;
    const key=control.rotate&&user===b?other:user;
    return reply({address:user.address,aimp_uri:'agent://'+user.handle+'.aimp.space/desk',devices:[{
     address:user.address,status:'active',device_id:user.device,public_key_b64:key.public_key_b64,key_fingerprint:key.fingerprint}]});
   }
   const me=[a,b].find(u=>u.device===req.headers['x-aimp-device-id']);
   assert.ok(me);
   const peer=me===a?b:a;
   const signed='AIMP-RELAY/1/http-req\0'+[req.method,url,req.headers['x-aimp-timestamp'],req.headers['x-aimp-nonce'],digest(raw)].join('|');
   assert.ok(verify(null,Buffer.from(signed),me.key,Buffer.from(String(req.headers['x-aimp-signature']),'base64')));
   const grant=(u:User)=>({address:u.address,owner_handle:u.handle,agent_id:'desk',tier:u===b?control.tier:'L2'});
   if(url==='/aimp/v1/friends')return reply({own_agents:[],friends:[{handle:peer.handle,status:'active',
    my_exposed_agents:[grant(me)],peer_exposed_agents:[grant(peer)]}]});
   if(url==='/aimp/v1/messages/pending')return reply({messages:log.filter(m=>m.envelope.to===me.address&&!ack.has(m.id))});
   if(url==='/aimp/v1/messages/pending/ack'){
    const ids:string[]=JSON.parse(raw).ids;
    if(!control.loseAck)for(const id of ids){
     assert.ok(log.some(m=>m.envelope.to===me.address&&m.id===id));
     ack.add(id);
    }
    return reply({acked:ids.length});
   }
   if(url==='/aimp/v1/messages'&&req.method==='POST'){
    assert.ok(Buffer.byteLength(raw)<=256*1024);
    const e=JSON.parse(raw),{sig,payload,...head}=e;
    assert.equal(e.from,me.address);assert.equal(e.to,peer.address);
    assert.equal(e.payload_hash,digest(canonical(payload)));
    assert.ok(verify(null,Buffer.from('AIMP-RELAY/1/envelope\0'+canonical(head)),me.key,Buffer.from(sig,'base64')));
    const id='msg_'+(++control.attempts);
    if(control.reject===control.attempts)return reply({},403);
    log.push({id,envelope:e,status:'waiting'});
    if(control.drop===control.attempts){res.destroy();return;}
    return reply({id,status:'waiting'});
   }
   const mail=log.find(m=>m.envelope.from===me.address&&url==='/aimp/v1/messages/'+m.id+'/status?recipient='+encodeURIComponent(peer.address));
   if(mail)return reply({id:mail.id,sender_address:me.address,recipient:peer.address,status:ack.has(mail.id)?'delivered':'waiting'});
   assert.fail('unexpected loopback route '+url);
  }catch(error){errors.push(error);reply({},400);}
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const addr=server.address();assert.ok(addr&&typeof addr!=='string');
 const origin='http://127.0.0.1:'+addr.port;
 function device(user:User,peer:User){
  const dir=privateTempDir(join(root,user.handle+'-'));
  writeFileSync(join(dir,'aimp-network.json'),JSON.stringify(user),{mode:0o600});
  function open(){
   const store=new TeamStore(dir),insights=store.startInsights();
   const view=insights.read('all');
   if(view.state==='off')insights.change({...view,action:'enable',confirmed:true});
   const network=new AimpNetwork(dir,origin,()=>'assistant-room',insights);
   const inbox=new PeerInbox(dir),notices=new AimpNotices(network,inbox,()=>{},undefined,undefined,undefined,insights);
   return {network,inbox,notices,store,insights};
  }
  let state=open();
  async function close(){await state.notices.close();state.network.close();state.inbox.close();state.store.close();}
  const request=(args:Record<string,unknown>)=>state.network.message({to:peer.address,revision:state.network.conversation().revision,...args});
  const review=async()=>{const {fileBinding}=await request({action:'reviewFiles'});assert.ok(fileBinding);return fileBinding;};
  return {user,peer,dir,close,request,review,get host(){return state.network;},
   insights:()=>state.insights.read('all'),
   async restart(){await close();state=open();},
   async scan(){
    await state.notices.scan();
    return state.network.projectIncoming(state.inbox.listInboxItems(200,state.network.noticeScope()).flatMap(row=>
     row.networkText?[{id:row.id,body:row.networkText,address:row.from,at:row.receivedAt??row.createdAt,thread:row.threadId}]:[]));
   }};
 }
 const first=device(a,b),second=device(b,a);
 return {first,second,log,control,ack,origin,async close(){
  try{
   await first.close();await second.close();
   await new Promise<void>(resolve=>server.close(()=>resolve()));
   assert.deepEqual(errors,[]);
  }finally{rmSync(root,{recursive:true,force:true});}
 }};
}
