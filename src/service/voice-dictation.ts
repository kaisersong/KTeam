import {randomUUID} from 'node:crypto';
import {KTeamError,fields,record} from '../errors.js';
import type {WorkInsights} from './insights/collector.js';
import {transcribeAudio} from './voice.js';
import type {VoiceStream} from './voice-stream.js';

/** Only the composer's ASR endpoint counts dictation. Test recordings, calls and command ASR use their own paths. */
export class VoiceDictation {
 private current?:{id:string;at:number;stream:boolean};
 constructor(private service:VoiceStream,private insights:WorkInsights){}
 async handle(value:unknown){
  const v=record(value);
  if(v.action==='start'||v.action==='open'){
   const at=Date.now();
   const stream=v.action==='start';
   if(!stream)fields(v,['action']);
   const lease=stream?await this.service.handle(v):{id:randomUUID()};
   if(!('id' in lease)||!lease.id)throw new KTeamError('voice_stream_closed',409);
   this.current={id:lease.id,at,stream};
   return {ok:true,id:lease.id};
  }
  const current=this.current;
  if(!current||current.id!==v.id||Date.now()-current.at>90000)throw new KTeamError('voice_stream_closed',409);
  if(current.stream&&v.action==='audio')return this.service.handle(v);
  this.current=undefined;
  if(current.stream&&v.action==='cancel')return this.service.handle(v);
  if(v.action!=='finish')throw new KTeamError('voice_stream_closed',409);
  if(!current.stream)fields(v,['id','action','recording']);
  const result=current.stream?await this.service.handle(v):await transcribeAudio(v.recording);
  if('text' in result&&result.text?.trim())this.insights.activity('dictation',current.at);
  return result;
 }
}
