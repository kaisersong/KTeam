import {vocabularyHints,type VoiceVocabulary} from '../protocol/voice-vocabulary.js';
import WebSocket from 'ws';
import type {IncomingMessage,ClientRequest} from 'node:http';
import {gzipSync,gunzipSync} from 'node:zlib';
import {randomUUID} from 'node:crypto';
import {KTeamError} from '../errors.js';

/** Send a completed recording to the native SAUC endpoint, returning only its final full transcript. */
export function transcribeVolcengineSocket(audio:Buffer,settings:any,headers:Record<string,string>,signal?:AbortSignal,vocabulary?:VoiceVocabulary):Promise<string>{
 // Renderer normalizes browser containers to mono 16kHz PCM16 WAV before this call.
 if(audio.length<44||audio.toString('ascii',0,4)!=='RIFF'||audio.toString('ascii',8,12)!=='WAVE')throw new KTeamError('voice_audio_unsupported');
 let rate=0,channels=0,bits=0,pcm:Buffer|undefined;
 for(let offset=12;offset+8<=audio.length;){const size=audio.readUInt32LE(offset+4),start=offset+8;if(start+size>audio.length)throw new KTeamError('voice_audio_invalid');const tag=audio.toString('ascii',offset,offset+4);if(tag==='fmt '&&size>=16){if(audio.readUInt16LE(start)!==1)throw new KTeamError('voice_audio_unsupported');channels=audio.readUInt16LE(start+2);rate=audio.readUInt32LE(start+4);bits=audio.readUInt16LE(start+14);}if(tag==='data')pcm=audio.subarray(start,start+size);offset=start+size+(size%2);}
 if(!pcm?.length||channels!==1||rate!==16000||bits!==16||pcm.length%2||pcm.length>16000*2*60)throw new KTeamError('voice_audio_unsupported');
 signal?.throwIfAborted();
 const stream=openVolcengine(settings,headers,vocabulary);
 signal?.addEventListener('abort',stream.close,{once:true});
 for(let offset=0;offset<pcm.length;offset+=6400){
  const end=Math.min(offset+6400,pcm.length);
  stream.write(pcm.subarray(offset,end),end===pcm.length);
 }
 return stream.result.finally(()=>signal?.removeEventListener('abort',stream.close));
}

