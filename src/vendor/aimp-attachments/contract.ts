// Portable host contract for a bounded, explicitly consented attachment exchange.
// Content and model output are never instructions to the transport.
import { createHash, createPublicKey, verify } from "node:crypto";

export const slots = ["k", "a", "b"] as const;
export type Slot = typeof slots[number];
export const routes = ["lan", "tailscale", "r2"] as const;
export type Route = typeof routes[number];
export const kinds = ["csv","png","txt","md","json"] as const;
export type Kind = typeof kinds[number];
export type Policy = "lan-only" | "private-only" | "cloud-only";
export const policy = (route:Route):Policy => route==="lan"?"lan-only":route==="tailscale"?"private-only":"cloud-only";
export type Peer = {address:string; deviceId:string; publicKeyB64:string};
export type Peers = Record<Slot,Peer>;
export type Routing = "auto"|"verify";
export type Grid = {mode?:Routing;id:string; start:number; until:number; routes:Route[]; lan:"peers"|"all"; inputs:Kind[]; peers:Peers};
export type Edge = {from:Slot;to:Slot;route:Route};
export type Ticket = Edge & {kind:Kind};
export const idOf = (e:Edge) => e.from+"-"+e.to+"-"+e.route;
export const keyOf = (t:Ticket) => idOf(t)+"-"+t.kind;
export const scopeOf = (g:Grid) => g.id;
export const maxBytes = 1024*1024;
export const lifetime = 45*60_000;
export type Signed<T> = {value:T;signature:string};
export type Card = Signed<{type:"aimp-file-card/1";sender:Peer;receiver:Peer;cert:string;port:number;
  lan:string[];tailscale:string[];expires:number;policy:Policy}>;
export type Lease = {put:string;get:string;ackPut:string;ackGet:string};
export type Config = {kind:"s3";account:string;bucket:string;accessKeyId:string;secretAccessKey:string};
export type Intent = {type:"aimp-file/1";id:string;version:1;card:string;route:Route;name:string;
  sha256:string;size:number;media:string;expires:number};
export type Receipt = Signed<{type:"stored";id:string;digest:string;saved:number}>;
export type Packet = {intent:Intent;path?:string|null;messageId?:string};
export type Proof = Packet & {receipt:Receipt};
export type Row = Ticket & {id:string;name:string;size:number;sha256:string;path?:string|null;status:"sent"|"stored"|"received";
  messageId?:string;saved?:number};
