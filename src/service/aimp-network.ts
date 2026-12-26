import {createHash, generateKeyPairSync, randomBytes, randomUUID, sign} from 'node:crypto';
import {existsSync, readFileSync, rmSync} from 'node:fs';
import {join} from 'node:path';
import {fields, KTeamError, record, text} from '../errors.js';
import type {NetworkDirectory, NetworkView} from '../protocol/aimp-network.js';
import {writeFileAtomicallySync} from '../runtime/connector-files.js';

const relay='https://relay.aimp.space';
const agentName=/^[a-z0-9][a-z0-9_-]{0,62}$/;
const handleName=/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const tokenPattern=/^frd_[a-f0-9]{48}$/;
type Session={key:string; fingerprint:string} & (
  | {status:'pending'; secret:string; code:string; expires:number; paused:boolean}
  | {status:'connected'; device:string; address:string; handle:string}
);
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
function directory(data:Record<string,unknown>,self:string):NetworkDirectory{
  if(!Array.isArray(data.friends))throw new KTeamError('aimp_invalid_directory');
  const result:NetworkDirectory={contacts:[],pending:[]};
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
      result.contacts.push({handle,agents:[...addresses].sort()});
      seen.add(handle);
    }
  }
  result.contacts.sort((a,b)=>a.handle.localeCompare(b.handle));
  return result;
}

// Only this host owns the device credential. Contacts and grants remain relay-owned.
export class AimpNetwork{
  private readonly file:string;
  private revision:string=randomUUID();
  private busy=false;
  constructor(root:string,private readonly origin=relay){
    if(origin!==relay&&!/^http:\/\/127\.0\.0\.1:\d+$/.test(origin))throw new KTeamError('aimp_invalid_relay');
    this.file=join(root,'aimp-network.json');
  }
  private save(session?:Session){
    if(session)writeFileAtomicallySync(this.file,JSON.stringify(session));
    else rmSync(this.file,{force:true});
    this.revision=randomUUID();
  }
  private async request(path:string,body?:object,session?:Extract<Session,{status:'connected'}>){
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
    const response=await fetch(this.origin+path,{method,headers,body:raw||undefined,redirect:'error',signal:AbortSignal.timeout(6000)})
      .catch(()=>{throw new KTeamError('aimp_unreachable',503);});
    if(!response.ok){
      void response.body?.cancel();
      throw new KTeamError(response.status===401?'aimp_unauthorized':'aimp_request_failed',response.status);
    }
    const chunks:Buffer[]=[];
    let size=0;
    for await(const chunk of response.body!){
      size+=chunk.length;
      if(size>2_000_000)throw new KTeamError('aimp_invalid_response');
      chunks.push(Buffer.from(chunk));
    }
    return record(JSON.parse(Buffer.concat(chunks).toString()));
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
  async run(input?:unknown):Promise<NetworkView>{
    if(this.busy)throw new KTeamError('aimp_busy',409);
    this.busy=true;
    try{
      let s:Session|undefined=existsSync(this.file)?JSON.parse(readFileSync(this.file,'utf8')):undefined;
      if(s?.status==='pending'&&s.expires<=Date.now())s=undefined;
      let invite:string|undefined;
      if(input!==undefined){
        const args=record(input);
        if(args.revision!==this.revision)throw new KTeamError('aimp_stale',409);
        const {action}=args;
        fields(args,['revision','action',...(action==='link'?['agent']:action==='accept'?['invite','share']:action==='confirm'?['handle','share']:[])]);
        if(action==='forget'){
          this.save();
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
      const view={revision,status:s.status,address:s.address,handle:s.handle,invite};
      try{return {...view,directory:directory(await this.request('/aimp/v1/friends',undefined,s),s.handle)};}
      catch(error){return {...view,issue:error instanceof KTeamError&&error.code==='aimp_unauthorized'?'unauthorized':'offline'};}
    }finally{this.busy=false;}
  }
}
