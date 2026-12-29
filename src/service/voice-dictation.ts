import {randomUUID} from 'node:crypto';
import {KTeamError,fields,record} from '../errors.js';
import type {WorkInsights} from './insights/collector.js';
import {transcribeAudio} from './voice.js';
import type {VoiceStream} from './voice-stream.js';

type Lease={id:string;at:number;stream:boolean;finishing:boolean;controller:AbortController};
const closed=()=>new KTeamError('voice_stream_closed',409);

/** Only the composer's ASR endpoint counts dictation. Test recordings, calls and command ASR use their own paths. */
export class VoiceDictation {
 private current?:Lease;
 private stopped=false;
 constructor(private service:VoiceStream,private insights:WorkInsights){}
 close(){this.stopped=true;this.current?.controller.abort();this.current=undefined;}
 async handle(value:unknown){
  const v=record(value);
  if(this.stopped)throw closed();
  if(v.action==='start'||v.action==='open'){
   const at=Date.now(),stream=v.action==='start';
   if(!stream)fields(v,['action']);
   if(!stream&&this.current?.stream&&this.service.occupied)throw new KTeamError('voice_stream_busy',409);
   const lease=stream?await this.service.handle(v):{id:randomUUID()};
   if(this.stopped||!('id' in lease)||!lease.id)throw closed();
   this.current?.controller.abort();
   this.current={id:lease.id,at,stream,finishing:false,controller:new AbortController()};
   return {ok:true,id:lease.id};
  }
  const current=this.current;
  if(!current||current.id!==v.id)throw closed();
  if(v.action==='cancel'){
   fields(v,['id','action']);
   this.current=undefined;
   current.controller.abort();
   return current.stream?this.service.handle(v):{ok:true};
  }
  if(current.finishing||Date.now()-current.at>90000)throw closed();
  if(current.stream&&v.action==='audio')return this.service.handle(v);
  if(v.action!=='finish')throw closed();
  if(!current.stream)fields(v,['id','action','recording']);
  current.finishing=true;
  try{
   const result=current.stream?await this.service.handle(v):await transcribeAudio(v.recording,current.controller.signal);
   if(this.current!==current||current.controller.signal.aborted)throw closed();
   if('text' in result&&result.text?.trim())this.insights.activity('dictation',current.at);
   return result;
  }finally{if(this.current===current)this.current=undefined;}
 }
}
