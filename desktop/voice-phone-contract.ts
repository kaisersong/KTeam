// The call stays in the main renderer. Only presentation data crosses to the
// floating window. Never proxy an API object, media buffers or a room history.
export type PhoneCommand={id:string;action:'start';roomId:string;botId:string}|{id:string;action:'mute'|'unmute'|'stop'};
export type PhoneFrame={
 id:string;stage:'connecting'|'live'|'ended'|'failed';turn:number;
 user:string;reply:string;muted:boolean;level:number;error?:string;realtime?:boolean;
 phase:'connecting'|'listening'|'hearing'|'thinking'|'speaking'|'muted'|'error';
};
export type PhoneAction='listen'|'start'|'stop'|'mute'|'unmute';
export type VoiceEntry='dock'|'call'|'assist';

export function phoneFrame(input:unknown,session:string):PhoneFrame|undefined{
 if(!input||typeof input!=='object'||Array.isArray(input))return;
 const {id,stage,turn,user,reply,muted,level,error,realtime,phase}=input as PhoneFrame;
 if(id!==session||!['connecting','live','ended','failed'].includes(stage)||
   !['connecting','listening','hearing','thinking','speaking','muted','error'].includes(phase)||
   !Number.isSafeInteger(turn)||turn<0||typeof user!=='string'||typeof reply!=='string'||
   typeof muted!=='boolean'||!Number.isFinite(level)||error!==undefined&&typeof error!=='string')return;
 return {id,stage,turn,user:user.slice(-8192),reply:reply.slice(-16384),muted,level:Math.min(1,Math.max(0,level)),
  error:error?.slice(0,320),realtime:realtime===true,phase};
}
