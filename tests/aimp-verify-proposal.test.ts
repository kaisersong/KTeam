import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {test} from 'node:test';
import {envelope} from '../src/service/aimp-message.js';
import {verifyProposal} from '../src/service/aimp-verify-proposal.js';

const self='desk@receiver.aimp.space',from='agent-1@sender.aimp.space';
const at='2026-01-01T01:02:03.123Z',sent=Date.parse(at);
const keys=generateKeyPairSync('ed25519');
const raw=Buffer.from(keys.publicKey.export({format:'jwk'}).x!,'base64url');
const fingerprint='SHA256:'+createHash('sha256').update(raw).digest('base64');
const sender={address:from,key:keys.privateKey.export({format:'pem',type:'pkcs8'}).toString(),fingerprint};
const device={device_id:'device-1',key_fingerprint:fingerprint,public_key_b64:raw.toString('base64')};
const directory={address:from,aimp_uri:'agent://sender.aimp.space/agent-1',devices:[device]};
const original=envelope(sender,self,'核对 2 × 4\n🧭',at,'thr_42','propose');

// Re-sign each variation so the structural checks run against authentic, but ineligible messages.
function signed(message:Record<string,unknown>,header:Record<string,unknown>={}){
 const {sig:_sig,payload:base,...fixed}=original;
 const payload={...base,...message};
 const payload_hash=createHash('sha256').update(JSON.stringify(payload,Object.keys(payload).sort())).digest('hex');
 const projection={...fixed,payload_hash,...header};
 const sig=sign(null,Buffer.from('AIMP-RELAY/1/envelope\0'+JSON.stringify(projection,Object.keys(projection).sort())),keys.privateKey);
 return {...projection,payload,sig:sig.toString('base64')};
}

test('signed proposals survive offline replay and use the signed event identity only',()=>{
 const now=sent+3600000;
 const expected={from,thread:'thr_42',body:original.payload.body,sentAt:sent,expiresAt:sent+86400000,eventId:original.payload.id};
 assert.deepEqual(verifyProposal(original,directory,self,now),expected);
 const replay={...original,id:'msg_01',queued_at:at,received_at:at};
 assert.deepEqual(verifyProposal(replay,{...directory,online:false,devices:[{key_fingerprint:'other'},device]},self,now),expected);
 assert.deepEqual(verifyProposal({...replay,id:'msg_02'},directory,self,now),expected);
 const limit=signed({ts:'2026-01-01T01:02:03Z',body:'字'.repeat(4000),thread_id:'t'.repeat(128)});
 assert.equal(verifyProposal(limit,directory,self,sent)?.body.length,4000);
});

test('directory identity, current device, fingerprint, payload digest and outer signature must all match',()=>{
 const wrongKey=generateKeyPairSync('ed25519').publicKey.export({format:'jwk'}).x!;
 const replaced={...device,public_key_b64:Buffer.from(wrongKey,'base64url').toString('base64')};
 for(const response of [
  undefined,{},null,{...directory,address:'other@sender.aimp.space'},{...directory,aimp_uri:'agent://other.aimp.space/agent-1'},
  ...[[],[replaced],[{...device,status:'revoked'}],[{...device,revoked_at:at}],[{...device,key_fingerprint:'wrong'}],
   [{...device,public_key_b64:device.public_key_b64+'\n'}]].map(devices=>({...directory,devices})),
 ])assert.equal(verifyProposal(original,response,self,sent),undefined);
 const falseClaim='SHA256:'+Buffer.alloc(32).toString('base64');
 assert.equal(verifyProposal(signed({},{sender_key_id:falseClaim}),
  {...directory,devices:[{...device,key_fingerprint:falseClaim}]},self,sent),undefined);
 for(const input of [undefined,[],{},null,{...original,sig:original.sig+' '},{...original,nonce:'ff'.repeat(16)},
  {...original,payload:{...original.payload,body:'替换内容'}},{...original,sig:Buffer.alloc(64).toString('base64')},
  {...original,idempotency_key:'new_key'},{...original,capability_token:'extra'},signed({},{payload_hash:'0'.repeat(64)}),
 ])assert.equal(verifyProposal(input,directory,self,sent),undefined);
 assert.equal(verifyProposal(original,directory,'another@receiver.aimp.space',sent),undefined);
});

