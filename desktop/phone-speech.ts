import {spawn,type ChildProcess} from 'node:child_process';
import {constants} from 'node:fs';
import {mkdtemp,open,rm,unlink,watch,type FileHandle} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const bytesPerMs=48,maxBytes=40_000*bytesPerMs;

// say inserts a variable-length FLLR chunk. Verify the actual format before
// handing raw samples to the call's 24 kHz mono playback queue.
function samples(wave:Buffer){
 if(wave.length<44||wave.toString('latin1',0,4)!=='RIFF'||wave.readUInt32LE(4)+8!==wave.length||
    wave.toString('latin1',8,12)!=='WAVE')return;
 let format=false;
 for(let offset=12;offset+8<=wave.length;){
  const tag=wave.toString('latin1',offset,offset+4),length=wave.readUInt32LE(offset+4);
  const start=offset+8,end=start+length;
  if(end>wave.length)return;
  if(tag==='fmt '){
   if(length<16||wave.readUInt16LE(start)!==1||wave.readUInt16LE(start+2)!==1||
      wave.readUInt32LE(start+4)!==24000||wave.readUInt32LE(start+8)!==48000||
      wave.readUInt16LE(start+12)!==2||wave.readUInt16LE(start+14)!==16)return;
   format=true;
  }
  if(tag==='data'){
   if(!format||length>maxBytes||length%2)return;
   let first=start,last=end;
   while(first<last&&Math.abs(wave.readInt16LE(first))<96)first+=2;
   if(first===last)return;
   while(last>first&&Math.abs(wave.readInt16LE(last-2))<96)last-=2;
   return wave.subarray(Math.max(start,first-24*bytesPerMs),Math.min(end,last+55*bytesPerMs));
  }
  offset=end+(length&1);
 }
}

async function waveCreated(dir:string,signal:AbortSignal){
 try{
  for await(const event of watch(dir,{signal})){
   if(event.filename==='voice.wav')return true;
  }
 }catch{/* Cancellation or an unavailable watcher must not release the text. */}
 return false;
}

async function synthesize(text:string,signal:AbortSignal,dir:string){
 const path=join(dir,'voice.wav'),done=new AbortController();
 const ready=waveCreated(dir,done.signal);
 let child:ChildProcess|undefined,closed:Promise<boolean>|undefined,file:FileHandle|undefined;
 try{
  const say=spawn('/usr/bin/say',['-v','Tingting','-r','210','-o',path,'--file-format=WAVE',
   '--data-format=LEI16@24000','--channels=1','-f','-'],{
   stdio:['pipe','ignore','ignore'],signal,timeout:4500,killSignal:'SIGKILL'
  });
  child=say;
  closed=new Promise<boolean>(resolve=>{
   let failed=false;
   say.on('error',()=>{failed=true;});
   say.stdin.on('error',()=>{failed=true;});
   say.once('close',code=>{done.abort();resolve(!failed&&code===0);});
  });
  // Core Audio needs a seekable file. say opens its empty WAVE before it
  // reads stdin, so remove the directory entry before sending any content.
  if(!await ready||signal.aborted||done.signal.aborted)return;
  file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  await unlink(path);
  if(signal.aborted||done.signal.aborted)return;
  say.stdin.end(text);
  if(!await closed||signal.aborted||(await file.stat()).size>maxBytes+65536)return;
  const wave=await file.readFile();
  if(!signal.aborted)return samples(wave);
 }finally{
  if(!done.signal.aborted)child?.kill('SIGKILL');
  done.abort();
  await closed;
  await ready;
  await file?.close();
 }
}

/** Local speech is optional. A failed or cancelled turn can keep its caption. */
export async function phoneSpeech(text:string,signal:AbortSignal):Promise<Buffer|undefined>{
 if(process.platform!=='darwin'||signal.aborted||typeof text!=='string')return;
 // Strip speech commands and stray delimiters, including full-width brackets.
 const plain=text.slice(0,240).normalize('NFKC').replace(/\[\[.*?(?:\]\]|$)/gs,' ')
  .replace(/[\[\]\p{C}\s]+/gu,' ').trim();
 if(!plain)return;
 const phrase=[...plain].slice(0,120).join('');
 try{
  const dir=await mkdtemp(join(tmpdir(),'kteam-phone-'));
  let pcm:Buffer|undefined;
  try{if(!signal.aborted)pcm=await synthesize(phrase,signal,dir);}
  finally{await rm(dir,{recursive:true,force:true});}
  if(!signal.aborted)return pcm;
 }catch{return;}
}
