import {randomInt,sign} from 'node:crypto';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,lstatSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {createFileCard,sendFiles,serveFiles,type FileCard} from 'aimp-bridge';
import {KTeamError} from '../errors.js';
import {mailFileName,mailFileProblem,maxMailFileBytes,maxMailFiles,type CardSummary,type FileReceipt,type FileRef} from '../protocol/aimp-mail-files.js';
import {canonical,check,digest,hash,hex32,hex64,keys,signedBy,type Intent,type Peer,type Receipt} from '../vendor/aimp-attachments/contract.js';
import {certificate,load,save} from '../vendor/aimp-attachments/wire.js';
import {localPeer,SessionStore} from './aimp-file-transport.js';
import type {AimpNetwork} from './aimp-network.js';
import type {Content,FileBatch} from './aimp-mail-wire.js';
import type {MailContent,MailStore} from './aimp-mail-store.js';

type Session=ReturnType<AimpNetwork['attachmentSession']>;
type Current=()=>Session;
type Listener={scope:string;summary:CardSummary;stop:()=>void};
const cardName='AIMP-receive.json';
const policy='private-only';
const fileRef=/^artifact:\/\/aimp\/([0-9a-f]{32})@v1$/;

function readCard(data:Buffer,sender:Peer,receiver:Peer){
 check(data.length<=16384);
 const card:FileCard=JSON.parse(data.toString('utf8'));
 signedBy(receiver,card);
 const c=card.value;
 check(keys(c,'cert,expires,lan,policy,port,receiver,sender,tailscale,type')&&c.type==='aimp-file-card/1'&&
  ['private-only','auto','lan-only'].includes(c.policy)&&digest(c.sender)===digest(sender)&&digest(c.receiver)===digest(receiver));
 return card;
}
export function cardSummary(files:MailContent[],self:Peer,peer:Peer):CardSummary|undefined{
 const file=files[0];
 if(files.length!==1||file?.name!==cardName||!('data' in file))return;
 const card=readCard(Buffer.from(file.data,'base64'),self,peer);
 return {peer:peer.address,id:file.sha256,expires:card.value.expires};
}

export class DirectMail{
 private listener?:Listener;
 private closed=false;
 constructor(private root:string,private book:MailStore){}
 private home(scope:string){return join(this.root,'aimp-mail',hash(scope));}
 private context(scope:string,peer:Peer,current:Current){
  const dir=this.home(scope);
  const store=new SessionStore(join(dir,'profile'),{start:Date.now(),peers:{k:localPeer(current()),a:peer}},current);
  return {dir,store,policy} as const;
 }
 active(scope:string){
  const item=this.listener;
  return item?.scope===scope&&Date.now()<item.summary.expires?item.summary:undefined;
 }
 stop(){
  this.listener?.stop();
  this.listener=undefined;
 }
 close(){this.closed=true;this.stop();}

 // A listener only starts after an explicit, named local approval. Never resume it on restart.
 async offer(scope:string,peer:Peer,current:Current):Promise<Content>{
  if(this.closed||this.listener)throw new KTeamError('aimp_file_busy',409);
  const expires=Date.now()+600000;
  let active=true;
  const live=()=>{
   check(active&&!this.closed&&Date.now()<expires);
   return current();
  };
  const ctx=this.context(scope,peer,live);
  const work=mkdtempSync(join(ctx.dir,'key-'));
  try{
   const cert=await certificate(work,expires);
   const key=readFileSync(join(work,'private.pem'),'utf8');
   const card=await createFileCard(ctx.store,peer,cert,randomInt(49152,65536),policy);
   const local=live().relay.startsWith('http://127.0.0.1:');
   if(local){card.value.lan=[];card.value.tailscale=[];}
   card.value.expires=Math.min(card.value.expires,expires);
   const signer=localPeer(live());
   card.signature=sign(null,Buffer.from('AIMP-FILE/1\0'+canonical({signer,value:card.value})),live().key).toString('base64');
   signedBy(signer,card);
   const bytes=Buffer.from(canonical(card)),id=hash(bytes);
   save(join(ctx.dir,id+'.json'),card);
   const servers=await serveFiles(ctx,card,key,local?'local':undefined);
   const timer=setTimeout(()=>this.stop(),Math.max(1,card.value.expires-Date.now())).unref();
   const stop=()=>{
    clearTimeout(timer);active=false;
    for(const server of servers){server.close();server.closeAllConnections();}
   };
   try{live();}catch(error){stop();throw error;}
   this.listener={scope,summary:{id,peer:peer.address,expires:card.value.expires},stop};
   return {name:cardName,bytes:bytes.length,sha256:id,data:bytes.toString('base64'),media:'application/json'};
  }finally{rmSync(work,{recursive:true,force:true});}
 }

