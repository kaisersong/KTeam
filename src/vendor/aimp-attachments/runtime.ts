import {setTimeout as sleep} from "node:timers/promises";
import type {Server} from "node:https";
import {createServer} from "node:net";
import {existsSync,readFileSync,lstatSync,mkdirSync,writeFileSync,renameSync} from "node:fs";
import {join} from "node:path";
import {check,digest,hash,hex32,idOf,keyOf,formats,maxBytes,policy,Rejected,validPacket,validateCard,verifyProof,
  type Card,type Config,type Edge,type Grid,type Intent,type Kind,type Lease,type Packet,type Peer,type Policy,type Route,
  type Proof,type Receipt,type Slot,type Ticket} from "./contract.js";
import {load} from "./wire.js";
import {extract} from "./materials.js";

export type Artifact = {name:string;size:number;sha256:string};
export type Material = Partial<Record<Kind,Artifact>>;
type Ctx = {store:unknown;dir:string;policy:Policy;only:Route;cloud?:Config;lease?:Lease;active:()=>boolean;accept?:(i:Intent,action?:"probe"|"status"|"put")=>boolean};
const probeBackoff=[650,1800];
const retryable=new Set(["timeout","handshake_timeout","refused","unreachable","unavailable","tailscale_unavailable","peer_not_found"]);
const probeCodes=new Set([...retryable,"lan_not_found","tailscale_stopped"]);
type Status = {attempts?:{route:string;stage:string;code:string}[];id?:string;noticeAck?:boolean;status:string;route?:string;reason?:string;path?:string|null;messageId?:string;sha256?:string;bytes?:number};
export type Engine={
  createFileCard(store:unknown,peer:Peer,cert:string,port:number,policy:Policy,only?:Route):Promise<Card>;
  serveFiles(ctx:Ctx,card:Card,key:string,route:string):Promise<Server[]>;
  sendFiles(ctx:Ctx,cards:Card[],path:string,dryRun:boolean,ticket:{sha256:string;claim:(ids:string[])=>Promise<void>}):Promise<{results:Status[];cloudUploads:number}>;
  fileStatus(ctx:Ctx,id:string):Promise<Status>;
  fetchFile(ctx:Ctx,card:Card,key:string,id:string):Promise<Status>;
};
export type EngineHost={permitted?:Route[];store:unknown;engine:Engine;cloud?:()=>Config};
export type FileState={
  probes?:Record<string,string[]>;
  cards:Record<string,Card>;unavailable?:Record<string,boolean>;materials:Partial<Record<Slot,Material>>;
  admitted:Record<string,string>;claims:Record<string,string>;sent:Record<string,Packet>;stored:Record<string,Proof>;
  receipts:Record<string,Proof>;leases:Record<string,Lease>;
};
export function initialFiles():FileState{
  return {cards:{},materials:{},admitted:{},claims:{},sent:{},stored:{},receipts:{},leases:{}};
}
export function info(name:string,raw:Buffer):Artifact{return {name,size:raw.length,sha256:hash(raw)}}
export function artifactName(slot:Slot,kind:Kind){return "资料-"+slot.toUpperCase()+"."+kind}
export function manifestMatches(i:Intent,m:Artifact|undefined){
  return !!m&&m.sha256===i.sha256&&m.name===i.name&&m.size===i.size&&i.size<=maxBytes;
}
async function vacantPort(){
  const server=createServer();
  await new Promise<void>((ok,fail)=>server.once("error",fail).listen(0,"127.0.0.1",ok));
  const a=server.address();
  await new Promise<void>(ok=>server.close(()=>ok()));
  check(a&&typeof a!=="string");return a.port;
}
export class Files{
  private servers=new Map<string,Server[]>();
  private selected?:Set<string>;
  constructor(private host:EngineHost,readonly dir:string,private g:Grid,private me:Slot,private f:FileState,
    private live:()=>boolean,private persist:()=>void){}
  private context(e:Edge,lease?:Lease):Ctx{
    const {store}=this.host;
    return {store,dir:join(this.dir,"files"),policy:policy(e.route),only:e.route,active:this.live,
      ...(lease?{lease}:{}),
      accept:(i:Intent,action)=>{
        if(!this.live()||!this.chosen(e)&&action!=="probe"||this.selected&&!this.selected.has(idOf(e))||i.route!==e.route||!hex32(i.id))return false;
        const material=this.f.materials[e.from];
        const kind=material&&formats(this.g,e.from).find(k=>manifestMatches(i,material[k]));
        if(!kind)return false;
        const k=keyOf({...e,kind}),known=this.f.admitted[k];
        if(known)return i.id===known;
        if(Object.values(this.f.admitted).includes(i.id))return false;
        // A route probe has an ephemeral ID. Reserve the actual transfer only on PUT.
        if(action==="probe")return true;
        if(action==="status")return false;
        this.f.admitted[k]=i.id;
        this.persist();return true;
      }};
  }
  private chosen(e:Edge){
    return !this.g.mode||!!this.selected?.has(idOf(e));
  }
  restrict(paths:Edge[]){
    this.selected=new Set(paths.map(idOf));
    for(const [id,list] of this.servers){
      if(this.selected.has(id))continue;
      for(const server of list){server.close();server.closeAllConnections?.()}
      this.servers.delete(id);
    }
  }
  private key(){return readFileSync(join(this.dir,"private.pem"),"utf8")}
  async listen(e:Edge,cert:string){
    const k=idOf(e);
    check(e.to===this.me&&this.live(),"blocked");
    const optional=!!this.g.mode;
    if(optional&&(this.f.unavailable?.[k]||this.selected&&!this.selected.has(k)))return;
    if(!this.f.cards[k]){
      const card=await this.host.engine.createFileCard(this.host.store,this.g.peers[e.from],cert,await vacantPort(),policy(e.route),e.route);
      if(optional&&e.route!=="r2"&&!card.value[e.route].length){
        (this.f.unavailable??={})[k]=true;this.persist();return;
      }
      this.f.cards[k]=card;this.persist();
    }
    if(e.route==="r2"||this.servers.has(k))return;
    validateCard(this.f.cards[k]!,e,this.g,cert);
    const list=await this.host.engine.serveFiles(this.context(e),this.f.cards[k]!,this.key(),e.route);
    if(!this.live()){for(const s of list)s.close();throw new Rejected("blocked")}
    this.servers.set(k,list);
  }
  close(){
    for(const list of this.servers.values())for(const s of list){s.close();s.closeAllConnections?.()}
    this.servers.clear();
  }
  private source(t:Ticket){return join(this.dir,"out",artifactName(t.from,t.kind))}
  original(kind:Kind){
    const file=join(this.dir,"out",artifactName(this.me,kind));
    const meta=this.f.materials[this.me]?.[kind],stat=lstatSync(file);
    check(meta&&stat.isFile()&&stat.size===meta.size&&stat.size<=maxBytes,"source_changed");
    const bytes=readFileSync(file);
    check(hash(bytes)===meta.sha256,"source_changed");
    return bytes;
  }
  create(bytes:Partial<Record<Kind,Buffer>>){
    const data={} as Material;
    mkdirSync(join(this.dir,"out"),{recursive:true,mode:0o700});
    for(const kind of formats(this.g,this.me)){
      const raw=bytes[kind]!,name=artifactName(this.me,kind);
      extract(kind,raw);
      const file=join(this.dir,"out",name);
      if(!existsSync(file)){
        writeFileSync(file+".part",raw,{mode:0o600});renameSync(file+".part",file);
      }
      check(hash(readFileSync(file))===hash(raw),"source_changed");
      data[kind]=info(name,raw);
    }
    return data;
  }
  async reachable(e:Edge,authorize:()=>Promise<void>){
    check(e.from===this.me&&this.live(),"blocked");
    const key=idOf(e),card=this.f.cards[key];
    if(!card)return false;
    // A grant is minted only after all three parties agree to use the relay.
    if(e.route==="r2"){await authorize();return true}
    const kind=formats(this.g,this.me)[0]!;
    const sha256=this.f.materials[this.me]![kind]!.sha256;
    // Only the connectivity probe may retry. No ticket, data or signed
    // control message has been sent yet. Revalidate consent on every attempt.
    const attempts=(this.f.probes??={})[key]??=[];
    for(;;){
      await authorize();
      check(this.live(),"blocked");
      const result=await this.host.engine.sendFiles(this.context(e),[card],this.source({...e,kind}),true,
        {sha256,claim:async()=>{throw new Rejected("unsafe_probe")}});
      const r=result.results[0];
      check(result.cloudUploads===0&&result.results.length===1&&r,"unsafe_probe");
      const last=r.attempts?.at(-1);
      const exhausted=r.status==="unreachable"&&r.reason==="paths_exhausted";
      if(!exhausted)check(r.status==="ready"&&r.route===e.route,
        r.reason&&/^[a-z_]{1,40}$/.test(r.reason)?r.reason:"probe_rejected");
      // Retain only a bounded local history of adapter codes, never addresses,
      // CLI output, untrusted details or the probe's temporary intent.
      const code=!exhausted?"ready":last?.route===e.route&&last.stage==="probe"&&
        probeCodes.has(last.code)?last.code:"paths_exhausted";
      attempts.push(code);
      if(attempts.length>3)attempts.shift();
      this.persist();
      if(!exhausted)return true;
      const wait=probeBackoff[attempts.length-1];
      if(this.g.mode!=="verify"||!wait||!retryable.has(code)||!this.live()||Date.now()+wait>=this.g.until)return false;
      await sleep(wait);
    }
  }
  private outbound(t:Ticket){
    const id=this.f.claims[keyOf(t)]!;
    check(hex32(id));
    const path=join(this.dir,"files","outgoing",id+".json");
    check(existsSync(path),"uncertain_send");
    const j=load<{intent:Intent;card:Card;messageId?:string;receipt?:Receipt;receiptKey?:string;objectKey?:string}>(path);
    check(j.intent.id===id&&digest(j.card)===digest(this.f.cards[idOf(t)])&&
      manifestMatches(j.intent,this.f.materials[this.me]![t.kind]),"invalid_journal");
    return j;
  }
  private sending(t:Ticket){
    check(t.from===this.me&&this.live()&&this.chosen(t),"blocked");
    const ctx=this.context(t,this.f.leases[keyOf(t)]);
    if(t.route==="r2"&&this.me==="k"){check(this.host.cloud,"no_storage");ctx.cloud=this.host.cloud()}
    if(t.route==="r2"&&this.me!=="k")check(ctx.lease,"no_upload_grant");
    return ctx;
  }
  async send(t:Ticket){
    const k=keyOf(t),ctx=this.sending(t),card=this.f.cards[idOf(t)]!;
    if(this.f.sent[k])return;
    const source=this.source(t);
    let path:string|null|undefined;
    if(!this.f.claims[k]){
      const meta=this.f.materials[this.me]![t.kind]!;
      this.original(t.kind);
      let claimed="";
      const record=await this.host.engine.sendFiles(ctx,[card],source,false,{sha256:meta.sha256,claim:async ids=>{
        check(this.live()&&!this.f.claims[k]&&ids.length===1&&hex32(ids[0]),"uncertain_send");
        claimed=ids[0];this.f.claims[k]=claimed;this.persist();
      }});
      const r=record.results[0];
      check(r&&r.id===claimed&&r.route===t.route&&record.cloudUploads===Number(t.route==="r2"),
        r?.reason&&/^[a-z_]{1,40}$/.test(r.reason)?r.reason:"wrong_route");
      check(["waiting","received","pending"].includes(r.status),"send_failed");
      path=r.path;
    }
    // If a process died between dispatch and commit, inspect only the original ID.
    const journal=this.outbound(t);
    const packet:Packet={intent:journal.intent,path:t.route==="tailscale"?path??"unknown":null,
      ...(journal.messageId?{messageId:journal.messageId}:{})};
    validPacket(this.g,t,packet,card);
    this.f.sent[k]=packet;this.persist();
  }
  async receipt(t:Ticket){
    const k=keyOf(t);
    if(this.f.receipts[k])return;
    const p=this.f.sent[k]!,ctx=this.sending(t);
    const status=await this.host.engine.fileStatus(ctx,p.intent.id);
    if(status.status==="pending")return;
    check(status.status==="received"&&status.route===t.route&&status.sha256===p.intent.sha256&&status.bytes===p.intent.size,"invalid_status");
    const j=this.outbound(t);
    check(j.receipt,"missing_receipt");
    const proof={...p,receipt:j.receipt};
    verifyProof(this.g,t,proof,this.f.cards[idOf(t)]);
    this.f.receipts[k]=proof;this.persist();
  }
  private location(id:string){
    check(hex32(id));return join(this.dir,"files","received",id);
  }
  read(t:Ticket){
    const p=this.f.stored[keyOf(t)]!;
    verifyProof(this.g,t,p,this.f.cards[idOf(t)]);
    const file=join(this.location(p.intent.id),"content");
    const s=lstatSync(file);
    check(s.isFile()&&s.size===p.intent.size&&s.size<=maxBytes,"file_changed");
    const raw=readFileSync(file);
    check(hash(raw)===p.intent.sha256,"file_changed");
    return raw;
  }
  async receive(t:Ticket,p:Packet){
    const k=keyOf(t),card=this.f.cards[idOf(t)];
    check(t.to===this.me&&this.live()&&card&&this.chosen(t),"blocked");
    validPacket(this.g,t,p,card);
    const i=p.intent,folder=this.location(i.id);
    check(manifestMatches(i,this.f.materials[t.from]![t.kind]),"content_mismatch");
    if(this.f.stored[k])return;
    check(!this.f.admitted[k]||this.f.admitted[k]===i.id,"conflicting_transfer");
    if(t.route==="r2"){
      // Older embedded SDKs lack an admission callback. Reserve this exact
      // transfer from the signed sent packet before handing them the notice.
      const ctx=this.context(t);
      check(ctx.accept?.(i),"conflicting_transfer");
      const got=await this.host.engine.fetchFile(ctx,card,this.key(),i.id);
      if(got.status==="pending"||got.noticeAck===false)return;
      check(got.status==="received"&&got.sha256===i.sha256&&got.bytes===i.size,"receipt_pending");
    }
    check(digest(load(join(folder,"file.json")))===digest(i),"content_mismatch");
    const proof={...p,receipt:load<Receipt>(join(folder,"receipt.json"))};
    verifyProof(this.g,t,proof,card);
    this.f.stored[k]=proof;
    try{this.read(t)}catch(e){delete this.f.stored[k];throw e}
    this.persist();
  }
  objectKeys(t:Ticket){
    const j=this.outbound(t);
    check(j.objectKey&&j.receiptKey);
    return {object:j.objectKey,receipt:j.receiptKey};
  }
}