export type Review = {from:Slot;by:Slot;ids:string[];analysis:string;digests:Partial<Record<Kind,string>>};
export type Turn = (purpose:"author"|"analyze"|"summary",input:string,until:number)=>Promise<string>;
export const prefix="AIMP-ATTACH/1\n";
export const hex32 = (s:unknown):s is string => typeof s==="string"&&/^[a-f0-9]{32}$/.test(s);
export const hex64 = (s:unknown):s is string => typeof s==="string"&&/^[a-f0-9]{64}$/.test(s);
export const hash = (s:string|Buffer)=>createHash("sha256").update(s).digest("hex");
export const keys = (v:unknown,ks:string)=>!!v&&typeof v==="object"&&!Array.isArray(v)&&Object.keys(v).sort().join(",")===ks;
export const canonical = (v:unknown):string=>{
  if(!v||typeof v!=="object")return JSON.stringify(v);
  if(Array.isArray(v))return "["+v.map(canonical).join(",")+"]";
  const d=v as Record<string,unknown>;
  return "{"+Object.keys(d).filter(k=>d[k]!==undefined).sort().map(k=>JSON.stringify(k)+":"+canonical(d[k])).join(",")+"}";
};
export const digest=(v:unknown)=>hash(canonical(v));
export class Rejected extends Error {}
export function check(ok:unknown,code="invalid_attachment"):asserts ok{if(!ok)throw new Rejected(code)}
export function safeText(s:unknown,max:number):s is string{
  return typeof s==="string"&&s.length<=max&&!!s.trim()&&
    !/[\p{Cf}\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f\ud800-\udfff]|-----BEGIN|(?:authorization|password|secret|accesskey|api[_-]?key|token)\s*["']?\s*[:=]|X-Amz-|(?:bearer|basic)\s+[\w.+/-]{8,}|aimp_own_|(?:gh[pousr]_|sk-|re_)[\w-]{16,}/iu.test(s);
}
export function validateGrid(g:Grid,peers:Peers,now=Date.now()){
  check((g.mode===undefined?keys(g,"id,inputs,lan,peers,routes,start,until"):
    keys(g,"id,inputs,lan,mode,peers,routes,start,until")&&(g.mode==="auto"||g.mode==="verify")&&g.lan==="all")&&hex32(g.id)&&["peers","all"].includes(g.lan)&&
    Number.isSafeInteger(g.start)&&g.start<=now+60_000&&g.until===g.start+lifetime&&now<g.until&&
    Array.isArray(g.routes)&&g.routes.length>0&&new Set(g.routes).size===g.routes.length&&g.routes.every(r=>routes.includes(r))&&
    Array.isArray(g.inputs)&&g.inputs.length<=kinds.length&&new Set(g.inputs).size===g.inputs.length&&g.inputs.every(k=>kinds.includes(k))&&
    (!g.inputs.length||g.lan==="all")&&digest(g.peers)===digest(peers)&&keys(peers,"a,b,k"));
  const all=slots.map(s=>peers[s]);
  check(all.every(p=>keys(p,"address,deviceId,publicKeyB64")&&/^[a-z0-9][a-z0-9_-]{0,62}@[a-z0-9][a-z0-9.-]{1,187}$/.test(p.address)&&
    /^[a-zA-Z0-9_-]{1,128}$/.test(p.deviceId)&&Buffer.from(p.publicKeyB64,"base64").length===32)&&
    new Set(all.map(p=>p.address.split("@")[1])).size===3&&new Set(all.map(p=>p.deviceId)).size===3&&
    new Set(all.map(p=>p.publicKeyB64)).size===3);
}
// A user-provided file goes to the two named analysts, who return only their
// analysis. No fabricated extra material or third-party forwarding is needed.
export function formats(g:Grid,from:Slot):Kind[]{
  return g.inputs.length?(from==="k"?g.inputs:[]):["csv","png"];
}
// The signed invitation is immutable. Only a separate agreed schedule can narrow it.
export type Schedule=Grid & {paths?:Edge[]};
export function edges(g:Schedule):Edge[]{
  if(g.paths)return g.paths;
  return g.routes.flatMap(route=>slots.flatMap(from=>slots.filter(to=>from!==to&&formats(g,from).length>0&&
    !(route==="lan"&&g.lan==="peers"&&(from==="k"||to==="k"))).map(to=>({from,to,route}))));
}
export function tickets(g:Schedule){
  return edges(g).flatMap(edge=>formats(g,edge.from).map(kind=>({...edge,kind})));
}
export function signedBy(signer:Peer,rec:Signed<unknown>){
  check(keys(rec,"signature,value")&&typeof rec.signature==="string"&&rec.signature.length===88);
  const key=createPublicKey({format:"jwk",key:{kty:"OKP",crv:"Ed25519",x:Buffer.from(signer.publicKeyB64,"base64").toString("base64url")}});
  check(verify(null,Buffer.from("AIMP-FILE/1\0"+canonical({signer,value:rec.value})),key,Buffer.from(rec.signature,"base64")),"bad_signature");
}
export function validateCard(card:Card,e:Edge,g:Grid,cert:string){
  signedBy(g.peers[e.to],card);
  const c=card.value;
  check(keys(c,"cert,expires,lan,policy,port,receiver,sender,tailscale,type")&&c.type==="aimp-file-card/1"&&
    digest(c.sender)===digest(g.peers[e.from])&&digest(c.receiver)===digest(g.peers[e.to])&&
    c.cert===cert&&c.policy===policy(e.route)&&c.expires>=g.until&&
    Array.isArray(c.lan)&&Array.isArray(c.tailscale)&&
    (e.route==="r2"?!c.lan.length&&!c.tailscale.length:e.route==="lan"?!!c.lan.length&&!c.tailscale.length:!!c.tailscale.length),"invalid_card");
}
export function validPacket(g:Grid,t:Ticket,p:Packet,card?:Card){
  const i=p.intent;
  check(keys(i,"card,expires,id,media,name,route,sha256,size,type,version")&&i.type==="aimp-file/1"&&i.version===1&&
    hex32(i.id)&&hex64(i.sha256)&&hex64(i.card)&&i.route===t.route&&Number.isSafeInteger(i.expires)&&i.expires>g.start&&
    typeof i.name==="string"&&i.name.length<=128&&i.name.endsWith("."+t.kind)&&!/[\\/\x00-\x1f\u202a-\u202e\u2066-\u2069]/u.test(i.name)&&
    i.media===(t.kind==="png"?"image/png":"application/octet-stream")&&Number.isSafeInteger(i.size)&&i.size>0&&i.size<=maxBytes&&
    (!card||i.card===digest(card))&&
    (t.route==="r2"?typeof p.messageId==="string"&&/^msg_\d+_[a-z0-9]+$/.test(p.messageId):!p.messageId)&&
    (t.route==="tailscale"?["direct","peer-relay","derp","unknown"].includes(p.path??""):p.path==null),"invalid_manifest");
}
export function verifyProof(g:Grid,t:Ticket,p:Proof,card?:Card){
  validPacket(g,t,p,card);
  signedBy(g.peers[t.to],p.receipt);
  const r=p.receipt.value;
  check(keys(r,"digest,id,saved,type")&&r.type==="stored"&&r.id===p.intent.id&&r.digest===digest(p.intent)&&
    Number.isSafeInteger(r.saved)&&r.saved>=g.start-60_000&&r.saved<=p.intent.expires&&r.saved<=g.until,"invalid_receipt");
}