 async send(scope:string,peer:Peer,current:Current,batch:FileBatch){
  const raw=this.book.card(scope,peer.address,batch.card!);
  const card=readCard(raw,localPeer(current()),peer);
  if(card.value.expires<=Date.now())throw new KTeamError('aimp_receive_card_required',409);
  const ctx=this.context(scope,peer,current);
  const rows:FileReceipt[]=[],refs:FileRef[]=[];
  for(const f of batch.files){
   const work=mkdtempSync(join(ctx.dir,'send-'));
   const row:FileReceipt={name:f.name,state:'blocked'};
   rows.push(row);
   try{
    const path=join(work,f.name);
    writeFileSync(path,Buffer.from(f.data,'base64'),{flag:'wx',mode:0o600});
    const {results}=await sendFiles(ctx,[card],path,false,{sha256:f.sha256,claim:async ids=>{
     check(ids.length===1&&hex32(ids[0]));
     row.id=ids[0];row.state='unknown';
     this.book.receipts(scope,batch.id,rows);
    }});
    const item=results[0];
    check(item&&item.id===row.id&&item.to===peer.address&&item.sha256===f.sha256&&item.bytes===f.bytes);
    if(item.status==='received'&&['local','lan','tailscale'].includes(item.route??'')){
     row.state='received';row.route=item.route;
     refs.push({ref:'artifact://aimp/'+item.id+'@v1',version:1,sha256:f.sha256,media_type:f.media});
    }else if(item.status!=='pending')row.state='blocked';
   }catch{/* Once claimed, retain an unconfirmed result unless the transfer returned a known refusal. */}
   finally{rmSync(work,{recursive:true,force:true});}
   this.book.receipts(scope,batch.id,rows);
   if(row.state!=='received')break;
  }
  return {rows,refs};
 }

 // Resolve only locally stored, signed receipt IDs. A remote filename or URL never selects a path.
 read(scope:string,id:string){
  check(hex32(id));
  const path=join(this.home(scope),'received',id,'content');
  const stat=lstatSync(path);
  check(stat.isFile()&&stat.size>0&&stat.size<=maxMailFileBytes);
  return readFileSync(path);
 }
 received(scope:string,peer:Peer,self:Peer,input:unknown):MailContent[]{
  check(Array.isArray(input)&&input.length>0&&input.length<=maxMailFiles);
  const base=this.home(scope);
  const files=input.map(ref=>{
   check(keys(ref,'media_type,ref,sha256,version')&&typeof ref.ref==='string'&&ref.version===1&&hex64(ref.sha256));
   const id=fileRef.exec(ref.ref)?.[1];
   check(hex32(id));
   const dir=join(base,'received',id);
   const intent=load<Intent>(join(dir,'file.json')),receipt=load<Receipt>(join(dir,'receipt.json'));
   signedBy(self,receipt);
   check(receipt.value.type==='stored'&&receipt.value.id===id&&receipt.value.digest===digest(intent)&&
    receipt.value.saved<=intent.expires&&intent.id===id&&hex64(intent.card)&&intent.sha256===ref.sha256&&
    mailFileName(intent.name)&&intent.size<=maxMailFileBytes);
   const card=readCard(readFileSync(join(base,intent.card+'.json')),peer,self);
   check(digest(card)===intent.card&&card.value.expires>=intent.expires);
   const bytes=this.read(scope,id);
   check(hash(bytes)===ref.sha256&&bytes.length===intent.size);
   return {name:intent.name,sha256:intent.sha256,bytes:bytes.length,transfer:id};
  });
  check(!mailFileProblem(files));
  return files;
 }
}
