import {spawn,type ChildProcessByStdio} from 'node:child_process';
import {isAbsolute} from 'node:path';
import type {Readable,Writable} from 'node:stream';

type Item=Record<string,unknown>;
type Pending={command:string;timer:NodeJS.Timeout;resolve:(value:Item)=>void;reject:(error:Error)=>void};
const limit=1024*1024;
const record=(v:unknown):v is Item=>!!v&&typeof v==='object'&&!Array.isArray(v);
const parse=(bytes:Buffer):unknown=>JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));
const invalid=()=>Error('assist_capture');

function request(seq:number,args:string[],pid:number,window:number,binding?:Buffer){
 if(!Array.isArray(args)||!Number.isSafeInteger(seq))throw invalid();
 const words=[...args],command=words[0];
 if(command==='controlSource'){
  if(words.length!==1||!Buffer.isBuffer(binding)||binding.length>limit)throw invalid();
  const target=parse(binding);
  if(!record(target)||target.pid!==pid||target.window!==window)throw invalid();
  return {seq,args:words,binding:target};
 }
 const pair=command==='conversationPair';
 if(binding!==undefined||words.length!==(pair?13:8)||words[1]!==String(pid)||words[2]!==String(window)||
    !words.every(s=>typeof s==='string'&&s.length<=64))throw invalid();
 const title=command==='conversationTitle'||pair;
 if(!(title&&/^[a-f0-9]{64}$/u.test(words[7]!)||
      command==='conversationEntry'&&words[3]==='AXTextArea'||
      command==='searchEntry'&&(words[3]==='AXTextField'||words[3]==='AXSearchField')))throw invalid();
 const rect=(start:number,caption:boolean)=>{
  const values=words.slice(start,start+4);
  if(!values.every(v=>/^-?\d+(?:\.\d+)?(?:e[+-]?\d+)?$/iu.test(v)&&Number.isFinite(Number(v))))throw invalid();
  const [x,y,w,h]=values.map(Number) as [number,number,number,number];
  if(![x,y,w,h,x+w,y+h].every(n=>Number.isFinite(Math.fround(n)))||
     (caption?w<=0||h<=0:w<4||h<4))throw invalid();
  return {x,y,w,h};
 };
 const first=rect(title?3:4,title);
 if(pair&&(words[8]!=='AXTextArea'||first.y+first.h>rect(9,false).y))throw invalid();
 return {seq,args:words};
}

// One foreground operation owns this pipe. A late, unsolicited or malformed
// answer retires it permanently. No proof is cached or replayed.
export class VoiceWindowProof{
 private readonly pid:number;
 private readonly window:number;
 private child?:ChildProcessByStdio<Writable,Readable,null>;
 private seq=0;
 private pending?:Pending;
 private closed=false;
 private chunks:Buffer[]=[];
 private size=0;
 constructor(private helper:string,ref:{pid:number;window:number},private signal:AbortSignal){
  this.pid=ref.pid;
  this.window=ref.window;
 }
 private error(){return this.signal.aborted?Error('assist_cancelled'):invalid();}
 private readonly stop=()=>this.close();
 private open(){
  if(this.child)return this.child;
  const child=this.child=spawn(this.helper,['--assist','conversation-proofs',String(this.pid),String(this.window)],
   {stdio:['pipe','pipe','ignore'],shell:false});
  this.signal.addEventListener('abort',this.stop,{once:true});
  child.on('error',this.stop).once('close',this.stop);
  child.stdin.on('error',this.stop);
  child.stdout.on('error',this.stop).once('end',this.stop).on('data',(bytes:Buffer)=>this.receive(bytes));
  return child;
 }
 private clear(){
  for(const chunk of this.chunks)chunk.fill(0);
  this.chunks=[];
  this.size=0;
 }
 private receive(bytes:Buffer){
  const pending=this.pending,end=bytes.indexOf(10);
  this.chunks.push(bytes);
  this.size+=bytes.length;
  if(!pending||this.size>limit+(end<0?0:1)||end>=0&&end!==bytes.length-1){
   this.clear();this.close();return;
  }
  if(end<0)return;
  const line=this.chunks.length===1?bytes:Buffer.concat(this.chunks,this.size);
  try{
   const row=parse(line.subarray(0,-1));
   if(!record(row)||Object.keys(row).length!==2||row.seq!==this.seq||!record(row.value)||row.value.failed)throw invalid();
   const value=row.value;
   if(pending.command==='controlSource'){
    if(typeof value.source!=='string'||!value.source)throw invalid();
   }else if(value.permission!==false&&value.sensitive!==true){
    const rows=value.windows;
    if(!Array.isArray(rows)||rows.length>1||rows.some(w=>!record(w)||w.pid!==this.pid||w.window!==this.window))throw invalid();
    if(pending.command==='conversationPair'&&rows.some(w=>w.frontmost!==true||w.conversationTitle!==true||
       typeof w.entryDigest!=='string'||!/^[A-Za-z0-9+/]{43}=$/u.test(w.entryDigest)))throw invalid();
   }
   clearTimeout(pending.timer);
   this.pending=undefined;
   pending.resolve(value);
  }catch{this.close();}
  finally{line.fill(0);this.clear();}
 }
 async read(args:string[],binding?:Buffer):Promise<Item>{
  try{
   if(this.closed||this.pending||this.signal.aborted||!isAbsolute(this.helper)||
      !Number.isInteger(this.pid)||this.pid<=0||this.pid>0x7fffffff||
      !Number.isInteger(this.window)||this.window<=0||this.window>0xffffffff)throw invalid();
   const msg=request(++this.seq,args,this.pid,this.window,binding);
   const json=JSON.stringify(msg);
   if(Buffer.byteLength(json)>limit)throw invalid();
   const child=this.open(),line=Buffer.from(json+'\n');
   return new Promise<Item>((resolve,reject)=>{
    this.pending={command:msg.args[0]!,timer:setTimeout(this.stop,2000).unref(),resolve,reject};
    try{child.stdin.write(line,error=>{line.fill(0);if(error)this.close();});}
    catch{line.fill(0);this.close();}
   });
  }catch{this.close();throw this.error();}
 }
 close(){
  if(this.closed)return;
  this.closed=true;
  this.signal.removeEventListener('abort',this.stop);
  this.clear();
  const pending=this.pending,child=this.child;
  this.pending=undefined;
  this.child=undefined;
  if(pending){
   clearTimeout(pending.timer);
   pending.reject(this.error());
  }
  if(!child)return;
  child.stdin.destroy();
  child.stdout.destroy();
  if(child.pid&&child.exitCode===null&&child.signalCode===null)child.kill('SIGKILL');
 }
}
