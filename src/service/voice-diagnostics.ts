import {redactControlSnapshot,redactVoiceTranscript,redactionCategories,type RedactionSummary} from '../protocol/voice-redaction.js';
import {closeSync,constants,fchmodSync,fstatSync,ftruncateSync,lstatSync,openSync,readSync,writeSync} from 'node:fs';
import {join} from 'node:path';

const limit=512*1024;
export function appendVoiceMetrics(root:string,name:'voice-performance.jsonl'|'voice-vision.jsonl'|'voice-preparation.jsonl',row:Record<string,number>){
 if(Object.values(row).every(Number.isFinite))append(root,name,row);
}

function record(root:string|undefined,summary:RedactionSummary){
 if(!root||!summary.totalCount)return;
 const categories:RedactionSummary['categories']={};
 for(const category of redactionCategories){
  const count=summary.categories[category];
  if(count)categories[category]=count;
 }
 try{append(root,'voice-redaction.jsonl',{totalCount:summary.totalCount,categories});}
 catch{/* Diagnostics failure must never cause a retry or expose the input. */}
}

export function outboundTranscript(text:string,root?:string){
 const result=redactVoiceTranscript(text);
 record(root,result.summary);
 return result.text;
}

export function outboundSnapshot<T>(snapshot:T,root?:string){
 const result=redactControlSnapshot(snapshot);
 record(root,result.summary);
 return result.snapshot;
}

function openVoiceFile(root:string,name:string,append=true){
 if(!lstatSync(root).isDirectory())return;
 const path=join(root,name);
 const prior=lstatSync(path,{throwIfNoEntry:false});
 if(prior&&!prior.isFile())return;
 const windows=process.platform==='win32';
 const fd=openSync(path,constants.O_CREAT|constants.O_RDWR|(append&&!windows?constants.O_APPEND:0)|constants.O_NOFOLLOW|constants.O_NONBLOCK,0o600);
 try{
  const info=fstatSync(fd);
  if(!info.isFile()||info.nlink!==1||process.getuid&&info.uid!==process.getuid()){closeSync(fd);return;}
  if(!windows&&(info.mode&0o777)!==0o600)fchmodSync(fd,0o600);
  return {fd,info,windows};
 }catch(error){closeSync(fd);throw error;}
}

function append(root:string,name:string,row:Record<string,number>|RedactionSummary){
 const line=Buffer.from(JSON.stringify(row)+'\n');
 if(line.length>limit)return;
 const opened=openVoiceFile(root,name);
 if(!opened)return;
 const {fd,info,windows}=opened;
 try{
  // Never concatenate a new record with a line torn by a previous crash.
  const last=Buffer.alloc(1);
  let end=info.size;
  if(end>0&&(end+line.length>limit||readSync(fd,last,0,1,end-1)!==1||last[0]!==10)){
   ftruncateSync(fd,0);
   end=0;
  }
  for(let offset=0;offset<line.length;){
   const n=writeSync(fd,line,offset,line.length-offset,windows?end+offset:null);
   if(!n)return;
   offset+=n;
  }
 }finally{closeSync(fd);}
}
export function writeVoiceSummary(root:string,summary:unknown){
 const line=Buffer.from(JSON.stringify(summary)+'\n');
 if(line.length>limit)return;
 const opened=openVoiceFile(root,'voice-latency.json',false);
 if(!opened)return;
 const {fd}=opened;
 try{
  ftruncateSync(fd,0);
  for(let offset=0;offset<line.length;){
   const n=writeSync(fd,line,offset,line.length-offset,0);
   if(!n)return;
   offset+=n;
  }
 }finally{closeSync(fd);}
}
