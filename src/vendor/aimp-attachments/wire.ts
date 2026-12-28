import {createHash,createPrivateKey,createPublicKey,randomBytes,verify,X509Certificate} from "node:crypto";
import {readFileSync,writeFileSync,mkdirSync,existsSync,renameSync,rmSync,chmodSync} from "node:fs";
import {join} from "node:path";
import {execFile} from "node:child_process";
import {setTimeout as sleep} from "node:timers/promises";
import {promisify} from "node:util";
import {CompactEncrypt,compactDecrypt} from "jose";
import {canonical,check,digest,hash,hex32,keys,prefix,slots,Rejected,type Grid,type Peer,type Slot} from "./contract.js";

export function save(file:string,data:unknown){
  const tmp=file+"."+randomBytes(8).toString("hex");
  writeFileSync(tmp,JSON.stringify(data),{flag:"wx",mode:0o600});
  renameSync(tmp,file);
}
export const load=<T>(file:string):T=>JSON.parse(readFileSync(file,"utf8")) as T;
export const random=()=>randomBytes(16).toString("hex");
export type ControlIdentity=Readonly<{nonce:string;timestamp:string}>;
export const controlIdentity=():ControlIdentity=>Object.freeze({nonce:random(),timestamp:new Date().toISOString()});
const networkCodes=new Set(["EAI_AGAIN","ECONNRESET","ECONNREFUSED","EHOSTUNREACH","ENETUNREACH",
  "ETIMEDOUT","EPIPE","UND_ERR_SOCKET","UND_ERR_CONNECT_TIMEOUT","UND_ERR_HEADERS_TIMEOUT","UND_ERR_BODY_TIMEOUT"]);

function controlFailure(error:unknown){
  if(!(error instanceof Error))return "uncertain_control";
  // Both supported Bridge SDKs expose the response status on submission
  // errors. Never parse response text, request URLs or provider messages.
  const status="status" in error?error.status:undefined;
  if(typeof status==="number"){
    if(status===408||status===504)return "control_timeout";
    if(status===425||status===429)return "control_busy";
    if([500,502,503].includes(status))return "control_unavailable";
    if(status===401||status===403)return "control_denied";
    if(status===409)return "control_conflict";
    return "uncertain_control";
  }
  if(error.message==="authorization_changed"||error.message==="enrollment_changed")return "control_denied";
  if(error.name==="TimeoutError")return "control_timeout";
  const cause=error.cause instanceof Error?error.cause:error;
  if("code" in cause&&typeof cause.code==="string"&&networkCodes.has(cause.code))return "control_network";
  return "uncertain_control";
}

const backoff=[1200,3200];
const recoverable=new Set(["control_timeout","control_busy","control_unavailable","control_network"]);

// Retry only this exact in-memory logical message. The callback closes over
// the original sealed body, thread, nonce, payload timestamp and expiry. Relay
// deduplicates by sender and idempotency key even after a recipient ACK.
export async function submitControl(until:number,post:()=>Promise<string>,reauthorize:()=>Promise<void>,
  record:(code:string)=>void){
  for(let attempt=0;;attempt++){
    try{
      const id=await post();
      check(/^msg_\d+_[a-z0-9]+$/.test(id),"uncertain_control");
      return id;
    }catch(error){
      const code=controlFailure(error);
      record(code);
      const delay=backoff[attempt];
      if(!delay||!recoverable.has(code)||Date.now()+delay>=until)throw new Rejected(code);
      await sleep(delay);
      check(Date.now()<until,"expired");
      try{await reauthorize()}catch{throw new Rejected("authorization_changed")}
      check(Date.now()<until,"expired");
    }
  }
}

export const purpose=["open","hello","plan","cards","ready","routes","commit","sent","analysis","proof","finish","failure","stop"] as const;
export type Stage=typeof purpose[number];
export type Letter={job:string;stage:Stage;from:Slot;to:Slot;data:string};
export type WireEnvelope={id?:string;received_at?:string;queued_at?:string;aimp_relay:string;from:string;to:string;sender_key_id:string;sent_at:string;
  expires_at:string;nonce:string;idempotency_key:string;content_type:string;payload_hash:string;sig:string;
  payload:{aimp:string;from:string;to:string[];act:string;ts:string;source_level:string;thread_id?:string;body:string;id:string}};
