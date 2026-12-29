import {createHash,createPrivateKey,createPublicKey,sign} from 'node:crypto';
import {existsSync,mkdirSync} from 'node:fs';
import {join} from 'node:path';
import * as bridge from 'aimp-bridge';
import {canonical,check,digest,signedBy,type Grid,type Peer} from '../vendor/aimp-attachments/contract.js';
import {decodeLetter,load,save,validateLetter,type WireEnvelope} from '../vendor/aimp-attachments/wire.js';
import {listenAttachment} from '../vendor/aimp-attachments/receiver.js';
import type {Engine} from '../vendor/aimp-attachments/runtime.js';
import type {Host} from '../vendor/aimp-attachments/session.js';
import type {AimpNetwork} from './aimp-network.js';

type Account=ReturnType<AimpNetwork['attachmentSession']>;
type Received=ReturnType<bridge.BridgeStore['loadInbox']>[number];
const fingerprint=(p:Peer)=>'SHA256:'+createHash('sha256').update(Buffer.from(p.publicKeyB64,'base64')).digest('base64');
function device(account:Account){
 const key=createPrivateKey(account.key);
 const x=createPublicKey(key).export({format:'jwk'}).x;
 check(x&&key.asymmetricKeyType==='ed25519','identity_mismatch');
 const peer={address:account.address,deviceId:account.device,publicKeyB64:Buffer.from(x,'base64url').toString('base64')};
 check(fingerprint(peer)===account.fingerprint,'identity_mismatch');
 return {peer,key};
}
export const localPeer=(s:Account)=>device(s).peer;

// Use only the connected KTeam device, with an immutable per-job peer list.
// Do not copy a second private key into a Bridge profile or use global pins.
export class SessionStore extends bridge.BridgeStore{
 private log:string;
 constructor(dir:string,private grid:{start:number;peers:{k:Peer;a:Peer;b?:Peer}},private account:()=>Account){
  super(dir,{create:false});
  mkdirSync(dir,{recursive:true,mode:0o700});
  this.log=join(dir,'inbox.json');
 }
 requireConfig(){
  const a=this.account();
  check(a.address===this.grid.peers.k.address&&a.device===this.grid.peers.k.deviceId,'identity_mismatch');
  return {address:a.address,deviceId:a.device,relayUrl:a.relay,handle:a.handle,agentName:a.address.split('@')[0],runtime:'KTeam'};
 }
 requireKeyPair(){
  const a=this.account(),{key,peer}=device(a);
  check(digest(peer)===digest(this.grid.peers.k),'identity_mismatch');
  return {keyFingerprint:a.fingerprint,publicKeyB64:peer.publicKeyB64,
   privateKeyPkcs8B64:key.export({type:'pkcs8',format:'der'}).toString('base64')};
 }
 override loadPins(){
  return Object.fromEntries([this.grid.peers.a,this.grid.peers.b].filter((p):p is Peer=>!!p).map(p=>[p.address,{
   address:p.address,publicKeyB64:p.publicKeyB64,keyFingerprint:fingerprint(p),pinnedAt:new Date(this.grid.start).toISOString()}]));
 }
 pinPeer(){throw Error('identity_mismatch');}
 override loadInbox(){return existsSync(this.log)?load<Received[]>(this.log):[];}
 appendInbox(mail:Received){
  const rows=this.loadInbox();
  if(rows.some(m=>m.outer.nonce===mail.outer.nonce||m.envelopeId===mail.envelopeId))return false;
  check(rows.length<40,'control_limit');
  save(this.log,[...rows,mail]);
  return true;
 }
}

export function fileTransport(root:string,g:Grid,account:()=>Account,authorize:()=>Promise<boolean>){
 const store=new SessionStore(join(root,'controls',g.id),g,account);
 const client=new bridge.AimpBridgeClient(store);
 const currentRelay=()=>account().relay;
 const post:Host['post']=async(peer,body,threadId,identity,until,current)=>{
  check(current()&&store.loadPins()[peer.address],'authorization_changed');
  const sent=await client.sendMessage(peer.address,body,{act:'deliver',threadId,relayUrlOverride:currentRelay(),
   retryIdentity:identity,idempotencyKey:'attach_'+identity.nonce,
   expiresAt:new Date(until).toISOString(),checkEnrollment:current});
  check(['waiting','delivered'].includes(sent.status),'submission_failed');
  return sent.id;
 };
 async function poll(){
  const relay=currentRelay();
  const {messages}=await client.getPendingMessages(undefined,relay);
  const ids:string[]=[];
  // File offers are acknowledged by the file receiver after content verification.
  // Other messages are left untouched for the existing conversation consumer.
  for(const {id,envelope:e,status} of messages){
   if(!e?.payload?.thread_id?.startsWith?.('attach_'+g.id+'_')||!['waiting','delivered'].includes(status)||
      !/^msg_\d+_[a-z0-9]+$/.test(id)||e.id!==id||messages.filter(m=>m.id===id).length!==1)continue;
   try{
    const letter=decodeLetter(e);
    validateLetter(e,letter,g,'k');
    await client.processInboundEnvelope(e,true,relay);
    if(store.loadInbox().some(row=>row.envelopeId===id&&row.outer.sig===e.sig))ids.push(id);
   }catch{/* Invalid or uncommitted mail is never acknowledged. */}
  }
  if(ids.length)await client.ackPendingMessages(ids,relay);
 }
 const inbox=():WireEnvelope[]=>store.loadInbox().map(row=>row.outer);
 // The published 0.3 SDK advertises LAN on private-only cards. Trim and
 // re-sign our own card so a Tailnet probe never discloses a LAN address.
 const sdk=bridge as unknown as Engine;
 function signatureFor(value:unknown){
  const {peer:signer,key}=device(account());
  check(digest(signer)===digest(g.peers.k),'identity_mismatch');
  return sign(null,Buffer.from('AIMP-FILE/1\0'+canonical({signer,value})),key).toString('base64');
 }
 const engine:Engine={...sdk,
  // The 0.3 SDK has no admission callback on its direct receiver. Use the
  // shared, manifest-bound receiver before any file or receipt can be stored.
  async serveFiles(ctx,card,key,route){
   check(ctx.store===store&&ctx.accept&&ctx.only===route&&(route==='lan'||route==='tailscale'),'denied');
   return listenAttachment({
    dir:ctx.dir,active:ctx.active,accept:ctx.accept,
    authorize:async()=>{check(await authorize(),'denied');},
    sign:async value=>signatureFor(value),
   },card,key,route);
  },
  async createFileCard(local,peer,cert,port,policy,only){
   check(local===store&&!!store.loadPins()[peer.address],'identity_mismatch');
   const card=await sdk.createFileCard(local,peer,cert,port,policy,only);
   if(only!=='tailscale'||!card.value.lan.length)return card;
   signedBy(g.peers.k,card);
   check(digest(card.value.receiver)===digest(g.peers.k)&&digest(card.value.sender)===digest(peer),'identity_mismatch');
   const value={...card.value,lan:[]};
   return {value,signature:signatureFor(value)};
  },
 };
 return {poll,inbox,post,store,engine};
}