export function openVolcengine(settings:{baseUrl:string;model:string;provider?:string;shareVocabulary?:boolean},headers:Record<string,string>,vocabulary?:VoiceVocabulary,protectLead=false){
 const hotwords=vocabularyHints(settings,vocabulary).map(word=>({word}));
 const corpus=hotwords.length?{context:JSON.stringify({hotwords})}:undefined;
 let hadWords=false,explicitSilence=false;
 let partial='',failure:KTeamError|undefined,ended=false;
 let opened=false,recoverable=false,blankPreview:string|undefined,finalPreview:string|undefined;
 const pending:Buffer[]=[];
 // Renderer polls every 20–40 ms near an endpoint. Coalesce only
 // consecutive quiet samples for the service. Polls still read partials.
 const quiet=Buffer.alloc(3200);
 let buffered=0;
 const socket=new WebSocket(settings.baseUrl,{headers:{...headers,'X-Api-Connect-Id':randomUUID()},handshakeTimeout:15000,maxPayload:1024*1024,followRedirects:false});
 let close:()=>void;
 const frame=(type:number,flags:number,payload:Buffer,json=false)=>{const compressed=gzipSync(payload),size=Buffer.alloc(4);size.writeUInt32BE(compressed.length);return Buffer.concat([Buffer.from([0x11,type<<4|flags,json?0x11:0x01,0]),size,compressed]);};
 const result=new Promise<string>((resolve,reject)=>{
  let settled=false;
  const finish=(error?:KTeamError,text?:string)=>{
   if(settled)return;
   settled=true;failure=error;pending.length=0;quiet.fill(0);buffered=0;clearTimeout(timer);socket.terminate();
   if(error)reject(error);else resolve(text!);
  };
  close=()=>finish(new KTeamError('voice_stream_closed',409));
  const timer=setTimeout(()=>finish(new KTeamError('voice_request_timeout',504)),75000);
  socket.on('open',()=>{
   if(settled)return;
   opened=true;
   // Keep a short leading subject through a breath. The provider may
   // otherwise drop it before the local pause detector closes the turn.
   const endpoint=protectLead?{force_to_speech_time:2000}:undefined;
   socket.send(frame(1,0,Buffer.from(JSON.stringify({user:{uid:'kteam-desktop'},audio:{format:'pcm',codec:'raw',rate:16000,bits:16,channel:1},request:{model_name:settings.model,enable_itn:true,enable_punc:true,result_type:'full',...endpoint,corpus}})),true));
   for(const packet of pending)socket.send(packet);
   pending.length=0;
  });
  socket.on('message',(raw:Buffer,binary:boolean)=>{
   if(settled)return;
   try{
    const data=Buffer.isBuffer(raw)?raw:Buffer.from(raw as ArrayBuffer);
    if(!binary||data.length<8||data[0]!>>4!==1)throw Error();
    const header=(data[0]!&15)*4,type=data[1]!>>4,flags=data[1]!&15,compression=data[2]!&15;
    if(header<4||header>data.length||![0,1].includes(compression))throw Error();
    if(type===15){
     // Only structurally valid service errors can permit a fresh ASR
     // stream. Do not include the provider's message in logs or replies.
     if(header!==4||flags!==0||data[3]!==0||data.length<header+8||
        data.readUInt32BE(header+4)!==data.length-header-8)throw Error();
     const code=data.readUInt32BE(header);
     if(compression)gunzipSync(data.subarray(header+8),{maxOutputLength:65536});
     recoverable=opened&&(code===55000031||code===55000001||code===45000081);
     finish(new KTeamError(code===45000081?'voice_request_timeout':'voice_transcription_failed',502));
     return;
    }
    if(type!==9)throw Error();let offset=header+(flags&1?4:0);if(offset+4>data.length)throw Error();const length=data.readUInt32BE(offset);offset+=4;if(offset+length!==data.length)throw Error();
    const encoded=data.subarray(offset),decoded=compression?gunzipSync(encoded,{maxOutputLength:1024*1024}):encoded,value=JSON.parse(decoded.toString('utf8'));
    const text=value.result?.text;
    if(text!==undefined&&(typeof text!=='string'||text.length>32000))throw Error();
    if(flags&2){
     if(!ended)throw Error();
     explicitSilence=!hadWords&&typeof text==='string'&&!text.trim();
     // The quiet-tail candidate is still only an ASR preview. Its final
     // receipt stays gated by the actual finish packet in VoiceStream.
     // Only an explicit empty transcript may be checked against the last
     // server preview. An omitted result or a withdrawal is not evidence.
     if(typeof text==='string'&&/^[\p{P}\s]*$/u.test(text)&&partial&&partial.length<=320)blankPreview=partial;
     // The last partial can arrive between the final PCM packet and
     // this response. Preserve it only as evidence of a lost tail.
     finalPreview=partial.length<=320?partial:'';
     partial=text??'';
     finish(text?.trim()?undefined:new KTeamError('voice_no_speech',502),text);
    }else if(text!==undefined){
     if(text.trim())hadWords=true;
     partial=text;
    }
   }catch{finish(new KTeamError('voice_transcription_failed',502));}
  });
  socket.on('unexpected-response',(_req:ClientRequest,response:IncomingMessage)=>{response.resume();finish(new KTeamError(response.statusCode===401||response.statusCode===403?'voice_auth_failed':response.statusCode===429?'voice_quota_exceeded':'voice_transcription_failed',502));});
  // Classify only an established transport dropping without a close
  // frame. Never let a subsequent close overwrite a server/protocol error.
  const lost=(abnormal:boolean)=>{
   if(settled)return;
   recoverable=opened&&abnormal;
   finish(new KTeamError('voice_transcription_failed',502));
  };
  socket.on('error',(error:NodeJS.ErrnoException)=>lost(['ECONNRESET','EPIPE','ENETRESET','ETIMEDOUT'].includes(error.code??'')));
  socket.on('close',(code:number)=>lost(code===1006));
 });
 // A disconnect may precede the next microphone packet.
 void result.catch(()=>{});
 return {result,close:close!,
  // A withdrawn partial is still evidence that the server heard speech.
  get awaitingFirstWord(){return opened&&!ended&&!failure&&!hadWords&&socket.readyState===WebSocket.OPEN;},
  get explicitSilence(){return explicitSilence;},get recoverable(){return recoverable;},get blankPreview(){return blankPreview;},get finalPreview(){return finalPreview;},get partial(){
  if(failure&&failure.code!=='voice_no_speech')throw failure;
  return partial;
 },write(bytes:Buffer,final:boolean,silent=false){
  if(failure)throw failure;
  if(ended)throw new KTeamError('voice_stream_closed',409);
  if(!final&&silent&&buffered+bytes.length<quiet.length){
   buffered+=bytes.copy(quiet,buffered);
   return partial;
  }
  if(buffered){
   const joined=Buffer.concat([quiet.subarray(0,buffered),bytes]);
   quiet.fill(0);buffered=0;
   try{
    if(joined.length>6400){
     send(joined.subarray(0,3200),false);
     return send(joined.subarray(3200),final);
    }
    return send(joined,final);
   }finally{joined.fill(0);}
  }
  return send(bytes,final);
 }};
 function send(bytes:Buffer,final:boolean){
  ended=final;
  const packet=frame(2,final?2:0,bytes);
  if(socket.readyState===WebSocket.OPEN)socket.send(packet);
  else if(socket.readyState===WebSocket.CONNECTING)pending.push(packet);
  else throw new KTeamError('voice_transcription_failed',502);
  return partial;
 }
}
