import type {PhoneCommand,PhoneFrame} from '../../voice-phone-contract';
import {explain} from './api';

function problem(error:unknown){
 if((error as Error)?.name==='NotAllowedError')return '请允许 KTeam 使用麦克风。';
 if(['NotFoundError','NotReadableError'].includes((error as Error)?.name))return '无法使用麦克风，请检查输入设备。';
 if((error as Error)?.message==='voice_reply_timeout')return '等待小K回复超时，请在原会话查看进度。';
 if((error as Error)?.message==='voice_reply_unavailable')return '未收到小K的回复，请在原会话查看详情。';
 const reason=explain(error);
 return typeof reason==='string'&&reason!==(error as Error)?.message&&reason!==String(error)?reason:'通话中断，请检查语音设置后重试。';
}

type Start=Extract<PhoneCommand,{action:'start'}>;
const initial=(id:string):PhoneFrame=>({id,stage:'connecting',turn:0,user:'',reply:'',muted:false,phase:'connecting',level:0});

function phone(command:Start,send:(frame:PhoneFrame)=>void,done:()=>void){
 const controller=new AbortController(),{signal}=controller;
 const closing:Promise<boolean>[]=[];
 const frame=initial(command.id);
 let mute:()=>void=()=>{},last=-Infinity;
 let timer:ReturnType<typeof setTimeout>|undefined;
 const flush=()=>{
  clearTimeout(timer);timer=undefined;
  last=performance.now();
  send({...frame,phase:frame.muted&&frame.stage==='live'?'muted':frame.phase,level:frame.muted?0:frame.level});
 };
 const update=(change:Partial<PhoneFrame>)=>{
  if(signal.aborted)return;
  if(change.level!==undefined&&!change.phase&&change.muted===undefined&&(frame.phase==='speaking'||frame.muted||frame.level===change.level))return;
  // A late ASR revision belongs to the previous pair, even on interruption.
  const newTurn=change.turn!==undefined&&change.turn!==frame.turn;
  if(newTurn&&timer&&(frame.user||frame.reply))flush();
  const urgent=newTurn||change.stage!==undefined||change.muted!==undefined;
  Object.assign(frame,change);
  const delay=75-(performance.now()-last);
  if(urgent||delay<=0)flush();
  else timer??=setTimeout(flush,delay);
 };
 async function finish(error?:unknown){
  if(signal.aborted)return;
  controller.abort();clearTimeout(timer);
  const ok=(await Promise.all(closing)).every(Boolean);
  const message=!ok?'无法确认原通话音频已关闭，请稍后再试。':error?problem(error):undefined;
  done();
  send({...frame,stage:message?'failed':'ended',phase:message?'error':'listening',error:message,muted:false,level:0});
 }
 function start(){
  window.dispatchEvent(new Event('kteam:calling'));
  flush();
  void import('./voice-session').then(({openVoiceSession})=>{
   if(signal.aborted)return;
   return openVoiceSession(command,{
    phoneId:command.id,signal,closing,update,fail:finish,muted:()=>frame.muted,onMute:fn=>{mute=fn;},
   });
  }).then(()=>update({stage:'live'}),finish);
 }
 return {id:command.id,start,stop:()=>void finish(),setMuted:(muted:boolean)=>{
  if(signal.aborted||muted===frame.muted)return;
  update({muted,level:0});if(muted)mute();
 }};
}

// This listener belongs to the application, never to the selected chat.
// Navigating elsewhere must neither move a call to that room nor redial it.
export function connectAssistantPhone(){
 const listen=window.kteam?.onPhoneCommand,send=window.kteam?.sendPhoneFrame;
 if(!listen||!send)return ()=>{};
 let current:ReturnType<typeof phone>|undefined;
 const unsubscribe=listen(command=>{
  if(command.action==='start'){
   if(current){
    if(current.id!==command.id)send({...initial(command.id),stage:'failed',phase:'error',error:'请先结束正在进行的通话。'});
    return;
   }
   current=phone(command,send,()=>{current=undefined;});current.start();
  }else if(current&&current.id===command.id){
   if(command.action==='stop')current.stop();
   else current.setMuted(command.action==='mute');
  }
 });
 const leave=()=>current?.stop();
 window.addEventListener('pagehide',leave);
 return ()=>{unsubscribe();window.removeEventListener('pagehide',leave);leave();};
}
