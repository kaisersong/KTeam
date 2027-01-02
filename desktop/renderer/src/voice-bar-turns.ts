import {startVoiceKernel} from './voice-blood.js';
import type {VoicePacket} from '../../../src/protocol/assist-voice.js';
import {controlStepLimit,dangerousVoiceControl,type PartialControlResult} from '../../../src/protocol/voice-control.js';
import type {AssistText} from '../../../src/protocol/screen-assist.js';
import {pureNavigationStop} from '../../../src/protocol/voice-navigation-stop.js';
import {isIncompleteUtterance,isVoiceConfirmation,isVoiceStop,prepareVoiceUtterance,stitchUtterances,stripLeadingFillers,voiceStitchGapMs} from '../../../src/protocol/voice-utterance.js';
import {encodeMonoWav,PauseDetector,PlaybackMeter,PlaybackSpeechFilter,type SpeechBoundary,type SpeechEndpoint} from './voice-audio.js';

export type VoiceBarState={
 phase:'listening'|'checking'|'speaking'|'drafting'|'acting'|'preview'|'ready'|'interrupted'|'unanswered';
 text:string;answer?:AssistText;awaitingReply?:true;localReply?:true;sequence?:number;control?:boolean;issue?:PartialControlResult['issue'];verifiedSteps?:number;
};
type Input={action:'audio';packet:VoicePacket;tentative?:true}|{action:'draft';sequence:number;question:string}|
 {action:'interrupt'|'accept'|'hold';sequence:number};
type Transcript={text?:string};
type Options={
 signal:AbortSignal;streaming:boolean;control?:boolean;hearComputer?:boolean;
 awaitingConfirmation?:boolean|(()=>boolean);
 onSpeechStart?():void;onSpeechQuiet?():void;onSpeechEnd?(silentMs:number,kind?:SpeechEndpoint):void;
 onTranscript?:(segment:number,text:string,final:boolean)=>void;
 onAudioFailure?:(cause:'timeout'|'transcription',tail?:PauseDetector)=>boolean;
 request:(input:Input)=>Promise<Transcript&{id?:string;answer?:AssistText;awaitingReply?:true;localReply?:true;partial?:PartialControlResult;ok?:boolean}>;
 update:(state:VoiceBarState)=>void;fail:(error:unknown)=>void;
};
type Draft={sequence?:number;answer?:AssistText;awaitingReply?:true;localReply?:true};
type Turn={
 filter?:PlaybackSpeechFilter;
 segment:number;frames:Int16Array[];count:number;ended:boolean;id?:string;next:number;sending:boolean;
 boundary?:SpeechBoundary;boundaryFrame?:number;quietStableFrom?:number;grewAt?:number;resumedAt?:number;tailRevised?:boolean;quietTail?:boolean;
 text:string;continuing?:boolean;thinking?:boolean;haltRevised?:boolean;haltPrefix?:string;haltExtended?:boolean;stable:number;previewClosed:boolean;final:boolean;draft?:Draft;
};

