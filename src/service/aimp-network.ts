import {AimpInsightLabels} from './aimp-insight-labels.js';
import type {WorkInsights} from './insights/collector.js';
import {DirectMail,cardSummary} from './aimp-mail-direct.js';
import {fileAuthority,deliverFiles} from './aimp-mail-delivery.js';
import {receivedInline} from './aimp-mail-wire.js';
import {localPeer} from './aimp-file-transport.js';
import type {VerifiedMail} from './aimp-mail-store.js';
import {ReceiptSchedule,mergeReceipts,type DeliveryUpdate,type SentLetter} from './aimp-receipts.js';
import {ownerChange,ownerLink,ownContact,pairedCode} from './aimp-owner.js';
import {authorized,matches,newGrant,ruleViews,type AutoGrant} from './aimp-rules.js';
import {AimpReplyBook,noWait,ordinaryText,replyBinding,replyHash,verifyReference,type ReplyOptions,type IncomingReference} from './aimp-replies.js';
import {plainAimpText} from './aimp-assistant-turn.js';
import {trackedId,verifyDelivery,verifyFileLetter,verifyProposal} from './aimp-verify-proposal.js';
import {taskAccess,taskOwner,outcome} from '../protocol/aimp-task-access.js';
import {grants,permissionChange,bilateralRequests} from './aimp-permissions.js';
import {createHash, generateKeyPairSync, randomBytes, randomUUID, sign} from 'node:crypto';
import {existsSync, readFileSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {fields, KTeamError, record, text} from '../errors.js';
import {delivery,envelope,incoming} from './aimp-message.js';
import type {AimpAct,AimpLetter,AimpProgress, NetworkDirectory, NetworkView, PairCode} from '../protocol/aimp-network.js';
import {writeFileAtomicallySync} from '../runtime/connector-files.js';

const relay='https://relay.aimp.space';
const agentName=/^[a-z0-9][a-z0-9_-]{0,62}$/;
const handleName=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const tokenPattern=/^frd_[a-f0-9]{48}$/;
type Session={key:string; fingerprint:string} & (
  | {status:'pending'; secret:string; code:string; expires:number; paused:boolean}
  | {status:'connected'; device:string; address:string; handle:string;autoReply?:AutoGrant[];sent?:SentLetter[]}
);
type Connected=Extract<Session,{status:'connected'}>;
type Friends={raw:Record<string,unknown>;view:NetworkDirectory};
// Validate the wire act before the inbox maps unfamiliar acts to ordinary chat.
function businessLetter(act:unknown,body:string,thread?:string){
  return (act==='chat'||act==='inform'||act==='propose'||act==='deliver'||act==='request')&&
    !/^(attach|file)_/.test(thread??'')&&!/^AIMP-(ATTACH|FILE)\//.test(body.trimStart());
}
function signature(key:string,domain:string,payload:string){
  return sign(null,Buffer.from('AIMP-RELAY/1/'+domain+'\0'+payload),key).toString('base64');
}
function checked(value:unknown,pattern:RegExp){
  if(typeof value!=='string'||!pattern.test(value))throw new KTeamError('aimp_invalid_value');
  return value;
}
function invitation(input:unknown){
  const value=text(input,'invite',1024).trim();
  if(tokenPattern.test(value))return value;
  let url:URL;
  try{url=new URL(value);}catch{throw new KTeamError('aimp_invalid_invite');}
  if(![relay,'https://aimp.space'].includes(url.origin)||url.username||url.password)throw new KTeamError('aimp_invalid_invite');
  const token=url.pathname==='/friends/accept'?url.searchParams.get('token'):url.pathname.match(/^\/invite\/([^/]+)$/)?.[1];
  return checked(token,tokenPattern);
}
function directory(data:Record<string,unknown>,self:string,address:string):NetworkDirectory{
  if(!Array.isArray(data.friends))throw new KTeamError('aimp_invalid_directory');
  const result:NetworkDirectory={contacts:[],pending:[],...(data.bilateral_v1===true?{bilateral:true}:{})};
  const seen=new Set<string>();
  for(const row of data.friends){
    const {handle,status,peer_exposed_agents:agents,inviter_handle,acceptor_handle}=record(row);
    if(typeof handle!=='string'||!handleName.test(handle)||handle===self||seen.has(handle))continue;
    if(status==='pending_inviter_confirm'){
      if((inviter_handle===self&&acceptor_handle===handle)||(inviter_handle===handle&&acceptor_handle===self)){
        result.pending.push({handle,canConfirm:inviter_handle===self});
        seen.add(handle);
      }
    }else if(status==='active'){
      const addresses=new Set<string>();
      for(const entry of Array.isArray(agents)?agents:[]){
        const {agent_id:id,address,owner_handle}=record(entry);
        if(owner_handle===handle&&typeof id==='string'&&agentName.test(id)&&address===id+'@'+handle+'.aimp.space')addresses.add(address);
      }
      const access=grants(row,self,handle);
      const link=ownerLink(row.owner_link,self,handle);
      if(link?.status==='active')for(const grant of access)delete grant.request;
      if(new Set(access.map(g=>g.address)).size!==access.length)throw new KTeamError('aimp_invalid_directory');
      const bilateral=result.bilateral&&link?.status!=='active'?bilateralRequests(row,self,handle,access):[];
      result.contacts.push({handle,agents:[...addresses].sort(),...(bilateral.length?{bilateral}:{}),...(access.length?{grants:access}:{}),...(link?{ownerLink:link}:{})});
      seen.add(handle);
    }
  }
  result.contacts.sort((a,b)=>a.handle.localeCompare(b.handle));
  const own=ownContact(data.own_agents,self,address);
  if(own)result.contacts.unshift(own);
  return result;
}

// The Relay can ask for a second ACK for a retired queue entry. This
// optional metadata must never become an incoming event or a task.
function reconfirmRequests(value:unknown,messages:unknown[],self:string){
  if(!Array.isArray(value)||value.length>100)return [];
  // Exclude the entire ID if it is still in this pending page, if another
  // candidate uses it, or if the supplied metadata is not canonical.
  const seen=new Set(messages.map((row:any)=>row?.id));
  const requests=new Map<string,string>();
  for(const item of value){
    const id=item?.id;
    if(typeof id!=='string'||!/^[a-zA-Z0-9_-]{1,128}$/.test(id))continue;
    if(seen.has(id)){requests.delete(id);continue;}
    seen.add(id);
    const from=item.sender_address;
    if(typeof from!=='string'||from.length>138||from===self||Object.keys(item).length!==2)continue;
    const [agent,owner]=from.split('@'),handle=owner?.split('.')[0];
    if(!agent||!agentName.test(agent)||!handle||!handleName.test(handle)||from!==agent+'@'+handle+'.aimp.space')continue;
    requests.set(id,from);
  }
  return Array.from(requests,([id,from])=>({id,from}));
}

export function collaborationBinding(grant:AutoGrant,keys:Record<string,unknown>){
  if(keys.address!==grant.address||!Array.isArray(keys.devices)||keys.devices.length!==1)return;
  const device=keys.devices[0];
  if(!device||typeof device.device_id!=='string'||!device.device_id||typeof device.key_fingerprint!=='string'||
     typeof device.public_key_b64!=='string'||(device.status!==undefined&&device.status!=='active')||device.revoked_at!=null)return;
  const raw=Buffer.from(device.public_key_b64,'base64');
  if(raw.length!==32||device.key_fingerprint!=='SHA256:'+createHash('sha256').update(raw).digest('base64'))return;
  return createHash('sha256').update(JSON.stringify([grant.id,grant.ownerId,grant.address,device.device_id,device.key_fingerprint])).digest('hex');
}

export type AutoSource={scope:string;from:string;grant:string;outer:unknown};

// Only this host owns the device credential. Contacts and grants remain relay-owned.
export class AimpNetwork{
  private readonly file:string;
  private revision:string=randomUUID();
  private writing?:Promise<void>;
  private beginWrite(){
    if(this.writing)throw new KTeamError('aimp_busy',409);
    let release!:()=>void;
    this.writing=new Promise<void>(resolve=>{release=resolve;});
    return ()=>{this.writing=undefined;release();};
  }
  private readonly book:AimpReplyBook;
  private readonly labels:AimpInsightLabels;
  private readonly direct:DirectMail;
  constructor(root:string,private readonly origin=relay,originRoom:()=>string|undefined=()=>undefined,private insights?:WorkInsights){
    this.book=new AimpReplyBook(root,originRoom);
    this.labels=new AimpInsightLabels(insights);
    this.direct=new DirectMail(root,this.book.files);
    if(origin!==relay&&!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))throw new KTeamError('aimp_invalid_relay');
    this.file=join(root,'aimp-network.json');
  }
  private save(session?:Session){
    if(session?.status!=='connected')this.direct.stop();
    if(session)writeFileAtomicallySync(this.file,JSON.stringify(session));
    else rmSync(this.file,{force:true});
    this.revision=randomUUID();
  }
  /** Only grants in the existing private session have a local relationship generation.
   * Opening the dashboard never polls a contact, refreshes a grant or acknowledges mail. */
  insightDirectory(){
    const session=this.session();
    return session?.status==='connected'?this.labels.directory(session):[];
  }
  get insightNamesUntil(){return this.labels.until;}
  private async friends(s:Connected):Promise<Friends>{
    const ticket=this.labels.begin();
    try{
      const raw=await this.request('/aimp/v1/friends',undefined,s);
      const view=directory(raw,s.handle,s.address);
      // Aggregate collection must never change the result of a relay operation.
      try{this.labels.observe(ticket,s,view,raw);}catch{this.labels.failed(ticket,false);}
      return {raw,view};
    }catch(error){
      this.labels.failed(ticket,error instanceof KTeamError&&error.code==='aimp_unauthorized');
      throw error;
    }
  }
  private async request(path:string,body?:object,session?:Extract<Session,{status:'connected'}>,entered?:()=>void){
    const method=body?'POST':'GET', raw=body?JSON.stringify(body):'';
    const headers:Record<string,string>={'Content-Type':'application/json'};
    if(session){
      const ts=Date.now(),nonce=randomBytes(12).toString('hex');
      const payload=[method,path,ts,nonce,createHash('sha256').update(raw).digest('hex')].join('|');
      headers['X-AIMP-Device-Id']=session.device;
      headers['X-AIMP-Timestamp']=String(ts);
      headers['X-AIMP-Nonce']=nonce;
      headers['X-AIMP-Signature']=signature(session.key,'http-req',payload);
    }
    const pending=fetch(this.origin+path,{method,headers,body:raw||undefined,redirect:'error',signal:AbortSignal.timeout(6000)});
    entered?.();
    const response=await pending.catch(()=>{throw new KTeamError('aimp_unreachable',503);});
    if(!response.ok){
      if(path==='/aimp/v1/owner-links'&&[403,409].includes(response.status)){
        const reason=(await response.json().catch(()=>null))?.error;
        if(['owner_link_code_invalid','owner_link_unavailable','owner_link_state_changed'].includes(reason))
          throw new KTeamError('aimp_'+reason,response.status);
        throw new KTeamError('aimp_owner_link_unconfirmed',response.status);
      }
      void response.body?.cancel();
      throw new KTeamError(response.status===401?'aimp_unauthorized':'aimp_request_failed',response.status);
    }
    const chunks:Buffer[]=[];
    let size=0;
    // A pending page may contain 100 envelopes of up to 256 KiB each.
    const limit=path==='/aimp/v1/messages/pending'?27*1024*1024:2_000_000;
    try{
      for await(const chunk of response.body!){
        size+=chunk.length;
        if(size>limit)throw new KTeamError('aimp_invalid_response');
        chunks.push(Buffer.from(chunk));
      }
      return record(JSON.parse(Buffer.concat(chunks).toString()));
    }catch(error){
      if(error instanceof KTeamError)throw error;
      // A truncated read is still retryable for a later permission preflight.
      throw new KTeamError('aimp_unreachable',503,error instanceof SyntaxError?{invalidBody:true}:undefined);
    }
  }
  private async link(agent:unknown):Promise<Session>{
    const {publicKey,privateKey}=generateKeyPairSync('ed25519');
    const raw=Buffer.from(publicKey.export({format:'jwk'}).x!,'base64url');
    const fingerprint='SHA256:'+createHash('sha256').update(raw).digest('base64');
    const data=await this.request('/aimp/v1/link/device-requests',{
      agent_name:checked(agent,agentName),public_key_b64:raw.toString('base64'),runtime:'KTeam'
    });
    if(data.key_fingerprint!==fingerprint||typeof data.expires_in!=='number'||data.expires_in<=0)throw new KTeamError('aimp_invalid_response');
    return {status:'pending',key:privateKey.export({type:'pkcs8',format:'pem'}).toString(),fingerprint,
      secret:checked(data.device_code,/^devcode_[a-f0-9]{48}$/),code:checked(data.user_code,/^[A-Z0-9]{4}-[A-Z0-9]{4}$/),
      expires:Date.now()+Math.min(600,data.expires_in)*1000,paused:false};
  }
  private async poll(s:Extract<Session,{status:'pending'}>):Promise<Session>{
    const ts=Date.now();
    const sig=signature(s.key,'link-poll',[new URL(this.origin).host,s.secret,ts].join('|'));
    const data=await this.request('/aimp/v1/link/device-requests/poll',{device_code:s.secret,timestamp_ms:ts,sig});
    if(data.status==='authorization_pending')return {...s,paused:false};
    const handle=checked(data.handle,handleName),address=text(data.address,'address');
    if(data.status!=='approved'||data.key_fingerprint!==s.fingerprint||!agentName.test(address.split('@')[0]!)||
      !address.endsWith('@'+handle+'.aimp.space')||address.split('@').length!==2)throw new KTeamError('aimp_invalid_response');
    return {status:'connected',key:s.key,fingerprint:s.fingerprint,handle,address,device:text(data.device_id,'device')};
  }
  // Host-only adapter. Never part of NetworkView or a renderer response.
  attachmentSession(scope:string){
    const s=this.session();
    if(!scope||s?.status!=='connected'||this.noticeScope()!==scope)throw new KTeamError('aimp_stale',409);
    return {...s,relay:this.origin};
  }
  async attachmentMembers(peers:string[],revision?:string,expected?:string[]){
    const current=await this.collaborationAuthority(peers,revision,expected);
    const session=this.attachmentSession(current.scope);
    const records=await this.collaborationKeys(peers,session);
    const again=this.attachmentSession(current.scope);
    const remote=records.map(({keys,binding},index)=>{
      const address=peers[index]!;
      const grant=again.autoReply?.find(r=>r.address===address);
      if(!grant||!binding||binding!==current.grants[index]||binding!==collaborationBinding(grant,keys)||
        !Array.isArray(keys.devices)||keys.devices.length!==1)throw new KTeamError('aimp_stale',409);
      return {address,deviceId:String(keys.devices[0].device_id),publicKeyB64:String(keys.devices[0].public_key_b64)};
    });
    if(revision!==undefined&&(this.writing||revision!==this.revision))throw new KTeamError('aimp_stale',409);
    return {...current,remote,local:peers.map(address=>again.autoReply!.find(g=>g.address===address)!.id)};
  }
  private session():Session|undefined{
    return existsSync(this.file)?JSON.parse(readFileSync(this.file,'utf8')):undefined;
  }
  close(){this.direct.close();this.book.close();}
  previousFiles(value:VerifiedMail){return this.book.files.previous(value);}
  rememberFiles(mail:string,value:VerifiedMail){
    const s=this.session();
    return s?.status==='connected'&&value.scope===this.replyScope(s)&&this.book.files.remember(mail,value);
  }
  fileCopy(input:unknown){
    const s=this.session();
    if(s?.status!=='connected')throw new KTeamError('aimp_stale',409);
    const scope=this.replyScope(s);
    return this.book.files.copy(scope,input,id=>this.direct.read(scope,id));
  }
  private replyScope(s:Connected){
    return replyHash(this.origin,s.address,s.device,s.fingerprint);
  }
  conversation(){
    const s=this.session();
    const outgoing=s?.status==='connected'?this.book.outgoing(this.replyScope(s),s.sent??[]):[];
    const scope=s?.status==='connected'?this.replyScope(s):undefined;
    const cards=scope?this.book.files.cards(scope):[],receiving=scope?this.direct.active(scope):undefined;
    return {revision:this.revision,outgoing,...(cards.length?{cards}:{}),...(receiving?{receiving}:{})};
  }
  projectIncoming(letters:AimpLetter[]){
    const s=this.session();
    if(s?.status!=='connected')return [];
    const scope=this.replyScope(s);
    return this.book.files.project(scope,this.book.incoming(scope,letters));
  }
  previousReference(ref:IncomingReference){
    return this.book.previous(ref);
  }
  rememberReference(mail:string,ref:IncomingReference){
    const s=this.session();
    if(s?.status!=='connected'||ref.scope!==this.replyScope(s))throw new KTeamError('aimp_stale',409);
    const change=this.book.remember(mail,ref);
    if(typeof change!=='object')return change;
    const letter=s.sent?.find(item=>item.waitId===change.waitId&&item.to===ref.peer&&
      item.innerId===ref.replyTo&&item.thread===ref.thread);
    return letter&&this.receipts.expedite(ref.scope,letter)?'expedited':true;
  }
  hasWaits(){
    const s=this.session();
    return s?.status==='connected'&&this.book.pending(this.replyScope(s)).length>0;
  }
  private readonly receipts=new ReceiptSchedule();
  private verifyAfter=0;
  private nextPeer=0;
  async refreshReplyAccess(now=Date.now()){
    if(now<this.verifyAfter)return false;
    const s=this.session();
    if(s?.status!=='connected')return false;
    const scope=this.replyScope(s);
    const peers=[...new Set(this.book.pending(scope).map(row=>row.peer))];
    if(!peers.length)return false;
    this.verifyAfter=now+60000;
    const snapshot=(await this.friends(s)).view;
    const keys=new Map<string,Record<string,unknown>>();
    // Rotate bounded background checks. Each incoming reply is checked separately.
    const start=this.nextPeer%peers.length;
    const batch=peers.slice(start,start+4);
    this.nextPeer=start+batch.length;
    await Promise.all(batch.map(async peer=>{
      if(!snapshot.contacts.some(c=>c.agents.includes(peer)))return;
      const key=await this.request('/aimp/v1/directory/resolve/'+encodeURIComponent(peer)).catch(()=>undefined);
      if(key)keys.set(peer,key);
    }));
    const current=this.session();
    if(current?.status!=='connected'||this.replyScope(current)!==scope)return false;
    return this.book.check(scope,snapshot.contacts,s.address,keys);
  }
  private async readReceipt(s:Connected,letter:SentLetter):Promise<DeliveryUpdate>{
    const {to,last:{id}}=letter;
    if(!id)return {letter,status:'unknown'};
    const path='/aimp/v1/messages/'+encodeURIComponent(id)+'/status?recipient='+encodeURIComponent(to);
    const result=await this.request(path,undefined,s).catch(()=>undefined);
    const valid=result&&result.id===id&&result.sender_address===s.address&&
      (result.recipient===undefined||result.recipient===to);
    return {letter,status:valid?delivery(result.status):'unknown'};
  }
  private persistReceipts(source:Connected,updates:DeliveryUpdate[]){
    if(this.writing)return false;
    const current=this.session();
    if(current?.status!=='connected'||current.device!==source.device||current.address!==source.address||
       current.fingerprint!==source.fingerprint||!mergeReceipts(current.sent??[],updates))return false;
    // Synchronous read/merge/rename. Updating receipt metadata does not
    // invalidate a user's in-progress review of the destination and grants.
    writeFileAtomicallySync(this.file,JSON.stringify(current));
    this.receipts.forgetSettled(this.replyScope(current),current.sent??[]);
    for(const {waitId,last} of current.sent??[]){
      if(waitId&&last.status==='expired')this.book.stop(this.replyScope(current),waitId,'closed');
    }
    return true;
  }
  nextReplyReceipt(){return this.receipts.nextExpedited();}
  async refreshReceipts(now=Date.now(),expeditedOnly=false){
    const s=this.session();
    if(s?.status!=='connected'){
      this.receipts.take('',[],now);
      return false;
    }
    const batch=this.receipts.take(this.replyScope(s),s.sent??[],now,expeditedOnly);
    if(!batch.length)return false;
    const updates=await Promise.all(batch.map(letter=>this.readReceipt(s,letter)));
    while(this.writing)await this.writing;
    return this.persistReceipts(s,updates);
  }
  private async progress(s:Connected,to:string,friends:Friends,send?:string,thread?:string,act:AimpAct='chat',options:ReplyOptions&{receiveCard?:boolean}={}):Promise<AimpProgress>{
    const contact=friends.view.contacts.find(c=>c.agents.includes(to));
    if(!contact&&options.waitId&&send===undefined){
      const scope=this.replyScope(s);
      const previous=s.sent?.find(r=>r.waitId===options.waitId&&r.to===to);
      if(!previous)throw noWait();
      this.book.stop(scope,options.waitId,'blocked');
      return {to,canReply:false,last:previous.last,reply:this.book.progress(scope,previous)};
    }
    if(!contact)throw new KTeamError('aimp_contact_changed',409);
    const peer=(friends.raw.friends as Record<string,unknown>[]).find(row=>row.handle===contact.handle);
    const route=taskAccess(contact,s.address,to);
    const canReply=act==='propose'?route.allowed:contact.own===true||Array.isArray(peer?.my_exposed_agents)&&peer.my_exposed_agents.some(a=>a?.address===s.address);
    const {waitId,replyTo,automatic}=options,scope=this.replyScope(s);
    const prior=waitId?this.book.get(scope,waitId):undefined;
    const letter=s.sent?.slice().reverse().find(item=>item.to===to&&(!waitId||item.waitId===waitId));
    let last=letter?.last;
    const digest=replyHash(to,act,thread??null,send);
    if(waitId&&prior&&send!==undefined&&(prior.peer!==to||prior.digest!==digest))throw new KTeamError('aimp_wait_conflict',409);
    if(waitId&&(prior||send===undefined)){
      if(!prior||!letter||prior.peer!==to)throw noWait();
      const reply=this.book.progress(scope,letter);
      if(send!==undefined)return {to,last,canReply,reply};
      if(reply?.state==='pending'){
        const keys=await this.request('/aimp/v1/directory/resolve/'+encodeURIComponent(to));
        if(replyBinding(contact,s.address,to,keys,prior.act==='propose')!==prior.binding)this.book.stop(scope,waitId,'blocked');
      }
    }
    if(send!==undefined){
      const at=new Date().toISOString();
      const tier=contact.grants?.find(g=>!g.mine&&g.address===to)?.tier??'L1';
      if(act==='propose'&&!route.allowed)throw new KTeamError('aimp_permission_required',403,{direction:route.code});
      if((act==='request'&&tier!=='L3')||(act!=='chat'&&tier==='L1'))throw new KTeamError('aimp_permission_required',403);
      const room=waitId?this.book.origin():undefined;
      let binding:string|undefined;
      if(!automatic&&(waitId||replyTo)){
        const keys=await this.request('/aimp/v1/directory/resolve/'+encodeURIComponent(to));
        binding=replyBinding(contact,s.address,to,keys,act==='propose'||act==='deliver');
        if(!binding)throw new KTeamError('aimp_permission_required',403);
        if(replyTo)thread=this.book.parent(scope,to,replyTo,thread,act,binding);
      }
      const message=envelope(s,to,send,at,thread,act,{track:!!waitId,replyTo,files:options.attachment?.fields,failure:options.failure});
      if(options.attachment&&Buffer.byteLength(JSON.stringify(message))>256*1024-1024)throw new KTeamError('aimp_file_envelope_limit',413);
      const active=new Set(this.book.pending(scope).map(r=>r.waitId));
      const history=s.sent??[];
      // Keep unresolved requests when rotating the usual 100-row history.
      const others=history.filter((r,i)=>i>=history.length-99||r.waitId&&active.has(r.waitId));
      const content={to,act,body:send,thread:message.payload.thread_id,
        ...(options.attachment?{files:options.attachment.files}:{}),
        ...(waitId||replyTo?{innerId:message.payload.id,waitId,replyTo}:{})};
      if(waitId&&room&&binding){
        if(active.size>=256)throw new KTeamError('aimp_wait_limit',409);
        this.book.reserve({scope,room,waitId,peer:to,act,binding,thread:content.thread,innerId:message.payload.id,digest,
          deadline:Date.parse(message.expires_at)});
      }
      last={at,status:'unknown'};
      // Persist uncertainty before external I/O. Never retry a lost send on read or restart.
      this.save({...s,sent:[...others,{...content,last}]});
      let settle:ReturnType<WorkInsights['outgoing']>;
      try{
        const receipt=await this.request('/aimp/v1/messages',message,s,()=>{
          if(!options.receiveCard&&businessLetter(act,send,thread))settle=this.insights?.outgoing(this.labels.peer(s,to),!automatic);
        });
        last={at,id:checked(receipt.id,/^[a-zA-Z0-9_-]{1,128}$/),status:delivery(receipt.status)};
      }catch(error){
        if(error instanceof KTeamError&&[400,401,403,404,422].includes(error.status)&&(error.code==='aimp_request_failed'||error.code==='aimp_unauthorized'))last={at,status:'rejected'};
      }
      settle?.(last.status==='waiting'||last.status==='delivered'?'accepted':last.status==='rejected'?'rejected':undefined);
      const sent={...content,last};
      this.save({...s,sent:[...others,sent]});
      if(waitId&&(last.status==='rejected'||last.status==='expired'))this.book.stop(scope,waitId,'closed');
      return {to,last,canReply,...(waitId?{reply:this.book.progress(scope,sent)}:{})};
    }
    const [update,mail]=await Promise.all([
      last?.id&&last.status!=='delivered'&&last.status!=='expired'&&last.status!=='rejected'
        ?this.readReceipt(s,{last,to}):undefined,
      waitId?undefined:this.request('/aimp/v1/messages/pending',undefined,s).catch(()=>undefined)
    ]);
    if(update){
      this.persistReceipts(s,[update]);
      const current=this.session();
      if(current?.status==='connected'&&current.device===s.device&&current.address===s.address){
        last=current.sent?.find(item=>item.to===to&&item.last.id===update.letter.last.id)?.last??last;
        // Report a failed manual lookup without replacing a saved receipt.
        if(last&&update.status==='unknown'&&last.status!=='delivered'&&last.status!=='expired')last={...last,status:'unknown'};
      }
    }
    if(waitId&&letter)return {to,last,canReply,reply:this.book.progress(scope,letter)};
    return {to,last,canReply,incoming:incoming(mail?.messages,to,s.address),limited:Array.isArray(mail?.messages)&&mail.messages.length>=100};
  }
  private async fileAction(s:Connected,args:Record<string,unknown>):Promise<AimpProgress>{
    const to=text(args.to,'address'),scope=this.replyScope(s),session=this.noticeScope()!;
    const current=()=>{
      const next=this.attachmentSession(session);
      if(this.replyScope(next)!==scope)throw new KTeamError('aimp_stale',409);
      return next;
    };
    if(args.action==='stopFiles'){
      fields(args,['action','to','id','revision']);
      const listener=this.direct.active(scope);
      if(!listener||listener.id!==args.id||listener.peer!==to)throw new KTeamError('aimp_stale',409);
      this.direct.stop();
      return {to,canReply:true};
    }
    const review=args.action==='reviewFiles',offering=args.action==='allowFiles';
    fields(args,['action','to','revision',...(review?[]:offering?['id','fileBinding']:['fileBinding','files','body','thread','replyTo','act'])]);
    const act=args.act??'chat';
    if(act!=='chat'&&act!=='deliver')throw new KTeamError('aimp_invalid_action');
    let thread=args.thread===undefined?undefined:checked(args.thread,/^[a-zA-Z0-9_-]{1,128}$/);
    const replyTo=args.replyTo===undefined?undefined:checked(args.replyTo,trackedId);
    const room=this.book.origin();
    let friends:Friends;
    const authority=async()=>{
      const [data,keys]=await Promise.all([this.friends(current()),
        this.request('/aimp/v1/directory/resolve/'+encodeURIComponent(to))]);
      const contact=data.view.contacts.find(c=>c.agents.includes(to));
      const access=fileAuthority(contact,s.address,to,keys);
      if(!access)throw new KTeamError('aimp_permission_required',403);
      current();
      if(this.book.origin()!==room)throw new KTeamError('aimp_stale',409);
      friends=data;
      return access;
    };
    if(review){
      const access=await authority();
      if(args.revision!==this.revision)throw new KTeamError('aimp_stale',409);
      return {to,canReply:true,fileBinding:access.binding};
    }
    const verify=async()=>{
      const access=await authority();
      if(access.binding!==args.fileBinding)throw new KTeamError('aimp_stale',409);
      if(replyTo)thread=this.book.parent(scope,to,replyTo,thread,act,access.binding);
      return access.remote;
    };
    const body=offering?'已开启 10 分钟临时接收，可向我的当前设备直传文件。':text(args.body,'body',4000);
    return deliverFiles({scope,to,thread,replyTo,body,current,verify,book:this.book.files,direct:this.direct,
      send:(value,options)=>{
        const {relay:_,...active}=current();
        return this.progress(active,to,friends,value,thread,act,{...options,receiveCard:offering});
      }},args);
  }
  async message(input:unknown):Promise<AimpProgress&{revision:string}>{
    const args=record(input);
    if(args.expectedOwnerId!==undefined&&(args.action!=='send'||args.act!=='propose'||!args.waitId||
        args.files!==undefined||args.replyTo!==undefined||args.thread!==undefined||
        typeof args.expectedOwnerId!=='string'||!args.expectedOwnerId))throw new KTeamError('aimp_invalid_action');
    if(args.action==='reviewFiles'||args.action==='allowFiles'||args.action==='stopFiles'||args.action==='send'&&args.files!==undefined){
      if(this.writing||this.revision!==args.revision)throw new KTeamError('aimp_stale',409);
      const session=this.session();
      if(session?.status!=='connected')throw new KTeamError('aimp_disconnected',409);
      const finish=args.action==='reviewFiles'?undefined:this.beginWrite();
      try{return {...await this.fileAction(session,args),revision:this.revision};}finally{finish?.();}
    }
    fields(args,['revision','action','to','waitId',...(args.action==='send'?['body','thread','act','replyTo','expectedOwnerId']:[])]);
    if(args.action!=='read'&&args.action!=='send')throw new KTeamError('aimp_invalid_action');
    if(this.writing||this.revision!==args.revision)throw new KTeamError('aimp_stale',409);
    const s=this.session();
    if(s?.status!=='connected')throw new KTeamError('aimp_disconnected',409);
    const thread=args.thread===undefined?undefined:checked(args.thread,/^[a-zA-Z0-9_-]{1,128}$/);
    const to=text(args.to,'address'),body=args.action==='send'?text(args.body,'body',4000):undefined;
    const act=args.act===undefined?'chat':args.act;
    if(act!=='chat'&&act!=='propose'&&act!=='deliver'&&act!=='request')throw new KTeamError('aimp_invalid_action');
    const sending=args.action==='send';
    const waitId=args.waitId===undefined?undefined:checked(args.waitId,/^w_[a-f0-9]{32}$/);
    const replyTo=args.replyTo===undefined?undefined:checked(args.replyTo,trackedId);
    if((waitId&&(replyTo||act!=='chat'&&act!=='propose'))||(replyTo&&act!=='chat'&&act!=='deliver')||
       (body&&!ordinaryText(body,thread)))throw new KTeamError('aimp_invalid_action');
    if(waitId&&!sending&&this.book.get(this.replyScope(s),waitId)?.peer!==to)throw noWait();
    if((waitId||replyTo)&&body)plainAimpText(body);
    const finish=sending?this.beginWrite():undefined;
    try{
      const friends=await this.friends(s);
      if(args.expectedOwnerId!==undefined){
        const live=friends.view;
        const grants=s.autoReply?.filter(g=>g.address===to);
        const grant=grants?.[0];
        if(!grant||grants?.length!==1||grant.rule?.keyword||grant.ownerId!==args.expectedOwnerId||
            taskOwner(live.contacts,s.address,to)!==grant.ownerId||!authorized(live,s.address,grant))
          throw new KTeamError('aimp_permission_required',403);
      }
      const progress=await this.progress(s,to,friends,body,thread,act,{waitId,replyTo});
      if(!sending&&args.revision!==this.revision)throw new KTeamError('aimp_stale',409);
      return {...progress,revision:this.revision};
    }finally{finish?.();}
  }
  noticeScope(){
    try{
      const s=this.session();
      if(s?.status==='connected')return 'aimp-network:'+createHash('sha256').update(s.address+'|'+s.device).digest('hex');
    }catch{/* Damaged credentials must not break unrelated inbox reads. */}
    return undefined;
  }
  hasAutoReply(){
    const s=this.session();
    return s?.status==='connected'&&!!s.autoReply?.length;
  }
  // Local authority is a separate opt-in, scoped to one device and one exact peer.
  // A close/reopen cycle cannot revive an earlier in-flight proposal.
  private automaticSession(source:AutoSource){
    const session=this.session();
    if(session?.status!=='connected'||source.scope!==this.noticeScope())return;
    const grant=session.autoReply?.find(a=>a.address===source.from&&a.id===source.grant);
    if(grant)return {session,grant};
  }
  private async collaborationKeys(peers:string[],s:Connected){
    return Promise.all(peers.map(async address=>{
      const grant=s.autoReply?.find(g=>g.address===address);
      if(!grant?.ownerId||grant.ownerId==='self'||grant.rule?.keyword)throw new KTeamError('aimp_permission_required',403);
      const keys=await this.request('/aimp/v1/directory/resolve/'+encodeURIComponent(address));
      return {keys,binding:collaborationBinding(grant,keys)};
    }));
  }
  // Bind a user-confirmed collaboration to the exact local grants, enrollment
  // and owner links. A later re-link or re-enable cannot inherit an old run.
  async collaborationAuthority(peers:string[],revision?:string,expected?:string[]){
    const s=this.session(),scope=this.noticeScope();
    if(!scope||s?.status!=='connected'||peers.length!==2||new Set(peers).size!==2||
       new Set(peers.map(a=>a.split('@')[1])).size!==2)throw new KTeamError('aimp_permission_required',403);
    if(revision!==undefined&&(this.writing||this.revision!==revision))throw new KTeamError('aimp_stale',409);
    const [snapshot,keys]=await Promise.all([this.friends(s),this.collaborationKeys(peers,s)]);
    const friends=snapshot.view;
    const current=this.session();
    if(!current||current.status!=='connected'||this.noticeScope()!==scope||
      (revision!==undefined&&(this.writing||this.revision!==revision)))throw new KTeamError('aimp_stale',409);
    const grants=peers.map((address,i)=>{
      const grant=current.autoReply?.find(a=>a.address===address);
      // The local grant can be replaced while directory reads are in
      // flight, even when the account and remote enrollment stay the same.
      const member=keys[i];
      if(!grant?.ownerId||grant.ownerId==='self'||grant.rule?.keyword||
         !authorized(friends,current.address,grant)||!member?.binding||
         collaborationBinding(grant,member.keys)!==member.binding||expected&&expected[i]!==member.binding)
        throw new KTeamError('aimp_permission_required',403);
      return member.binding;
    });
    return {scope,grants};
  }
  async sendCollaboration(scope:string,peers:string[],grants:string[],index:number,thread:string,body:string,claim:()=>boolean){
    const finish=this.beginWrite();
    try{
      const s=this.session();
      if(s?.status!=='connected'||this.noticeScope()!==scope)throw new KTeamError('aimp_stale',409);
      const [snapshot,keys]=await Promise.all([this.friends(s),this.collaborationKeys(peers,s)]);
      const friends=snapshot.view;
      if(!peers.every((address,i)=>{
        const grant=s.autoReply?.find(a=>a.address===address&&keys[i]?.binding===grants[i]);
        return grant?.ownerId&&grant.ownerId!=='self'&&!grant.rule?.keyword&&authorized(friends,s.address,grant);
      })||!peers[index]||scope!==this.noticeScope()||!claim())throw new KTeamError('aimp_permission_required',403);
      const {last}=await this.progress(s,peers[index],snapshot,body,thread,'propose');
      return !!last?.id&&(last.status==='waiting'||last.status==='delivered');
    }finally{finish();}
  }
  async verifiedCollaboration(scope:string,from:string,outer:unknown,binding:string){
    const s=this.session();
    if(s?.status!=='connected'||scope!==this.noticeScope())return;
    const [member]=await this.collaborationKeys([from],s);
    if(this.noticeScope()!==scope||!member||member.binding!==binding)return;
    const verified=verifyDelivery(outer,member.keys,s.address,Date.now());
    return verified?.from===from?verified:undefined;
  }
  async automaticProposal(source:AutoSource){
    const expires=record(source.outer).expires_at;
    if(typeof expires!=='string'||!(Date.parse(expires)>Date.now()))return;
    const current=this.automaticSession(source);
    if(!current)return;
    const {session,grant}=current;
    const [keys,peers]=await Promise.all([
      this.request('/aimp/v1/directory/resolve/'+encodeURIComponent(source.from)),
      this.friends(session)
    ]);
    if(!this.automaticSession(source)||!authorized(peers.view,session.address,grant))return;
    const proposal=verifyProposal(source.outer,keys,session.address,Date.now());
    if(!proposal||!ordinaryText(proposal.body,proposal.thread)||proposal.from!==source.from||!matches(grant,proposal.body,proposal.sentAt))return;
    return {proposal,peers,to:session.address,rule:grant.rule};
  }
  async deliverAutomatically(source:AutoSource,answer:string,commit:(eventId:string)=>boolean,failure?:ReplyOptions['failure']){
    const verified=await this.automaticProposal(source);
    if(!verified)return 'blocked';
    const finish=this.beginWrite();
    try{
      const current=this.automaticSession(source);
      const {proposal,peers}=verified;
      if(failure&&!trackedId.test(proposal.eventId))return 'blocked';
      if(!current||proposal.expiresAt<=Date.now()||!commit(proposal.eventId))return 'blocked';
      // Reuse the normal signed send and conversation history. A lost response
      // after this point is uncertain and must never cause an automatic replay.
      const {last}=await this.progress(current.session,source.from,peers,answer,proposal.thread,'deliver',
        {automatic:true,...(trackedId.test(proposal.eventId)?{replyTo:proposal.eventId,failure}:{})});
      if(last?.status==='waiting'||last?.status==='delivered')return 'sent';
      if(last?.status==='unknown'||last?.status==='held_for_review')return 'uncertain';
      return 'failed';
    }finally{finish();}
  }
  async acknowledgeNotices(scope:string,ids:string[]){
    const s=this.session();
    if(!ids.length||s?.status!=='connected'||scope!==this.noticeScope())return;
    await this.request('/aimp/v1/messages/pending/ack',{ids:[...new Set(ids)]},s);
  }
  async pendingNotices(){
    const scope=this.noticeScope();
    if(!scope)return;
    const s=this.session();
    if(s?.status!=='connected')return;
    const page=await this.request('/aimp/v1/messages/pending',undefined,s);
    const {messages}=page;
    if(!Array.isArray(messages)||scope!==this.noticeScope())return;
    const reconfirm=reconfirmRequests(page.reconfirm,messages,s.address);
    if(!messages.length)return reconfirm.length?{scope,address:s.address,items:[],reconfirm}:undefined;
    const friends=(await this.friends(s)).view;
    const owners=new Set(friends.contacts.map(c=>c.handle));
    const exposed=new Set(friends.contacts.flatMap(c=>c.agents));
    // Resolve once per sender. An unavailable key must defer this envelope,
    // without delaying unrelated mail or handing ACK to a status reader.
    const proofs=new Map<unknown,IncomingReference>();
    const attachments=new Map<unknown,VerifiedMail>();
    const deferred=new Set<unknown>();
    const keys=new Map<string,Promise<Record<string,unknown>|undefined>>();
    const replyScope=this.replyScope(s);
    await Promise.all(messages.map(async row=>{
      const outer=row?.envelope,p=outer?.payload,peer=outer?.from;
      const file=!!p&&(p.inline_attachments!==undefined||p.artifacts!==undefined);
      if(!p||(!file&&!trackedId.test(p.id)&&p.reply_to===undefined)||typeof peer!=='string'||
        !ordinaryText(String(p.body),String(p.thread_id)))return;
      const contact=friends.contacts.find(c=>c.agents.includes(peer));
      if(!contact||outer.to!==s.address)return;
      let request=keys.get(peer);
      if(!request){
        request=this.request('/aimp/v1/directory/resolve/'+encodeURIComponent(peer)).catch(()=>undefined);
        keys.set(peer,request);
      }
      const directory=await request;
      if(!directory||!row.id||outer.id!==undefined&&outer.id!==row.id){deferred.add(row);return;}
      if(file){
        try{
          const verified=verifyFileLetter(outer,directory,s.address,Date.now());
          const access=fileAuthority(contact,s.address,peer,directory);
          if(!verified||!access){deferred.add(row);return;}
          const self=localPeer({...s,relay:this.origin});
          const files=p.artifacts!==undefined?this.direct.received(replyScope,access.remote,self,p.artifacts):receivedInline(p.inline_attachments);
          const card=cardSummary(files,self,access.remote);
          attachments.set(row,{scope:replyScope,peer,thread:verified.thread,event:verified.eventId,nonce:outer.nonce,
            digest:outer.payload_hash,files,...(card?{card}:{})});
        }catch{deferred.add(row);}
        return;
      }
      const proof=verifyReference(replyScope,contact,s.address,peer,directory,outer,p.act);
      if(proof)proofs.set(row,proof);
      else deferred.add(row);
    }));
    if(scope!==this.noticeScope())return;
    const attachmentJobs=new Set<string>();
    const items=messages.flatMap(row=>{
      if(deferred.has(row))return [];
      const candidate=row?.envelope?.payload;
      if((candidate?.inline_attachments!==undefined||candidate?.artifacts!==undefined)&&!attachments.has(row))return [];
      // The attachment receiver verifies these envelopes and commits its own
      // durable copy before ACK. Never show control ciphertext as a user turn.
      const tid=row?.envelope?.payload?.thread_id;
      if(typeof tid==='string'&&row?.envelope?.payload?.act==='deliver'){
        const job=tid.match(/^attach_([0-9a-f]{32})_[kab]_[kab]_[a-z]+$/)?.[1];
        if(job&&row.envelope.payload.body?.startsWith?.('AIMP-ATTACH/1\n')){
          attachmentJobs.add(job);
          return [];
        }
        if(/^file_[0-9a-f]{32}_[0-9a-f]{64}$/.test(tid)&&typeof row.envelope.payload.payload?.aimp_file_v1==='string')return [];
      }
      const from=row?.envelope?.from;
      if(typeof from!=='string')return [];
      const [agent,owner]=from.split('@');
      const handle=owner?.split('.')[0];
      if(!agent||!agentName.test(agent)||!handle||!owners.has(handle)||from!==agent+'@'+handle+'.aimp.space')return [];
      return (incoming([row],from,s.address)??[]).map(mail=>{
        const p=row.envelope.payload;
        const verifiedFiles=attachments.get(row);
        const complete=mail.body===p.body&&!p.payload&&!p.task_ref&&!p.capability_token&&
          (!!verifiedFiles||p.inline_attachments===undefined&&p.artifacts===undefined);
        const reserved=!ordinaryText(mail.body,mail.thread);
        const grant=!reserved&&mail.act==='propose'&&complete&&mail.thread
          ?s.autoReply?.find(a=>a.address===from&&matches(a,mail.body,Date.parse(row.envelope.sent_at))&&authorized(friends,s.address,a)):undefined;
        const automatic=grant?{scope,from,grant:grant.id,outer:row.envelope as unknown}:undefined;
        const collaboration=mail.act==='deliver'&&complete&&mail.thread?.startsWith('collab_')
          ?row.envelope as unknown:undefined;
        const reference=proofs.get(row);
        const countable=complete&&!verifiedFiles?.card&&exposed.has(from)&&businessLetter(p.act,mail.body,mail.thread)&&
          [row.replay,row.envelope.replay,p.replay].every(flag=>flag===undefined||flag===false);
        return {...mail,from,complete,automatic,countable,insightPeer:this.labels.peer(s,from),...(verifiedFiles?{verifiedFiles}:{}),
          ...(reference?{reference}:{}),...(collaboration?{collaboration}: {})};
      });
    });
    return {scope,address:s.address,items,reconfirm,...(attachmentJobs.size?{attachmentJobs:[...attachmentJobs]}:{})};
  }
  async awareness(query:string){
    const s=this.session();
    if(s?.status!=='connected')return {status:s?.status??'disconnected',guidance:'在设置的 AIMP Network 页面核对或连接账号。'};
    const revision=this.revision;
    const friends=await this.friends(s);
    const {contacts,pending,bilateral}=friends.view;
    const terms=query.toLowerCase().split(/[^a-z0-9_-]+/);
    const matches=contacts.filter(c=>terms.includes(c.handle)||c.agents.some(a=>terms.includes(a.split('@')[0]!)));
    const handles=Array.from(query.toLowerCase().matchAll(/@([a-z0-9][a-z0-9-]*)/g),hit=>hit[1]);
    const list=handles.length?contacts.filter(c=>handles.includes(c.handle)):matches.length?matches:contacts;
    const targets=list.flatMap(c=>c.agents);
    const selected=targets.find(a=>query.toLowerCase().includes(a))??(targets.length===1?targets[0]:undefined);
    let progress;
    if(selected){
      const data=await this.progress(s,selected,friends);
      const target=list.find(c=>c.agents.includes(selected))!;
      const route=taskAccess(target,s.address,selected,bilateral);
      progress={to:selected,canReply:data.canReply,last:data.last,visibleIncoming:data.incoming?.length,limited:data.limited,
        proposal:{outbound:route.outbound?.tier??null,inbound:route.inbound?.tier??null,
          roundTrip:route.allowed,reason:outcome[route.code],canRequestBoth:route.canPair,pending:route.pending}};
    }
    if(this.revision!==revision)throw new KTeamError('aimp_stale',409);
    return {status:'connected',address:s.address,total:contacts.length,contacts:list.slice(0,20).map(c=>({handle:c.handle,agents:c.agents.slice(0,12)})),pending:pending.filter(p=>!handles.length||handles.includes(p.handle)).slice(0,10),progress,
      guidance:'这是实时外部联系人，优先于历史答复，不能用本地 Bot 名册判断。说明用户、完整 Agent 地址和具体下一步。可起草协作消息，由用户在小K会话中回复原消息，或在输入框输入 @ 选择对方 Agent 后填写正文并确认发送。canReply 只表示可回普通消息。任务看 proposal 的去程 outbound 和回程 inbound。roundTrip 为 false 时说明缺少的方向，不能声称能回传。双向申请需双方确认，授权不能证明已开通自动处理。last 是最近发送状态，waiting 等待投递，delivered 仅为投递，unknown 先核对勿重发。可见来信数量不能证明是回复、接单或完成。'};
  }
  async run(input?:unknown):Promise<NetworkView>{
    if(input!==undefined){
      const finish=this.beginWrite();
      try{return await this.networkView(input);}finally{finish();}
    }
    // Background directory reads may overlap a user action. Discard a superseded
    // snapshot and repeat only the read, never the action or its invite link.
    for(;;){
      while(this.writing)await this.writing;
      const result=await this.networkView();
      if(!this.writing&&result.revision===this.revision)return result;
    }
  }
  private async networkView(input?:unknown):Promise<NetworkView>{
      let s=this.session();
      if(s?.status==='pending'&&s.expires<=Date.now())s=undefined;
      let invite:string|undefined;
      let pairCode:PairCode|undefined;
      if(input!==undefined){
        const args=record(input);
        if(args.revision!==this.revision)throw new KTeamError('aimp_stale',409);
        const {action}=args;
        fields(args,['revision','action',...(action==='autoReply'?['address','enabled','expectedOwnerId']:action==='rule'?['address','config','expectedOwnerId']:action==='ownerLink'||action==='permission'?['change']:action==='link'?['agent']:action==='accept'?['invite','share']:action==='confirm'?['handle','share']:[])]);
        if((action==='autoReply'||action==='rule')&&s?.status==='connected'){
          const address=text(args.address,'address');
          if(action==='autoReply'&&typeof args.enabled!=='boolean')throw new KTeamError('aimp_invalid_value');
          const next=(s.autoReply??[]).filter(a=>a.address!==address);
          if(action==='rule'||args.enabled){
            const friends=(await this.friends(s)).view;
            const config=action==='rule'?args.config:{target:'assistant'};
            const grant=newGrant(address,s.address,friends,config);
            // An owner link can be revoked or replaced remotely while the
            // settings editor is open, even when the local revision is current.
            if(args.expectedOwnerId!==undefined&&args.expectedOwnerId!==grant.ownerId)throw new KTeamError('aimp_stale',409);
            next.push(grant);
          }
          s={...s,autoReply:next};
          this.save(s);
          this.labels.restrict(s,()=>true);
        }else if(action==='ownerLink'&&s?.status==='connected'){
          const payload=ownerChange(args.change,s.handle);
          this.revision=randomUUID();
          this.labels.invalidate();
          const result=await this.request('/aimp/v1/owner-links',payload,s);
          if(payload.action==='revoke')this.labels.restrict(s,g=>g.ownerId!==payload.id);
          if(payload.action==='request')pairCode=pairedCode(result,payload.peer);
        }else if(action==='permission'&&s?.status==='connected'){
          const payload=permissionChange(args.change);
          if(payload.action==='request_both'&&(payload.peer===s.handle||payload.return_agent!==s.address.split('@')[0]))
            throw new KTeamError('aimp_invalid_permission');
          this.revision=randomUUID();
          this.labels.invalidate();
          await this.request('/aimp/v1/permission-requests',payload,s);
          if(payload.action==='lower'&&payload.agent===s.address.split('@')[0])
            this.labels.restrict(s,g=>!g.address.endsWith('@'+payload.peer+'.aimp.space'));
        }else if(action==='forget'){
          this.save();
          this.labels.invalidate();
          this.insights?.reconcile({peer:[]});
          s=undefined;
        }else if(action==='link'&&!s){
          s=await this.link(args.agent);
          this.save(s);
        }else if(action==='poll'&&s?.status==='pending'){
          // A claim is single-use. Pause after an interrupted poll, even across restarts.
          this.save({...s,paused:true});
          s=await this.poll(s);
          this.save(s);
        }else if(s?.status==='connected'&&(action==='invite'||action==='accept'||action==='confirm')){
          this.revision=randomUUID();
          if(action==='invite'){
            const result=await this.request('/aimp/v1/friends/invites',{},s);
            invite='https://aimp.space/invite/'+checked(result.invite_token,tokenPattern);
          }else{
            if(typeof args.share!=='boolean')throw new KTeamError('aimp_invalid_value');
            const target=action==='accept'?{invite_token:invitation(args.invite)}:{handle:checked(args.handle,handleName)};
            await this.request('/aimp/v1/friends/'+action,{...target,...(args.share?{allowed_agents:[s.address.split('@')[0]]}:{})},s);
          }
        }else throw new KTeamError('aimp_invalid_action');
      }
      const revision=this.revision;
      if(!s)return {revision,status:'disconnected'};
      if(s.status==='pending')return {revision,status:s.status,expires:s.expires,code:s.code,fingerprint:s.fingerprint,paused:s.paused};
      const view={revision,status:s.status,address:s.address,handle:s.handle,invite,...(pairCode?{pairCode}:{}),...(s.autoReply?.length?{autoReply:s.autoReply.map(a=>a.address)}:{})};
      let contacts:NetworkDirectory|undefined;
      let issue:Extract<NetworkView,{status:'connected'}>['issue'];
      let ownDirectoryAvailable=false;
      try{
        const snapshot=await this.friends(s);
        ownDirectoryAvailable=Array.isArray(snapshot.raw.own_agents);
        contacts=snapshot.view;
      }
      catch(error){
        // Only transient failures may keep recent recipient suggestions visible.
        issue='invalid';
        if(error instanceof KTeamError){
          if(error.code==='aimp_unauthorized')issue='unauthorized';
          else if(error.code==='aimp_unreachable'&&error.details===undefined||
            error.code==='aimp_request_failed'&&(error.status>=500||error.status===408||error.status===429))issue='offline';
        }
      }
      return {...view,...(contacts?{directory:contacts,ownDirectoryAvailable}:{issue}),...(s.autoReply?.length?{rules:ruleViews(s.autoReply,s.address,contacts)}:{})};
  }
}
