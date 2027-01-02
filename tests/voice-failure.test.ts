import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {readFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {setImmediate as flush} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {act,createElement} from 'react';
import {voiceBarTurns} from '../desktop/renderer/src/voice-bar-turns.js';
import {VoiceBar} from '../desktop/voice-bar.js';
import {VoiceComputer} from '../desktop/voice-computer.js';
import {VoicePerformance} from '../desktop/voice-performance.js';
import {privateTempDir} from './helpers/private-temp.js';
import {withClickDom} from './helpers/react-act-dom.js';

const target={roomId:'room',botId:'bot',name:'成员'};
const info={ok:true,stamp:'stamp',model:'model',provider:'https://image.test',asr:'https://speech.test'};

test('单次识别超时保留收音，不截取断句余音，下一句只执行一次，连续失败关麦',async t=>{
 const folder=privateTempDir(join(process.cwd(),'node_modules/.kteam-voice-failure-'));
 t.after(()=>rmSync(folder,{recursive:true,force:true}));
 const file=join(folder,'strip.mjs');
 await build({entryPoints:['desktop/renderer/src/voice-strip.tsx'],outfile:file,platform:'node',format:'esm',
  jsx:'automatic',packages:'external',bundle:true,loader:{'.css':'empty'},
  plugins:[{name:'isolated-audio',setup(builder){
   builder.onResolve({filter:/voice-capture$/},()=>({path:'capture',namespace:'test'}));
   builder.onLoad({filter:/.*/,namespace:'test'},()=>({contents:'export const microphone=(...args)=>window.capture(...args)'}));
  }}]});
 const {VoiceStrip}=await import(pathToFileURL(file).href);
 for(const stage of ['start','audio','finish','transcribe'])await withClickDom(async dom=>{
  let signal!:AbortSignal,receive!:(pcm:Int16Array)=>void,opens=0,fail=true,failed=0;
  const actions:string[]=[],drafts:string[]=[];
  Object.assign(window,{
   pointAssist:{onToggle:()=>()=>{},voiceBar:async(input:any)=>{
    actions.push(input.action);
    if(input.action==='inspect')return {...info,followFront:true,streaming:stage!=='transcribe'};
    if(input.action==='begin')return {id:'mic'};
    if(input.action==='audio'){
     const packet=input.packet;
     if(fail&&packet.action===stage){
      failed++;
      throw Error(stage==='transcribe'?'voice_transcription_failed':'voice_request_timeout');
     }
     if(packet.action==='start')return {id:randomUUID()};
     if(['audio','transcribe','finish'].includes(packet.action))return {text:'打开日历'};
    }
    if(input.action==='draft'){
     drafts.push(input.question);
     return {answer:{suggestion:'已打开日历',draft:'',tradeoff:''}};
    }
    return {ok:true};
   }},
   capture:async(s:AbortSignal,feed:typeof receive)=>{signal=s;receive=feed;opens++;},
  });
  const frames=async(count:number,sample=1500)=>act(async()=>{
   for(let i=0;i<count;i++)receive(new Int16Array(320).fill(sample));
   await flush();
  });
  const say=async()=>{await frames(14);await frames(115,0);};
  await dom.mount(createElement(VoiceStrip,{target,autoStart:true}));
  if(stage==='start'||stage==='audio'){
   await frames(14);await frames(22);await frames(115,0);
  }else await say();
  assert.equal(failed,1);assert.equal(signal.aborted,false);assert.equal(opens,1);
  assert.equal(actions.filter(v=>v==='speechCancel').length,1);
  assert.deepEqual(drafts,[]);assert.match(dom.markup(),/未执行。请重新说一遍/);
  fail=false;await say();
  assert.deepEqual(drafts,['打开日历'],stage+' '+actions.join(','));assert.match(dom.markup(),/已打开日历/);
  assert.doesNotMatch(dom.markup(),/请重新说一遍/);
  fail=true;await say();assert.equal(signal.aborted,false);
  await say();assert.equal(signal.aborted,true);assert.equal(opens,1);assert.equal(failed,3);
  assert.deepEqual(drafts,['打开日历']);assert.match(dom.markup(),/语音识别失败，已停止聆听/);
 });
});

test('转写服务鉴权、限额、会话过期、等待批准及已有草稿或暂停动作时均不走恢复分支',async()=>{
 for(const mode of ['voice_auth_failed','voice_quota_exceeded','voice_stream_closed','assist_permission','integration_changed','unknown','confirm','preview','hold']){
  const controller=new AbortController(),errors:unknown[]=[],calls:string[]=[];
  let resume=0,previous=mode==='hold';
  const streaming=mode==='preview';
  const turns=voiceBarTurns({signal:controller.signal,control:!streaming,streaming,
   awaitingConfirmation:mode==='confirm',update(){},fail:error=>errors.push(error),
   onAudioFailure:()=>{resume++;return true;},
   async request(input){
    calls.push(input.action);
    if(input.action==='draft')return new Promise(()=>{});
    if(input.action!=='audio')return {ok:true};
    if(input.packet.action==='start')return {id:'s'};
    if(input.packet.action==='audio'||previous)return {text:'一段明确的请求'};
    throw Error(['preview','hold','confirm'].includes(mode)?'voice_request_timeout':mode);
   }});
  const say=async()=>{
   for(let j=0;j<23;j++)turns.receive(Int16Array.from({length:320},(_,i)=>{
    const t=(320*j+i)/16000;return 2000*Math.sin(2*Math.PI*(165*t+280*t*t));
   }));
   await flush();
   for(let j=0;j<75;j++)turns.receive(new Int16Array(320));
   await flush();
  };
  if(previous){await say();previous=false;}
  await say();await say();
  assert.equal(resume,0,mode);assert.equal(errors.length,1,mode);
  assert.equal(calls.filter(action=>action==='draft').length,['preview','hold'].includes(mode)?1:0,mode);
  assert.equal(calls.includes('hold'),mode==='hold');assert.ok(!calls.includes('accept'));
  controller.abort();
 }
});

test('主机在动作前仅记数值阶段和受限错误类别，诊断不占下一轮序号',async t=>{
 const root=privateTempDir(join(tmpdir(),'kteam-voice-failure-'));
 const performance=new VoicePerformance(root);
 const privateText='FICTIONAL_PRIVATE_TEXT';
 const bar=new VoiceBar(async(_route,raw)=>{
  const body=raw as {action:string;packet?:{action:string}};
  if(body.action==='inspectVoice')return {...info,streaming:false};
  if(body.action==='voiceAudio')throw Error(privateText);
  return {ok:true};
 },undefined,()=>new VoiceComputer({
  async controlList(){return [];},
  async frontControl(){return {id:randomUUID(),windowKey:'k',label:privateText,app:'demo',identity:'k'};},
  startControl(){},async observe(){throw Error('assist_capture');},
  async perform(){assert.fail('unexpected action');},close(){},
 }),{notify(){},performance});
 t.after(()=>{bar.close();rmSync(root,{recursive:true,force:true});});
 const send=async(input:unknown):Promise<any>=>bar.invoke(target,input);
 const {stamp}=await send({action:'inspect',control:true,followFront:true});
 const {id}=await send({action:'begin',stamp,control:true,confirmed:true});
 await send({action:'speechStart',id});
 const audioBase64=Buffer.alloc(128,1).toString('base64');
 await assert.rejects(send({action:'audio',id,packet:{action:'transcribe',id:randomUUID(),audioBase64}}),{message:privateText});
 await send({action:'speechCancel',id});
 performance.record({sequence:1,failed:0});
 await send({action:'stop',id});
 const lines=readFileSync(join(root,'voice-performance.jsonl'),'utf8');
 for(const value of [id,audioBase64,privateText])assert.ok(!lines.includes(value));
 const rows=lines.trim().split('\n').map(row=>JSON.parse(row));
 assert.equal(rows.length,2);assert.ok(rows.every(row=>Object.values(row).every(Number.isFinite)));
 assert.equal(rows[0].failureKind,400);assert.equal(rows[0].failed,1);assert.equal(rows[1].sequence,1);
});
