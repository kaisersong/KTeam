import assert from 'node:assert/strict';
import {createHash,createPublicKey,verify} from 'node:crypto';
import {existsSync,rmSync,statSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {AimpNetwork} from '../src/service/aimp-network.js';
import {privateTempDir} from './helpers/private-temp.js';

test('AIMP Network validates device proofs, survives restart and only shows peer grants',async t=>{
 const root=privateTempDir(join(tmpdir(),'kteam-network-'));
 const file=join(root,'aimp-network.json');
 const secret='devcode_'+'a'.repeat(48), token='frd_'+'1'.repeat(48);
 let raw=Buffer.alloc(0),fingerprint='',polls=0,invites=0,revoked=false;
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
  if(req.url==='/aimp/v1/friends/invites'){invites++;return reply({invite_token:token});}
  assert.equal(req.url,'/aimp/v1/friends');
  if(revoked)return reply({},401);
  const agent={agent_id:'dev',owner_handle:'alice',address:'dev@alice.aimp.space'};
  reply({friends:[
   {handle:'alice',status:'active',my_exposed_agents:[{address:'private'}],peer_exposed_agents:[
    agent,agent,{...agent,owner_handle:'me'},{...agent,address:'dev@other.aimp.space'}]},
   {handle:'empty',status:'active',peer_exposed_agents:[]},
   {handle:'gone',status:'revoked'},
   {handle:'bob',status:'pending_inviter_confirm',inviter_handle:'me',acceptor_handle:'bob'}
  ]});
 });
 t.after(()=>{server.close();rmSync(root,{recursive:true,force:true});});
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',resolve));
 const addr=server.address();
 assert.ok(addr&&typeof addr==='object');
 const endpoint='http://127.0.0.1:'+addr.port;
 let host=new AimpNetwork(root,endpoint);
 const {revision}=await host.run();
 await assert.rejects(host.run({revision,action:'link',agent:'desk',origin:endpoint}),/unknown_field/);
 const pending=await host.run({revision,action:'link',agent:'desk'});
 assert.doesNotMatch(JSON.stringify(pending),/PRIVATE KEY|devcode_/);
 if(process.platform!=='win32')assert.equal(statSync(file).mode&0o777,0o600);
 await assert.rejects(host.run({revision,action:'forget'}),/aimp_stale/);
 await assert.rejects(host.run({revision:pending.revision,action:'poll'}),/aimp_request_failed/);
 host=new AimpNetwork(root,endpoint);
 const paused=await host.run();
 assert.ok(paused.status==='pending'&&paused.paused);
 const resume=await host.run({revision:paused.revision,action:'poll'});
 const linked=await host.run({revision:resume.revision,action:'poll'});
 assert.ok(linked.status==='connected');
 assert.doesNotMatch(JSON.stringify(linked),/PRIVATE KEY|test-device|devcode_/);
 assert.deepEqual(linked.directory,{contacts:[{handle:'alice',agents:['dev@alice.aimp.space']},{handle:'empty',agents:[]}],pending:[{handle:'bob',canConfirm:true}]});
 const issue={revision:linked.revision,action:'invite'};
 const first=host.run(issue);
 await assert.rejects(host.run(issue),/aimp_busy/);
 assert.equal((await first).invite,'https://aimp.space/invite/'+token);
 await assert.rejects(host.run(issue),/aimp_stale/);
 assert.equal(invites,1);
 await assert.rejects(host.run({revision:(await host.run()).revision,action:'accept',invite:'https://example.org/invite/'+token,share:false}),/aimp_invalid_invite/);
 revoked=true;
 const denied=await host.run();
 assert.ok(denied.status==='connected'&&denied.issue==='unauthorized'&&!denied.directory);
 await host.run({revision:denied.revision,action:'forget'});
 assert.equal(existsSync(file),false);
});