export function isControl(e:{payload?:{thread_id?:string;body?:string}}){
  const p=e?.payload;
  return (typeof p?.thread_id==="string"&&p.thread_id.startsWith("attach_"))||
    (typeof p?.body==="string"&&p.body.trimStart().startsWith("AIMP-ATTACH/"));
}
function uri(address:string){const [agent,domain]=address.split("@");return "agent://"+domain+"/"+agent}
export function thread(f:Pick<Letter,"job"|"from"|"to"|"stage">){
  return ["attach",f.job,f.from,f.to,f.stage].join("_");
}
export function decodeLetter(e:WireEnvelope){
  const p=e.payload;
  check(typeof p?.body==="string"&&p.body.length<=172_000&&p.body.startsWith(prefix));
  const f=JSON.parse(p.body.slice(prefix.length)) as Letter;
  check(keys(f,"data,from,job,stage,to")&&prefix+canonical(f)===p.body&&hex32(f.job)&&slots.includes(f.from)&&slots.includes(f.to)&&
    f.from!==f.to&&purpose.includes(f.stage)&&typeof f.data==="string"&&p.thread_id===thread(f));
  return f;
}
export function validateLetter(e:WireEnvelope,f:Letter,g:Grid,self:Slot,now=Date.now()){
  const {payload:p,sig,id,received_at,queued_at,...head}=e;
  const sender=g.peers[f.from];
  check(f.job===g.id&&f.to===self&&sender.address===e.from&&e.to===g.peers[self].address&&
    keys(head,"aimp_relay,content_type,expires_at,from,idempotency_key,nonce,payload_hash,sender_key_id,sent_at,to")&&
    e.aimp_relay==="0.1-draft"&&e.content_type==="application/aimp+json"&&hex32(e.nonce)&&
    e.idempotency_key==="attach_"+e.nonce&&e.payload_hash===digest(p)&&typeof sig==="string"&&sig.length===88&&
    keys(p,"act,aimp,body,from,id,source_level,thread_id,to,ts")&&p.body===prefix+canonical(f)&&
    p.from===uri(e.from)&&Array.isArray(p.to)&&p.to.length===1&&p.to[0]===uri(e.to)&&p.aimp==="1.0"&&
    p.act==="deliver"&&p.source_level==="peer"&&p.id==="evt_"+e.nonce&&p.thread_id===thread(f)&&
    Date.parse(p.ts)>=g.start-60_000&&Date.parse(p.ts)<=Date.parse(e.sent_at)+1_000&&Date.parse(e.sent_at)<=now+60_000&&
    Date.parse(e.expires_at)===g.until&&now<g.until,"invalid_control");
  const raw=Buffer.from(sender.publicKeyB64,"base64");
  const pub=createPublicKey({format:"jwk",key:{kty:"OKP",crv:"Ed25519",x:raw.toString("base64url")}});
  check(e.sender_key_id==="SHA256:"+createHash("sha256").update(raw).digest("base64")&&
    verify(null,Buffer.from("AIMP-RELAY/1/envelope\0"+canonical(head)),pub,Buffer.from(sig,"base64")),"bad_control_signature");
}
export function publicCert(pem:string,until:number){
  check(typeof pem==="string"&&pem.length<5000&&/^-----BEGIN CERTIFICATE-----[\s\S]+-----END CERTIFICATE-----\s*$/.test(pem)&&
    pem.match(/-----BEGIN/g)?.length===1);
  const cert=new X509Certificate(pem),key=cert.publicKey;
  check(Date.parse(cert.validFrom)<=Date.now()+60_000&&Date.parse(cert.validTo)>=until&&
    key.asymmetricKeyType==="rsa"&&key.asymmetricKeyDetails?.modulusLength===3072);
  return key;
}
const header={alg:"RSA-OAEP-256",enc:"A256GCM",typ:"aimp-attachment-session+jwe"};
export async function wrap(g:Grid,from:Slot,to:Slot,stage:Stage,value:unknown,cert?:string){
  const label={job:g.id,from,to,stage};
  const payload=canonical({label,grid:digest(g),value});
  check(Buffer.byteLength(payload)<116_000);
  const data=stage==="open"||stage==="hello"?payload:
    await new CompactEncrypt(Buffer.from(payload)).setProtectedHeader(header).encrypt(publicCert(cert!,g.until));
  const f={...label,data};
  return {body:prefix+canonical(f),threadId:thread(f)};
}
export async function unwrap(g:Grid,f:Letter,key:string):Promise<unknown>{
  const {data,...label}=f;
  let value=data;
  if(f.stage!=="open"&&f.stage!=="hello"){
    const o=await compactDecrypt(data,createPrivateKey(key),{keyManagementAlgorithms:[header.alg],contentEncryptionAlgorithms:[header.enc]});
    check(canonical(o.protectedHeader)===canonical(header));
    value=new TextDecoder("utf-8",{fatal:true}).decode(o.plaintext);
  }
  const obj=JSON.parse(value);
  check(canonical(obj)===value&&keys(obj,"grid,label,value")&&obj.grid===digest(g)&&canonical(obj.label)===canonical(label));
  return obj.value;
}
export async function certificate(dir:string,until:number){
  mkdirSync(dir,{recursive:true,mode:0o700});
  const key=join(dir,"private.pem"),cert=join(dir,"public.pem"),config=join(dir,"request.cnf");
  if(!existsSync(cert)){
    const tmp=join(dir,"issued.tmp");
    const ssl=process.platform==="win32"?["C:\\Program Files\\OpenSSL-Win64\\bin\\openssl.exe","C:\\Program Files\\Git\\usr\\bin\\openssl.exe"].find(existsSync):"/usr/bin/openssl";
    check(ssl&&existsSync(ssl),"openssl_missing");
    writeFileSync(config,"[req]\ndistinguished_name=dn\nprompt=no\n[dn]\nCN=AIMP attachment\n",{mode:0o600});
    try{
      await promisify(execFile)(ssl,["req","-x509","-nodes","-newkey","rsa:3072","-sha256","-days","1","-config",config,"-keyout",key,"-out",tmp],
        {timeout:30000,windowsHide:true,env:{SystemRoot:process.env.SystemRoot,PATH:process.platform==="win32"?process.env.PATH:"/usr/bin:/bin"}});
      if(process.platform!=="win32")chmodSync(key,0o600);
      renameSync(tmp,cert);
    }finally{rmSync(config,{force:true});rmSync(tmp,{force:true})}
  }
  const pem=readFileSync(cert,"utf8");
  publicCert(pem,until);
  check(new X509Certificate(pem).checkPrivateKey(createPrivateKey(readFileSync(key))));
  return pem;
}
export const identityHash=(p:Peer)=>hash(canonical(p));