// ASR commonly adds a sentence stop in its final packet. Question marks,
// negations, numeric punctuation and other edits must invalidate a preview.
function comparable(text:string){
 return text.replace(/(\p{L})[。.]$/u,'$1');
}
// A bare correction or an open clause can stop work but is not a complete
// replacement utterance. Only the final recognition may retire the hold.
function closedStop(text:string){
 return !/(?:不对(?:一下|操作|执行|吧)?|[，,])(?:[。.!！]+)?$/u.test(text)&&pureNavigationStop(text);
}
// A recognizer may insert spaces and clause delimiters after a breath.
// Use this only to track growth. The actual words, every question mark,
// and the exact final recognition still determine whether to stop.
const stopWords=(text:string)=>text.replace(/[\s，,。.!！]/gu,'');
// Endpoints affect only the wait for silence. No label or action inferred
// here is used to plan or authorize a step.
const missingTarget=/^(?:现在)?(?:请|麻烦|劳驾)?你?(?:帮我|替我|给我)?(?:直接)?(?:打开|启动|调出|切换到|切到|切回|点击|单击|点按|选择)(?:一下)?[。.!！]?$/u;
const single=/^(?:请|麻烦)?(?:帮我)?(?:点击|单击|点按|选[择中]|切(?:换)?[到回至]|回到|恢复|打开|展开|折叠|收起|显示|隐藏)[\p{L}\p{N}]{0,20}(?:按钮|标签页|选项卡|选项|菜单|窗口|视图|工具栏|边栏|导航栏|面板|页面|目录)$/u;
const command=/^(?:点击|单击|点按|点|选择|选中|切(?:换)?[到回至]|回到|打开|展开|折叠|收起|显示|隐藏)[\p{L}\p{N}]{2,20}$/u;
const postfix=/^(?:请|麻烦)?(?:帮我)?把([\p{L}\p{N}]{0,18}(?:菜单|窗口|工具栏|边栏|导航栏|面板|目录)|它)(?:重新)?(展开|收起|折叠|显示|隐藏|打开)(?:来)?$/u;
const disclosure=/^(?:请|麻烦)?(?:帮我)?(?:展开|折叠|收起|显示|隐藏|打开[\p{L}\p{N}]{0,18}(?:栏|面板|菜单|目录)$)/u;
const navigationHint=(hint?:SpeechBoundary)=>hint==='navigation'||hint==='disclosure'||hint==='sequence';
// ASR can move a comma inside the count suffix while appending the
// final verb. Ignore that punctuation only for detecting text growth.
const progressText=(text:string)=>text.replace(/(个(?:动作|操作))[，,](?=按顺序)/u,'$1');
const stepCount=(n:string)=>n==='两'?2:Number(n)||'一二三四五六'.indexOf(n)+1;
function inversePair(first:string,last:string){
 const initial=/^(展开|收起|折叠|显示|隐藏|打开)([\p{L}\p{N}]{2,20})$/u.exec(first);
 if(!initial||!/^(?:然后|接着|再|最后)/u.test(last))return false;
 const rest=last.replace(/^(?:然后|接着|最后)?(?:再)?/u,'');
 const after=postfix.exec(rest);
 const direct=/^(展开|收起|折叠|显示|隐藏|打开)([\p{L}\p{N}]{1,20})$/u.exec(rest);
 const name=after?.[1]??direct?.[2],action=after?.[2]??direct?.[1];
 if(!action||name!=='它'&&name!==initial[2])return false;
 const verbs:Record<string,string[]>={展开:['收起','折叠'],打开:['收起','折叠'],收起:['展开','打开'],折叠:['展开','打开'],显示:['隐藏'],隐藏:['显示']};
 return verbs[initial[1]!]!.includes(action);
}
function closedSequence(stem:string,total?:number){
 // An unfinished enumeration can sound like a complete command. Require
 // an explicit final clause or an exact count, never just a pause after "再".
 const words=stem.replace(/^(?:请|麻烦)?(?:帮我)?(?:在[左右上下][侧边方])?(?:按顺序|依次|首先|先)?/u,'');
 const steps=words.split(/\s*[，,、。]\s*/u);
 // Streaming snapshots often omit the comma until the final. Two verbs
 // with an explicit connector must still name the same reversible target.
 if(steps.length===1&&(total===undefined||total===2)){
  const at=words.search(/然后|接着|最后|再/u);
  return at>0&&inversePair(words.slice(0,at),words.slice(at));
 }
 if(steps.length<2||steps.length>=controlStepLimit||!command.test(steps[0]!))return false;
 // A spoken action count closes the list only when every verb and the
 // number of clauses agree. The suffix never authorizes execution.
 if(total!==undefined){
  return total===steps.length&&steps.every((part,i)=>{
   const action=part.replace(/^(?:然后|接着|最后)?(?:再)?/u,'');
   if(action.includes('它'))return i===1&&inversePair(steps[0]!,part);
   return (command.test(action)||postfix.test(action))&&!/(?:再|然后|接着|切换到|点击|选择|[的到至个])$/u.test(action);
  });
 }
 const last=steps.pop()!;
 if(steps.length===1&&inversePair(steps[0]!,last))return true;
 const counted=/^([\p{L}\p{N}]{2,20})这([二两三四五六2-6])个(?:按钮|标签页|选项卡|选项)$/u.exec(last);
 if(counted){
  const count=stepCount(counted[2]!);
  return count===steps.length+1&&steps.every(step=>/^[\p{L}\p{N}]{2,24}$/u.test(step));
 }
 return last.startsWith('最后')&&command.test(last.slice(2))&&!/(?:再|然后|接着|切换到|点击|选择|[的到至个])$/u.test(last)&&
  steps.slice(1).every(step=>command.test(step.replace(/^(?:然后|接着|再)/u,''))||/^[\p{L}\p{N}]{2,20}$/u.test(step));
}
function boundary(text:string,stable:boolean,grew:boolean,paused:boolean):SpeechBoundary|undefined{
 text=stripLeadingFillers(text);
 if(!text)return;
 // Drop spacing at a script boundary only. A split Latin word may be
 // the beginning of a longer name and must not qualify as a closed one.
 const complete=text.replace(/[。.!！?？]+$/u,'').trim()
  .replace(/(?<=\p{Script=Han})\s+(?=[a-z])|(?<=[a-z])\s+(?=\p{Script=Han})/giu,'');
 const count=/(?<![一二两三四五六七八九十百0-9])[，,、。]?这?([二两三四五六2-6])个(?:动作|操作)[，,]?按顺序执行$/u.exec(complete);
 const stem=count?complete.slice(0,count.index):complete;
 const open=/[，,、；;：:…“”「」"（()）。.！？!?]|\b(?:and|or|with|to)$/iu.test(stem)||
    /(?:先|依次|顺序|然后|接着|以及|并且|再把|不过|但是|不对|改口|说错|等一下|等等|\b(?:first|then)\b)|(?:再|并|和|或|改成|改为|还有|之后|接下来)$/iu.test(stem);
 const navigation=stable&&!/[?？]/u.test(text)&&!dangerousVoiceControl.test(stem)&&
    !/(?:并|和|与|及|或|也|之后|不要|不许|不是|别|取消|如果|之前|时候|输入|写入|填写)/u.test(stem);
 if(open||count)return navigation&&grew&&closedSequence(stem,count?stepCount(count[1]!):undefined)?'sequence':'open';
 if(!stable||paused&&!grew)return;
 // A single snapshot repeated on every packet cannot prove freshness.
 // Keep the original wait unless speech progressed to a closed command.
 const tail=postfix.exec(stem);
 const named=/^(?:请|麻烦)?(?:帮我)?(?:展开|折叠|收起|显示|隐藏)[a-z]{3,24}$/iu.test(stem);
 if(navigation&&!/(?:再|最后|然后|接着)/u.test(stem)&&(single.test(stem)||named||tail&&tail[1]!=='它')){
  if(!grew)return 'sentence';
  return tail||disclosure.test(stem)?'disclosure':'navigation';
 }
 if(!paused&&/[。.!！?？]$/u.test(text)&&/[\p{L}\p{N}]/u.test(stem))return 'sentence';
}
// Shorter waits are restricted to a closed, positively worded command
// or a question. A dictation needs a longer pause and a complete suffix.
// These labels never cross the host boundary or authorize an operation.
const dictationPrefix=/^((?:请|麻烦)?(?:帮我)?(?:在|往)?(?:当前|这个)?(?:输入框|文本框)(?:里|中)?(?:输入|写入|填入))/u;
// ASR can insert a comma between the verb and its object several packets
// late. Ignore just this divider for timing, preserving the host transcript.
const dictationDivider=new RegExp(dictationPrefix.source+'[，,](?=\\p{Script=Han})','u');
const timingText=(text:string)=>text.replace(dictationDivider,'$1');
// A short unpunctuated noun phrase can be the subject of the next
// clause. Keep collecting PCM even if acknowledgements stall mid-pause.
// The lead-in of a dictation does not count towards the spoken content.
function midThought(raw:string){
 const text=timingText(raw).trim().replace(/[。！!]+$/u,'');
 const body=text.replace(dictationPrefix,'');
 if(/[。.!！]$/u.test(raw)||!/\p{Script=Han}/u.test(body)||isVoiceStop(text)||isVoiceConfirmation(text)||
    /(?:[?？]|什么|干嘛|干吗|哪里|哪个|几点|吗|呢|了|吧|谢谢|完毕)$/u.test(body))return false;
 if(body===text&&/^(?:请|麻烦|劳驾|先|再|把|帮我|替我|给我|打开|启动|切|调出|回到|点击|点按|单击|选|展开|折叠|收起|显示|隐藏|恢复|依次|输入|键入|写入|填入|滚动|返回|不要|取消|停止|翻到|[上下]一(?:项|页|个))/u.test(text))return false;
 return body.length<10||/(?:的|和|与|把|从|给|往|在|到|通过|对于|为了|可以|需要|正在|打算|包括|或者|可能|一个|这个|那个)$/u.test(body)||
  /(?:用来|以便|用于|来|去|要|需要|应该|准备|打算|帮我|正在)\p{Script=Han}{1,4}$/u.test(body);
}
function completeClause(text:string,resumed:boolean):SpeechBoundary|undefined{
 const body=stripLeadingFillers(text).trim().replace(/[。.!！?？]+$/u,'');
 if(/^(?:请问)?我(?:现在|当前)?打开的是(?:什么|哪个)(?:界面|窗口|应用|页面)(?:[，,？?。]?(?:我?在)?(?:干嘛|干吗|做什么|干什么))$/u.test(body))return 'question';
 if(resumed)return;
 if(!body||body.length>64||dangerousVoiceControl.test(body)||
    /[，,、；;：:…“”「」"（()）。.！？!?]|不要|不是|别|先|再|然后|接着|取消|或者|不对|改口|等一下|等等|改成|换成|说错|顺便|同时|如果|但是|以及|并且/u.test(body))return;
 if(/^(?:请|麻烦)?(?:帮我)?(?:打开|切换到|切到)(?:云之家|计算器|日历|时钟|备忘录|文本编辑|系统设置|访达|地图|提醒事项)$/u.test(body)||
    /^(?:请|麻烦)?(?:帮我)?(?:返回上一页|前往下一页|向[上下]滚动一页|回到顶部|滚动到底部|切到[上下]一个标签页)$/u.test(body)){
  return /[?？]/u.test(text)?undefined:'utility';
 }
 if(/^(?:请问)?(?:现在几点(?:了|钟)?|今天(?:是)?几月几号|今天(?:是)?星期几|(?:当前|这个|现在的)(?:页面|窗口|界面|屏幕)(?:上|里)?(?:有|显示了?|写了?)什么|我现在在哪(?:一页|个窗口|个页面))$/u.test(body))return 'question';
 if(dictationPrefix.test(body)&&/(?:开会|见面|收到|出发|完成|谢谢|完毕|好了|结束|安排妥当|了)$/u.test(body)&&/^\p{Script=Han}{5,36}$/u.test(body.replace(dictationPrefix,''))&&
    !/[?？]/u.test(text)&&!/(?:和|或|把|的|到|在|为|是|不|改|跟|去|将|于|与|第|点|吗|呢|了再|还有|下午|上午|明天|今天|晚上|一起|需要|准备|计划|请|帮我|输入|写入|填入)$/u.test(body))return 'dictation';
}

const accelerated=(kind?:SpeechBoundary)=>kind==='utility'||kind==='question'||kind==='dictation';

// ASR often emits the object of a command only after getting the last
// audio packet. It can prepare a read-only transcription from a recent
// navigation prefix. Never use this predicate to end speech or plan.
function prepareRecognition(turn:Turn,quiet:number){
 if(quiet<100||quiet>360||turn.tailRevised||turn.count>400||turn.count-quiet/20<30||
    turn.count-(turn.boundaryFrame??0)>=5||turn.grewAt!==undefined&&turn.grewAt<turn.count-quiet/20-25)return false;
 const text=turn.text;
 if(turn.grewAt!==undefined&&navigationHint(boundary(text,true,true,turn.resumedAt!==undefined)))return true;
 // Never seal on a verb alone. A quiet or foreign-language object
 // can still be arriving after the last loud syllable of the verb.
 if(quiet<160||turn.grewAt===undefined||dangerousVoiceControl.test(text)||/吗|么|呢|不|别|或者|取消|填写|输入|然后$|接着$/u.test(text))return false;
 // Keep receiving the entire second object of a sequence. A prefix of
 // the first name does not establish that both names are the same. Only
 // the complete sequence check above may prepare an inverse pair.
 return /^(?:请|麻烦)?(?:帮我)?(?:点击|单击|点按|选择|展开|收起|隐藏|显示|折叠)(?!展开$|收起$|隐藏$|显示$|折叠$)[\p{L}]{1,3}$/u.test(text);
}
function clear(frames:Int16Array[]){
 for(const frame of frames)frame.fill(0);
 frames.length=0;
}
function encode(frames:Int16Array[],wave:boolean,filter?:PlaybackSpeechFilter){
 const samples=new Int16Array(frames.length*320);
 frames.forEach((frame,index)=>samples.set(frame,index*320));
 clear(frames);
 filter?.apply(samples);
 const floats=wave?Float32Array.from(samples,x=>x/32768):undefined;
 const bytes=new Uint8Array(floats?encodeMonoWav(floats):samples.buffer);
 floats?.fill(0);
 let binary='';
 for(let i=0;i<bytes.length;i+=8192)binary+=String.fromCharCode(...bytes.subarray(i,i+8192));
 samples.fill(0);bytes.fill(0);
 return btoa(binary);
}

/** Audio keeps flowing while a provisional draft is in flight. Each lane has
 * its own handoff so a slow model can never hold up the next microphone frame. */
export function voiceBarTurns({signal,streaming,control=false,hearComputer=false,awaitingConfirmation=false,request,update,fail,onSpeechStart,onSpeechQuiet,onSpeechEnd,onTranscript,onAudioFailure}:Options){
 const fast=control&&startVoiceKernel();
 const confirming=()=>typeof awaitingConfirmation==='function'?awaitingConfirmation():awaitingConfirmation;
 // Preserve the 100 ms preview cadence while speaking. Use shorter packets
 // only during the decision window. The 200 ms catch-up cap still applies.
 const packetFrames=control?10:5;
 const playback=control&&hearComputer?new PlaybackMeter():undefined;
 let detector=new PauseDetector(650),current:Turn|undefined,running=!signal.aborted;
 // When the microphone picks up a possible correction, freeze future
 // dispatch first. The final ASR result decides which turn survives.
 let held:{turn:Turn;onset:PauseDetector;settled:Promise<void>;release:()=>void}|undefined;
 let pending:{text:string;quiet:number;turn:Turn}|undefined;
 const lead:Int16Array[]=[];
 let audioGate=Promise.resolve(),modelGate=Promise.resolve(),sequence=0,segment=0;
 function stop(){
  running=false;clear(lead);
  held?.release();held=undefined;
  pending=undefined;
  if(current)clear(current.frames);
  current=undefined;
 }
 function failed(error:unknown){
  if(!running)return;
  stop();fail(error);
 }
 signal.addEventListener('abort',stop,{once:true});
 if(running)update({phase:'listening',text:''});

 function discardDraft(turn:Turn){
  const number=turn.draft?.sequence;
  turn.draft=undefined;
  if(number!==undefined)modelGate=request({action:'interrupt',sequence:number}).then(()=>{}).catch(failed);
 }
 function hold(turn:Turn,number:number){
  let release!:()=>void;
  const settled=new Promise<void>(resolve=>{release=resolve;});
  held={turn,onset:detector,settled,release};
  const paused=request({action:'hold',sequence:number}).then(reply=>{
   if(reply.ok!==true)throw Error('assist_stale');
  });
  audioGate=Promise.all([audioGate,paused]).then(()=>{}).catch(failed);
 }
 function retireHeld(){
  if(!held)return;
  const old=held;held=undefined;
  discardDraft(old.turn);old.release();
 }
 function discard(){
  retireHeld();
  const old=current;
  if(!old)return;
  current=undefined;
  clear(old.frames);discardDraft(old);
  // A delayed start still owns a socket. Cancel it before opening its successor,
  // without waiting for any in-flight audio or final transcript to return.
  if(streaming||old.id)audioGate=audioGate.then(async()=>{
   if(running&&old.id)await request({action:'audio',packet:{action:'cancel',id:old.id}});
  }).catch(failed);
 }
 function interrupt(){
  if(!running)return;
  clear(lead);detector=new PauseDetector(650);
  pending=undefined;
  discard();update({phase:'interrupted',text:''});
 }
 function dispatchPending(){
  const hold=pending;
  if(!hold||!running)return;
  pending=undefined;
  hold.turn.text=hold.text;hold.turn.final=true;
  current=hold.turn;
  void draft(hold.turn);
 }

 function publish(turn:Turn){
  const {answer,sequence:number,awaitingReply,localReply}=turn.draft??{};
  if(!answer||number===undefined)return;
  if(!turn.final){update({phase:'preview',text:turn.text,answer});return;}
  // Only the final transcript can make an answer context for the next turn.
  turn.draft=undefined;
  modelGate=request({action:'accept',sequence:number}).then(()=>{
   if(current!==turn)return;
   current=undefined;update({phase:'ready',text:turn.text,answer,...(control?{control:true}:{}),...(awaitingReply?{awaitingReply}:localReply?{localReply}:{})});
  }).catch(failed);
 }
 async function draft(turn:Turn){
  const job:Draft={};
  turn.draft=job;
  if(!control)update({phase:'drafting',text:turn.text});
  await modelGate;
  if(current!==turn||turn.draft!==job)return;
  try{
   job.sequence=++sequence;
   if(control)update({phase:'acting',sequence:job.sequence,text:turn.text});
   const result=await request({action:'draft',sequence,question:turn.text});
   if(held?.turn===turn)await held.settled;
   if(current!==turn||turn.draft!==job)return;
   if(result.partial){
    const {issue,verifiedSteps}=result.partial;
    if(!control||!turn.final||result.ok!==true||result.answer||
       !Number.isSafeInteger(verifiedSteps)||verifiedSteps<1||verifiedSteps>=controlStepLimit||
       (issue!=='protocol'&&issue!=='provider'&&issue!=='capture'))throw Error('assist_model');
    current=undefined;
    update({phase:'unanswered',text:turn.text,issue,verifiedSteps});
    return;
   }
   if(!result.answer)throw Error('assist_model');
   job.answer=result.answer;job.awaitingReply=result.awaitingReply;job.localReply=result.localReply;
   publish(turn);
  }catch(error){
   if(held?.turn===turn)await held.settled;
   if(current!==turn||turn.draft!==job)return;
   const code=error instanceof Error?error.message:String(error);
   if(control&&turn.final&&(code==='assist_control_protocol'||code==='assist_control_provider')){
    // The desktop has already retired this turn. Keep the next sequence fresh,
    // without accepting failed context or repeating any dispatched action.
    current=undefined;
    update({phase:'unanswered',text:turn.text,issue:code==='assist_control_protocol'?'protocol':'provider'});
    return;
   }
   failed(error);
  }
 }
 function transcript(turn:Turn,result:Transcript,final:boolean,sentThrough=turn.count){
  if(current!==turn)return;
  const raw=result.text?.trim()??'';
  if(raw.length>2000)throw Error('voice_transcript_too_long');
  const text=final?prepareVoiceUtterance(raw,{awaitingConfirmation:confirming()}):stripLeadingFillers(raw)||raw;
  // Display partial text independently. Only a final, nonempty recognition
  // can authorize this segment's control request.
  if(raw&&(final||turn.text!==text)){
   onTranscript?.(turn.segment,raw,final);
   turn.thinking=!final&&midThought(text);
   turn.continuing=!final&&(isIncompleteUtterance(text)||control&&missingTarget.test(text.replace(/ +/gu,''))||
    /(?:[，,、：:…]|(?:然后|接着|以及|并且|还有|但是|因为|我想|帮我看一下|先把|改成|改为|比如|我说的是|\b(?:and|then|because))[。.!！]?)$/iu.test(text));
  }
  if(control&&!final){
   // Acknowledgements carry snapshots. Measure their age at the end of
   // the dispatched packet, never at the time a delayed reply arrives.
   const lastVoice=turn.count-detector.silentMs/20;
   const recent=!!text&&turn.count-sentThrough<5;
   // A sentence stop or exclamation appended to a growing label is
   // neither a word nor a correction. Keep the exact text for the host.
   const spoken=(s:string)=>s.replace(/(\p{L})[。.!！]$/u,'$1');
   const changed=spoken(text)!==spoken(turn.text);
   // Recognition can trail the breath between clauses. If no prefix was
   // known at resumption, start tracking one now. It cannot by itself end
   // the turn: a later, fresh packet must add words to that exact prefix.
   const words=held?stopWords(text):'';
   if(held&&turn.haltPrefix===''&&recent&&sentThrough>(turn.resumedAt??0)&&/[\p{L}\p{N}]/u.test(words)){
    turn.haltPrefix=words;
    turn.haltExtended=true;
   }
   const prior=held&&changed?stopWords(turn.text):'';
   const sameStopWords=held&&changed&&!!text&&words===prior;
   const appending=!!held&&changed&&recent&&!!prior&&words.startsWith(prior)&&words.length>prior.length;
   if(held&&changed&&!sameStopWords&&turn.text){
    if(!appending)turn.haltRevised=true;
    else if(sentThrough>lastVoice&&closedStop(turn.text))turn.haltExtended=true;
   }
   if(!recent){
    if(sentThrough>lastVoice&&turn.text)turn.tailRevised=true;
    turn.grewAt=undefined;
   }
   else if(changed){
    const previous=progressText(fast?timingText(turn.text):turn.text),next=progressText(fast?timingText(text):text);
    // A recognizer may repunctuate the same words after a breath. Only
    // an explicit continuation of that exact clause counts as growth.
    const clause=comparable(previous);
    const old=turn.resumedAt!==undefined&&clause!==previous&&next.startsWith(clause)&&
     /^[，,、。]?(?:然后|接着|再|最后)/u.test(next.slice(clause.length))?clause:previous;
    if(sentThrough>lastVoice&&!next.startsWith(old)&&!sameStopWords){
     if(appending&&closedStop(text))turn.haltExtended=true;
     else turn.tailRevised=true;
    }
    if(sentThrough<=(turn.resumedAt??0)||old.length<2||!next.startsWith(old))turn.grewAt=undefined;
    else if(/[\p{L}\p{N}]/u.test(next.slice(old.length)))turn.grewAt=sentThrough;
   }
   if(!recent||sentThrough<=lastVoice)turn.quietStableFrom=undefined;
   else if(changed||turn.quietStableFrom===undefined)turn.quietStableFrom=sentThrough;
   const unchanged=sentThrough-(turn.quietStableFrom??sentThrough);
   const stable=unchanged>=10;
   const grew=turn.grewAt!==undefined&&turn.grewAt>=lastVoice-25;
   // A growing command already stable during speech can use the quiet tail
   // for its final check. A new word in the tail still needs an identical
   // later snapshot. A withdrawal or stalled reply keeps the full wait.
   const freshWord=grew&&!turn.tailRevised&&turn.grewAt!==undefined&&
    (turn.grewAt<=lastVoice?unchanged>=4:turn.grewAt===turn.quietStableFrom&&unchanged>=2);
   const hint=boundary(text,stable||freshWord,grew,turn.resumedAt!==undefined);
   // A complete standalone or compound stop may shorten only a held turn,
   // after unchanged snapshots in the same stretch of actual silence.
   const continuedStop=turn.haltPrefix&&sentThrough>(turn.resumedAt??0)&&
    words.startsWith(turn.haltPrefix)&&/[\p{L}\p{N}]/u.test(words.slice(turn.haltPrefix.length));
   // A delayed extension of a stop needs twice the normal stable silence
   // after its last word. Replacements, withdrawals and late packets
   // still cannot shorten the wait, even if the text later looks valid.
   const stableStop=turn.haltExtended?unchanged>=20:stable;
   turn.boundary=held&&stableStop&&(!turn.resumedAt||continuedStop)&&!turn.tailRevised&&!turn.haltRevised&&!turn.continuing&&closedStop(text)?
    'halt':hint==='sentence'&&!stable?undefined:hint;
   if(fast&&!held&&!confirming()&&!turn.tailRevised&&!turn.continuing&&
      recent&&grew&&unchanged>=7&&!navigationHint(hint)){
    const candidate=timingText(text);
    // A second, complete question may follow a breath. Growth must
    // have occurred after the microphone actually resumed.
    const closed=completeClause(candidate,turn.resumedAt!==undefined);
    if(closed==='question'||closed==='utility'||stable&&closed==='dictation'&&(hint!=='open'||candidate!==text))turn.boundary=closed;
   }
   turn.boundaryFrame=sentThrough;
  }
  if(held&&final){
   if(!text){
    // The main process released the same paused turn on confirmed silence.
    // Reconnect its in-flight promise. Do not issue another draft or approval.
    const old=held;held=undefined;current=old.turn;
    detector=old.onset.afterSilence(detector);
    clear(lead);clear(turn.frames);old.release();
    update({phase:'acting',sequence:current.draft!.sequence,text:current.text});
    return;
   }
   retireHeld();
  }
  if(!text){
   if(final){
    discard();
    update({phase:'listening',text:pending?.text??''});
   }
   return;
  }
  if(comparable(turn.text)!==comparable(text)){
   discardDraft(turn);
   turn.text=text;turn.stable=0;
   if(!final)update({phase:held?'checking':'speaking',text});
  }else{turn.text=text;turn.stable++;}
  if(final){
   let spoken=text;
   if(pending){
    spoken=isVoiceStop(spoken)||confirming()&&isVoiceConfirmation(spoken)?spoken:stitchUtterances(pending.text,spoken);
    pending=undefined;
    turn.text=spoken;
   }
   // Confirmation replies stay eligible while a prompt is waiting. Fillers
   // never become approvals, and incomplete fragments wait for a short gap.
   if(!confirming()&&isIncompleteUtterance(spoken)&&!isVoiceStop(spoken)&&!turn.draft){
    pending={text:spoken,quiet:0,turn};
    current=undefined;
    update({phase:'listening',text:spoken});
    return;
   }
   turn.final=true;
   if(turn.draft)publish(turn);
   else void draft(turn);
  }else if(!control&&!turn.ended&&!turn.previewClosed&&turn.stable>=3&&text.replace(/[^\p{L}\p{N}]/gu,'').length>=4){
   // Screen actions can only start from final speech. Text-only drafts can preview once.
   turn.previewClosed=true;void draft(turn);
  }
 }
 function audioError(turn:Turn,error:unknown){
  if(current!==turn)return;
  const code=error instanceof Error?error.message:'';
  if(!held&&code==='voice_no_speech'){
   if(!turn.ended)detector=new PauseDetector(650);
   transcript(turn,{},true);
   return;
  }
  // A recognition failure is never a final transcript. Discard this
  // utterance (including an unfinished prefix) and wait for fresh speech.
  if(!held&&!turn.draft&&!turn.previewClosed&&!turn.final&&!confirming()&&
     (code==='voice_request_timeout'||code==='voice_transcription_failed')&&
     onAudioFailure?.(code==='voice_request_timeout'?'timeout':'transcription',turn.ended?undefined:detector)){
   pending=undefined;
   clear(lead);discard();detector=new PauseDetector(650);
   update({phase:'listening',text:''});
   return;
  }
  failed(error);
 }
 function endSpeech(turn:Turn,kind:SpeechEndpoint){
  const quiet=detector.silentMs;
  turn.ended=true;
  detector=control?detector.next():new PauseDetector(650);
  onSpeechEnd?.(quiet,kind);
 }
 async function drain(turn:Turn){
  const id=turn.id;
  if(turn.sending||!id)return;
  turn.sending=true;
  try{
   while(current===turn){
    const quiet=control?detector.silentMs:0;
    // Poll once per 20 ms frame only around a potential early endpoint.
    // Preserve all samples and the one-in-flight limit on a slow stream.
    const minimum=quiet>=180&&quiet<=300?1:quiet>=40&&quiet<=600?2:5;
    if(!turn.ended&&turn.frames.length<minimum)break;
    const final=turn.ended&&turn.frames.length<=packetFrames;
    // Overlap server recognition only. The actual endpoint, all PCM,
    // approval and the single finish packet still follow the detector.
    if(control&&!held&&!turn.ended&&turn.quietTail===undefined&&
       turn.frames.length<=packetFrames&&prepareRecognition(turn,quiet)){
     turn.quietTail=true;
    }
    const pcm=encode(turn.frames.splice(0,packetFrames),false,turn.filter);
    const sentThrough=turn.count-turn.frames.length;
    const result=await request({action:'audio',packet:{
     action:final?'finish':'audio',id,sequence:turn.next++,pcm,...(turn.quietTail?{quietTail:true as const}:{})
    }});
    if(final)turn.id=undefined;
    transcript(turn,result,final,sentThrough);
    if(final)return;
    // The endpoint may have passed while this packet was in flight. Only
    // unsent PCM from the same uninterrupted silence can be the final
    // packet. A delayed reply, a revision or a resumed voice keeps listening.
    const hint=turn.boundary,queued=turn.frames.length;
    if(control&&current===turn&&!turn.ended&&!turn.tailRevised&&
       (navigationHint(hint)||accelerated(hint)||hint==='halt')&&turn.boundaryFrame===sentThrough&&
       queued>0&&queued<5&&detector.silentMs>queued*20){
     const kind=detector.endpoint(true,hint);
     if(kind)endSpeech(turn,kind);
    }
   }
  }catch(error){audioError(turn,error);}
  finally{turn.sending=false;}
 }
 function startStream(turn:Turn){
  audioGate=audioGate.then(async()=>{
   if(current!==turn)return;
   const {id}=await request({action:'audio',packet:{action:'start'},...(held?{tentative:true}:{})});
   if(!id)throw Error('voice_stream_closed');
   turn.id=id;
   if(current===turn)void drain(turn);
  }).catch(error=>audioError(turn,error));
 }
 async function submitWave(turn:Turn){
  await audioGate;
  if(current!==turn)return;
  try{
   const id=turn.id=crypto.randomUUID();
   const audioBase64=encode(turn.frames,true,turn.filter);
   const result=await request({action:'audio',packet:{action:'transcribe',id,audioBase64},...(held?{tentative:true}:{})});
   turn.id=undefined;
   transcript(turn,result,true);
  }catch(error){audioError(turn,error);}
 }
 function receive(pcm:Int16Array){
  if(!running){pcm.fill(0);return;}
  if(pcm.length!==320){pcm.fill(0);failed(Error('voice_audio_invalid'));return;}
  // A replacement recording revokes the old control turn, including while
  // its final ASR packet is pending. Demand speech before discarding it.
  const replacing=control&&!!current?.ended;
  // A delayed partial may describe an earlier clause. Keep listening
  // when acknowledgements stop or the unsent queue covers a full packet.
  let hint=current?.ended?undefined:current?.boundary;
  if((navigationHint(hint)||accelerated(hint)||hint==='halt')&&current?.sending)hint=undefined;
  if(hint&&hint!=='open'&&current&&(current.frames.length>=5||
     current.count-(current.boundaryFrame??0)>=(hint==='sentence'?15:8)))hint=undefined;
  // Keep a breath after a trailing connector in the same recording. Do
  // not delay a stop, a correction, or a complete navigation command.
  if(!held&&current?.continuing&&!current.ended&&!navigationHint(hint)&&hint!=='halt')
   hint='continuation';
  else if(control&&streaming&&!held&&current&&!current.ended&&!confirming()&&
          !navigationHint(hint)&&!accelerated(hint)&&hint!=='halt'&&
          (current.thinking||!current.text&&detector.shortOnset)){
   // Quiet speech coming through speakers can fall below the detector
   // before the last syllable and rise above it only after the next one.
   hint=playback?'continuation':'thought';
  }
  const priorQuiet=detector.silentMs;
  const started=detector.started;
  const activity=playback?.measure(pcm,started);
  const ended=detector.push(activity??pcm,replacing,control,hint);
  activity?.fill(0);
  if(!detector.started){
   if(pending){
    pending.quiet+=20;
    if(pending.quiet>=voiceStitchGapMs)dispatchPending();
   }
   lead.push(pcm);
   // Retain initial consonants while waiting for a voiced syllable. Trim
   // promptly if the old answer arrives before this becomes a correction.
   // Five voiced frames can follow a long unvoiced onset. Keep the
   // preceding half second for control speech, without delaying onset.
   while(lead.length>(replacing||control?25:12))lead.shift()!.fill(0);
   return;
  }
  if(!started){
   const number=current?.draft?.sequence;
   if(replacing&&current&&number!==undefined)hold(current,number);
   else discard();
   const frames=lead.splice(0);
   current={filter:playback?new PlaybackSpeechFilter(frames):undefined,segment:++segment,frames,count:frames.length,ended:false,next:0,sending:false,text:'',stable:0,previewClosed:false,final:false};
   if(streaming)startStream(current);
   update({phase:held?'checking':'speaking',text:''});
  }
  const turn=current;
  if(!turn){pcm.fill(0);return;}
  turn.frames.push(pcm);
  if(++turn.count>1500){failed(Error('voice_audio_too_long'));return;}
  const silentMs=detector.silentMs,kind=detector.endpointKind;
  if(control&&priorQuiet&&silentMs===0){
   if(turn.quietTail)turn.quietTail=false;
   if(priorQuiet>=100)turn.grewAt=undefined;
   if(priorQuiet>=160){
    turn.resumedAt=turn.count;
    if(held)turn.haltPrefix=stopWords(turn.text);
   }
   turn.boundary=undefined;turn.quietStableFrom=undefined;turn.tailRevised=undefined;
  }
  try{
   if(!started)onSpeechStart?.();
   // PCM advances in exact 20 ms increments. Only a new stretch of
   // silence can cross the prefetch threshold again.
   if(control&&silentMs===80)onSpeechQuiet?.();
   if(ended)endSpeech(turn,kind);
  }catch(error){failed(error);return;}
  if(current!==turn)return;
  if(streaming)void drain(turn);
  else if(ended)void submitWave(turn);
 }
 return {receive,interrupt};
}