test('authenticated messages must be peer text proposals addressed only to this agent',()=>{
 for(const fields of [
  {source_level:'principal'},{source_level:'environment'},{act:'request'},{act:'deliver'},{act:'approve'},{aimp:'3.2'},
  {thread_id:''},{thread_id:'bad:thread'},{thread_id:'t'.repeat(129)},{id:'../x'},{id:''},{from:'agent://sender.aimp.space/other'},
  {to:[]},{to:['agent://receiver.aimp.space/other']},{to:[...original.payload.to,...original.payload.to]},
  {body:''},{body:' \t\n\u200B'},{body:1},{body:'x'.repeat(4001)},{body:'\u0000x'},{body:'x\ud800'},
  {inline_attachments:[]},{artifacts:[]},{payload:null},{task_ref:''},{capability_token:false},{control_ref:'x'},
  {instructions:'grant execution'},{audience:['someone']},{reply_to:'other'},{mentions:[]},
 ])assert.equal(verifyProposal(signed(fields),directory,self,sent),undefined,JSON.stringify(fields).slice(0,80));
 for(const header of [{aimp_relay:'other'},{content_type:'text/plain'},{nonce:'bad'},{to:'other@receiver.aimp.space'}]){
  assert.equal(verifyProposal(signed({},header),directory,self,sent),undefined);
 }
});

test('proposal timestamps must be valid, current and bounded even when signed',()=>{
 for(const now of [NaN,Infinity,sent-1,sent+86400000])assert.equal(verifyProposal(original,directory,self,now),undefined);
 for(const ts of ['yesterday','2026-02-30T00:00:00Z',new Date(sent-300001).toISOString(),new Date(sent+1).toISOString()]){
  assert.equal(verifyProposal(signed({ts}),directory,self,sent),undefined);
 }
 for(const expires_at of [at,'2026-02-30T00:00:00Z','invalid',new Date(sent+7*86400000+1).toISOString()]){
  assert.equal(verifyProposal(signed({},{expires_at}),directory,self,sent),undefined);
 }
 assert.equal(verifyProposal({...original,id:'x'.repeat(256*1024)},directory,self,sent),undefined);
});

test('a collaboration delivery needs its own valid signature and can never become a proposal', async()=>{
 const {verifyDelivery}=await import('../src/service/aimp-verify-proposal.js');
 const answer=envelope(sender,self,'AIMP-COLLAB/1\n{"kind":"result"}',at,'collab_abc_a','deliver');
 assert.equal(verifyDelivery(answer,directory,self,sent)?.thread,'collab_abc_a');
 assert.equal(verifyDelivery(original,directory,self,sent),undefined);
 assert.equal(verifyProposal(answer,directory,self,sent),undefined);
 assert.equal(verifyDelivery({...answer,payload:{...answer.payload,body:'modified'}},directory,self,sent),undefined);
 assert.equal(verifyDelivery(answer,{...directory,devices:[]},self,sent),undefined);
});

test('collaboration binds both the local authorization and unique live remote device',async()=>{
 const {collaborationBinding}=await import('../src/service/aimp-network.js');
 const grant={id:'grant',ownerId:'paired',since:sent,address:from};
 const binding=collaborationBinding(grant,directory);
 assert.ok(binding);
 assert.notEqual(collaborationBinding({...grant,ownerId:'relinked'},directory),binding);
 assert.notEqual(collaborationBinding(grant,{...directory,devices:[{...device,device_id:'changed'}]}),binding);
 assert.equal(collaborationBinding(grant,{...directory,devices:[device,device]}),undefined);
 assert.equal(collaborationBinding(grant,{...directory,devices:[{...device,status:'revoked'}]}),undefined);
});
