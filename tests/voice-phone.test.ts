import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import {mkdirSync,rmSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {join,resolve} from 'node:path';
import {setImmediate,setTimeout as wait} from 'node:timers/promises';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {createElement} from 'react';
import {createDesktopAPI} from '../desktop/semantic-api.js';
import type {PhoneCommand,PhoneFrame} from '../desktop/voice-phone-contract.js';
import {sharedRuntime} from '../src/runtime/native.js';
import {hostRequest} from '../src/service/client.js';
import {initConfig} from '../src/service/config.js';
import {startHost} from '../src/service/server.js';
import {respondToDistillation} from './helpers/memory-distillation.js';
import {privateTempDir} from './helpers/private-temp.js';
import {realUpstreams} from './helpers/real-upstreams.js';
import {withClickDom} from './helpers/react-act-dom.js';

const target={roomId:'room',botId:'bot'};
const config=(realtime=false)=>({revision:'r',settings:{voice:{
 asrEnabled:true,profiles:{},hasRealtimeApiKey:realtime,
}}});

test('小K通话入口使用原会话打开浮窗，拒绝或失败时不在本页重试开麦',async t=>{
 const folder=privateTempDir(join(process.cwd(),'node_modules/.kteam-phone-entry-'));
 t.after(()=>rmSync(folder,{force:true,recursive:true}));
 const file=join(folder,'entry.mjs');
 await build({entryPoints:['desktop/renderer/src/voice-call.tsx'],bundle:true,platform:'node',format:'esm',
  packages:'external',jsx:'automatic',loader:{'.css':'empty','.svg':'text'},outfile:file});
 await withClickDom(async dom=>{
  const actions:string[]=[];
  Object.assign(window,{kteam:{
   integrationSettings:async()=>actions.push('local'),mainMicrophone:async()=>actions.push('mic'),
   openAssistantPhone:async(room:string)=>{
    actions.push(room);
    if(actions.length===1)return {ok:false,code:'voice_busy'};
    if(actions.length===3)throw Error('private failure');
    return {ok:true};
   }
  }});
  const {VoiceCall}=await import(pathToFileURL(file).href);
  await dom.mount(createElement(VoiceCall,{...target,assistant:true,name:'小K',messages:[],notice:(s:string)=>actions.push(s)}));
  for(let i=0;i<3;i++)await dom.click('语音通话');
  assert.equal(actions.join('|'),'room|请先结束正在进行的录音、通话或协作。|room|暂时无法打开小K通话，请稍后重试。|room');
 });
});

async function media(t:TestContext,api:object={}){
 const folder=privateTempDir(join(process.cwd(),'node_modules/.kteam-phone-'));
 t.after(()=>rmSync(folder,{force:true,recursive:true}));
 const file=join(folder,'phone.mjs');
 await build({
  entryPoints:['desktop/renderer/src/voice-phone.ts'],bundle:true,platform:'node',format:'esm',packages:'external',outfile:file,
  define:{window:'testWindow',navigator:'testWindow.navigator','globalThis.navigator':'testWindow.navigator',
   AudioContext:'testWindow.AudioContext',AudioWorkletNode:'testWindow.AudioWorkletNode',document:'testWindow.document'},
  banner:{js:'export const testWindow=Object.assign(new EventTarget(),{kteam:{}});'}
 });
 const {testWindow:w,connectAssistantPhone}=await import(pathToFileURL(file).href);
 const frames:PhoneFrame[]=[],reservations:string[]=[],reads:string[]=[],requests:string[]=[];
 let command!:(command:PhoneCommand)=>void,playing='',tracks=0,port:any;
 Object.assign(w.kteam,{
  onPhoneCommand(callback:typeof command){command=callback;return ()=>{};},
  sendPhoneFrame(frame:PhoneFrame){frames.push(frame);},
  async mainMicrophone(token?:string,id?:string){reservations.push(token??id!);if(!token)return 'token';},
  integrationSettings:async()=>config(),transcribeAudio:async()=>({text:'帮我看看今天的进度'}),
  send:async()=>({messageId:'origin'}),messages:async()=>({messages:[]}),workRecords:async()=>({jobs:[]}),
  readAloud:async({messageId}:{messageId:string})=>{reads.push(messageId);playing=messageId;},
  speechStatus:async()=>({speakingId:playing}),stopSpeech:async()=>{playing='';},...api,
 });
 Object.assign(w,{
  document:{baseURI:'file:///voice-phone/'},
  navigator:{platform:'MacIntel',mediaDevices:{async getUserMedia(){
   tracks++;const track={readyState:'live',stop(){tracks--;}};
   return {getAudioTracks:()=>[track],getTracks:()=>[track]};
  }}},
  AudioWorkletNode:class {port=port={close(){}};disconnect(){}connect(){return this;}},
  AudioContext:class {
   audioWorklet={async addModule(){}};currentTime=0;
   state='running';
   constructor(readonly options:{sampleRate:number}){}
   createMediaStreamSource(){return {connect:(node:any)=>node};}
   createBuffer(){return {duration:.1,getChannelData:()=>new Float32Array(320)};}
   createBufferSource(){return {connect(){},start(){requests.push('play');},stop(){requests.push('silence');}};}
   async suspend(){requests.push('pause-'+this.options.sampleRate);this.state='suspended';}
   async resume(){if(this.state==='suspended')requests.push('resume-'+this.options.sampleRate);this.state='running';}
   async close(){this.state='closed';}
  }
 });
 t.after(connectAssistantPhone());
 const feed=(count:number,value:number|((n:number)=>Int16Array))=>{
  for(let n=0;n<count;n++)port.onmessage?.({data:typeof value==='number'?new Int16Array(320).fill(value):value(n)});
 };
 const start=async(id='one',member=target)=>{command({id,action:'start',...member});await setImmediate();};
 const say=()=>{feed(15,2400);feed(60,0);};
 return {w,frames,start,feed,say,reservations,reads,requests,command,get tracks(){return tracks;},get playing(){return playing;}};
}

test('浮窗通话只在等待原消息时读取助理会话，以真实工作回执关联字幕和朗读',async t=>{
 const fixture=await realUpstreams();
 let host:Awaited<ReturnType<typeof startHost>>|undefined;
 t.after(async()=>{try{await host?.close();}finally{await fixture.close();}});
 const root=join(fixture.root,'host'),model=join(fixture.root,'model');
 mkdirSync(root,{mode:0o700});mkdirSync(model,{mode:0o700});
 const previous=process.env.KTEAM_MODEL_CONFIG_DIR,runtime=process.env.KTEAM_RUNTIME_ENTRY;
 process.env.KTEAM_MODEL_CONFIG_DIR=model;process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
 t.after(()=>{
  if(previous)process.env.KTEAM_MODEL_CONFIG_DIR=previous;else delete process.env.KTEAM_MODEL_CONFIG_DIR;
  if(runtime)process.env.KTEAM_RUNTIME_ENTRY=runtime;else delete process.env.KTEAM_RUNTIME_ENTRY;
 });
 const provider=createServer(async(req,res)=>{
  let raw='';for await(const chunk of req)raw+=chunk;
  if(respondToDistillation(raw,res))return;
  res.writeHead(200,{'content-type':'text/event-stream'});
  for(const choice of [{index:0,delta:{role:'assistant',content:'今天完成了三件事。'},finish_reason:null},{index:0,delta:{},finish_reason:'stop'}])
   res.write('data: '+JSON.stringify({id:'phone',object:'chat.completion.chunk',model:'phone-test',choices:[choice]})+'\n\n');
  res.end('data: [DONE]\n\n');
 });
 await new Promise<void>(done=>provider.listen(0,'127.0.0.1',done));
 t.after(()=>new Promise<void>(done=>provider.close(()=>done())));
 const core=await sharedRuntime(),settings=await core.loadConfig();
 settings.providers.fixture={protocol:'openai_legacy',apiKey:'local-key',baseUrl:'http://127.0.0.1:'+(provider.address() as {port:number}).port+'/v1'};
 settings.models.fixture={provider:'fixture',model:'phone-test'};settings.defaultModelId='fixture';
 writeFileSync(join(model,'config.json'),JSON.stringify(settings),{mode:0o600});
 const upstream=fixture.upstream.options;
 initConfig(root,{version:1,brokerUrl:upstream.brokerUrl,kswarmUrl:upstream.kswarmUrl,brokerTokenFile:join(root,'broker-token'),kswarmTokenFile:join(root,'kswarm-token')});
 writeFileSync(join(root,'broker-token'),upstream.brokerToken,{mode:0o600});
 writeFileSync(join(root,'kswarm-token'),upstream.kswarmToken,{mode:0o600});
 host=await startHost({root,upstream});
 const api=createDesktopAPI((route,value)=>hostRequest(root,'kteam-main',route,value));
 const {roomId,botId}=await api.ensureAssistant();
 let pages=0;
 const a=await media(t,{send:api.send,workRecords:api.workRecords,messages:(args:any)=>{pages++;return api.messages(args);}});
 await a.start('one',{roomId,botId});assert.equal(pages,0);a.say();
 const limit=Date.now()+40_000;
 while(Date.now()<limit&&!a.reads.length&&a.frames.at(-1)?.stage!=='failed')await wait(50);
 assert.equal(a.reads.length,1,JSON.stringify(a.frames.at(-1)));
 const count=pages;
 const messages=(await api.messages({roomId,tail:true})).messages;
 const origin=messages.filter((m:any)=>m.sender.kind==='user'&&m.text==='帮我看看今天的进度');
 assert.equal(origin.length,1);
 const answer=messages.find((m:any)=>m.messageId===a.reads[0]);
 assert.equal(answer.text,'今天完成了三件事。');
 assert.ok((await api.workRecords({roomId})).jobs.some((job:any)=>job.originId===origin[0].messageId&&
   job.results.some((r:any)=>r.botId===botId&&r.taskRef===answer.workRef&&r.messageId===answer.messageId)));
 await wait(200);
 assert.equal(a.frames.at(-1)?.user,origin[0].text);assert.equal(a.frames.at(-1)?.reply,answer.text);
 assert.equal(a.frames.at(-1)?.phase,'speaking');assert.equal(pages,count);
 a.command({id:'one',action:'stop'});await setImmediate();
 assert.equal(a.playing,'');assert.equal(a.tracks,0);assert.equal(a.frames.at(-1)?.stage,'ended');
});

test('双工通话拒绝重复启动和过期控制，静音不传输入，按轮替换字幕，关闭等音频确认',async t=>{
 let release!:()=>void,interrupt=1,user='今天天气',reply='',audio='';
 const end=new Promise<void>(resolve=>{release=resolve;});
 const calls:any[]=[];
 const a=await media(t,{integrationSettings:async()=>config(true),voiceDuplex:async(input:any)=>{
  calls.push(input);
  if(input.action==='start')return {id:'duplex'};
  if(input.action==='end')return end;
  return {user,reply,interrupt,audio};
 }});
 await a.start();await a.start();await a.start('two');
 assert.equal(calls.length,1);assert.deepEqual(a.reservations,['one']);assert.equal(a.tracks,1);
 assert.equal(a.frames.at(-1)?.stage,'failed');assert.equal(a.frames.at(-1)?.id,'two');
 a.command({id:'two',action:'stop'});a.feed(3,1500);await setImmediate();
 user='今天天气？';reply='晴朗';audio='AAAAAA==';a.feed(3,100);await setImmediate();
 interrupt++;user='几点？';reply='';audio='';a.feed(3,1700);await setImmediate();
 const last=a.frames.filter(f=>f.turn===1).at(-1);
 assert.equal(last?.user,'今天天气？');assert.equal(last?.reply,'晴朗');assert.equal(last?.phase,'speaking');
 assert.equal(a.frames.at(-1)?.user,'几点？');assert.equal(a.frames.at(-1)?.turn,2);
 assert.deepEqual(a.requests,['play','silence']);
 a.command({id:'one',action:'mute'});a.feed(120,1300);await setImmediate();
 assert.equal(a.frames.at(-1)?.phase,'muted');assert.equal(calls.at(-1).pcm,'');assert.equal(calls.at(-1).muted,true);
 a.command({id:'one',action:'unmute'});assert.equal(a.frames.at(-1)?.muted,false);
 a.command({id:'one',action:'stop'});a.command({id:'one',action:'stop'});await setImmediate();
 assert.equal(a.tracks,0);assert.deepEqual(a.reservations,['one','token']);assert.notEqual(a.frames.at(-1)?.stage,'ended');
 release();await setImmediate();
 assert.equal(a.frames.at(-1)?.stage,'ended');assert.equal(calls.filter(i=>i.action==='end').length,1);
});

function syllable(frame:number,sweep=280){
 return Int16Array.from({length:320},(_,i)=>{
  const t=(320*frame+i)/16000,phase=2*Math.PI*(165*t+sweep*t*t);
  return 1500*(Math.sin(phase)+.3*Math.sin(2*phase));
 });
}
const playing={interrupt:1,user:'你好',reply:'我在',audio:'AAAAAA=='};

test('双工断线保留麦克风，丢弃断线前后缓存，重连后按新轮显示重复话语',async t=>{
 t.mock.timers.enable({apis:['setTimeout','setInterval']});
 let starts=0;
 const calls:any[]=[];
 const a=await media(t,{integrationSettings:async()=>config(true),voiceDuplex:async(input:any)=>{
  calls.push(input);
  if(input.action==='start')return {id:String(++starts)};
  if(input.action==='end')return;
  if(input.id==='1'&&input.sequence===1)throw Error('voice_call_failed');
  return playing;
 }});
 await a.start();a.feed(3,100);await setImmediate();
 a.feed(10,200);await setImmediate();a.feed(100,300);
 t.mock.timers.tick(100);await setImmediate();
 assert.deepEqual(a.requests,['play','silence']);assert.equal(a.frames.at(-1)?.phase,'connecting');
 assert.equal(a.tracks,1);assert.equal(starts,1);
 t.mock.timers.tick(150);await setImmediate();
 assert.deepEqual(a.reservations,['one']);assert.equal(a.tracks,1);assert.equal(starts,2);
 assert.deepEqual(calls.map(v=>v.action),['start','audio','audio','end','start']);
 assert.deepEqual(calls[0],calls[4]);assert.equal(a.frames.at(-1)?.user,'');
 a.feed(3,400);await setImmediate();t.mock.timers.tick(80);
 assert.equal(calls.at(-1).sequence,0);assert.equal(calls.at(-1).id,'2');
 assert.deepEqual(Buffer.from(calls.at(-1).pcm,'base64'),Buffer.from(new Int16Array(3*320).fill(400).buffer));
 assert.equal(a.frames.at(-1)?.turn,2);assert.equal(a.frames.at(-1)?.user,playing.user);
 assert.deepEqual(a.requests,['play','silence','play']);
 a.command({id:'one',action:'stop'});await setImmediate();assert.equal(a.tracks,0);
});

test('双工首次超时重试，断线时静音跨连接生效，挂断后取消退避',async t=>{
 t.mock.timers.enable({apis:['setTimeout','setInterval']});
 let starts=0;
 const packets:any[]=[];
 const a=await media(t,{integrationSettings:async()=>config(true),voiceDuplex:async(input:any)=>{
  if(input.action==='start'){
   if(++starts===1)throw Error('voice_request_timeout');
   return {id:String(starts)};
  }
  if(input.action==='end')return;
  packets.push(input);
  if(!input.muted)throw Error('voice_call_failed');
  return {user:'',reply:'',interrupt:0,audio:''};
 }});
 await a.start();assert.equal(a.tracks,0);
 t.mock.timers.tick(250);await setImmediate();assert.equal(a.tracks,1);
 a.feed(3,1200);await setImmediate();a.command({id:'one',action:'mute'});
 t.mock.timers.tick(900);await setImmediate();a.feed(30,900);
 t.mock.timers.tick(160);await setImmediate();
 assert.equal(starts,3);assert.equal(packets.length,2);
 assert.equal(packets[1].muted,true);assert.equal(packets[1].pcm,'');assert.equal(a.frames.at(-1)?.phase,'muted');
 a.command({id:'one',action:'stop'});await setImmediate();assert.equal(a.tracks,0);
 await a.start('two');a.feed(3,800);await setImmediate();
 a.command({id:'two',action:'stop'});t.mock.timers.tick(5000);await setImmediate();
 assert.equal(starts,4);assert.equal(a.tracks,0);assert.equal(a.frames.at(-1)?.stage,'ended');
});

test('双工连接抖动最多补拨两次，认证、额度和配置错误立即结束',async t=>{
 t.mock.timers.enable({apis:['setTimeout','setInterval']});
 let starts=0,reason='voice_call_failed';
 const a=await media(t,{integrationSettings:async()=>config(true),voiceDuplex:async(input:any)=>{
  if(input.action==='start')return {id:String(++starts)};
  if(input.action==='audio')throw Error(reason);
 }});
 for(reason of ['voice_call_failed','voice_call_auth_failed','voice_quota_exceeded','voice_call_rejected','integration_changed','voice_stream_closed']){
  const before=starts;
  await a.start(reason);
  for(let n=0;n<4;n++){
   a.feed(3,100);await setImmediate();t.mock.timers.tick(1000);await setImmediate();
  }
  assert.equal(starts-before,reason==='voice_call_failed'?3:1);
  assert.equal(a.frames.at(-1)?.stage,'failed');assert.equal(a.tracks,0);
 }
});

test('双工插话在第 4 帧只暂停输出，回包后立即发送积压输入，新轮取消旧声音且丢弃迟到旧包',async t=>{
 let release!:(value:typeof playing)=>void;
 const delayed=new Promise<typeof playing>(resolve=>{release=resolve;});
 const packets:number[]=[];
 const a=await media(t,{integrationSettings:async()=>config(true),voiceDuplex:async(input:any)=>{
  if(input.action==='start')return {id:'duplex'};
  if(input.action!=='audio')return;
  packets.push(input.sequence);
  if(input.sequence===1)return delayed;
  if(input.sequence===2)return {interrupt:2,user:'等一下',reply:'',audio:''};
  return playing;
 }});
 await a.start();a.feed(3,0);await setImmediate();
 a.feed(3,syllable);assert.deepEqual(a.requests,['play']);
 a.feed(1,()=>syllable(3));
 assert.deepEqual(a.requests,['play','pause-24000']);
 a.feed(2,0);assert.equal(a.tracks,1);assert.deepEqual(packets,[0,1]);
 release(playing);await setImmediate();
 assert.deepEqual(packets,[0,1,2]);
 assert.deepEqual(a.requests,['play','pause-24000','play','silence','silence','resume-24000']);
 assert.equal(a.frames.at(-1)?.user,'等一下');
 a.feed(3,0);await setImmediate();
 assert.equal(a.frames.at(-1)?.turn,2);assert.equal(a.requests.at(-1),'resume-24000');
 a.command({id:'one',action:'stop'});await setImmediate();
 assert.equal(a.tracks,0);
});

test('双工持续提示音不误停，未确认的插话自动续播，长时间静音不送音频，暂停中挂断不复播',async t=>{
 t.mock.timers.enable({apis:['setTimeout','setInterval']});
 const packets:{muted:boolean;pcm:string}[]=[];
 const a=await media(t,{integrationSettings:async()=>config(true),voiceDuplex:async(input:any)=>{
  if(input.action==='start')return {id:'duplex'};
  if(input.action!=='audio')return;
  packets.push(input);
  return packets.length===1?playing:{...playing,audio:''};
 }});
 await a.start();a.feed(3,0);await setImmediate();
 a.feed(36,i=>syllable(i,0));a.feed(28,0);await setImmediate();
 assert.deepEqual(a.requests,['play']);
 a.feed(6,syllable);await setImmediate();
 assert.equal(a.requests.at(-1),'pause-24000');
 t.mock.timers.tick(640);await setImmediate();
 assert.deepEqual(a.requests,['play','pause-24000','resume-24000']);
 const count=packets.length;
 a.command({id:'one',action:'mute'});await setImmediate();
 for(let i=0;i<50;i++){a.feed(8,syllable);t.mock.timers.tick(160);await setImmediate();}
 assert.ok(packets.length>count);
 assert.ok(packets.slice(count).every(p=>p.muted&&!p.pcm));
 assert.equal(a.frames.at(-1)?.phase,'muted');
 assert.equal(a.requests.length,3);
 a.command({id:'one',action:'unmute'});a.feed(6,syllable);
 assert.equal(a.requests.at(-1),'pause-24000');
 a.command({id:'one',action:'stop'});t.mock.timers.tick(5000);await setImmediate();
 assert.deepEqual(a.requests.slice(3),['pause-24000','silence']);
 assert.equal(a.frames.at(-1)?.stage,'ended');assert.equal(a.tracks,0);
});

test('握手未完成时挂断仍回收迟到的音频流，权限拒绝后可重拨，无历史字幕泄漏',async t=>{
 let release!:(value:{id:string})=>void;
 const late=new Promise<{id:string}>(resolve=>{release=resolve;});
 const calls:any[]=[];
 const a=await media(t,{integrationSettings:async()=>config(true),voiceDuplex:async(input:any)=>{
  calls.push(input);if(input.action==='start')return late;
 }});
 await a.start();a.command({id:'one',action:'stop'});await setImmediate();
 assert.equal(a.frames.at(-1)?.stage,'connecting');
 release({id:'late'});await setImmediate();assert.deepEqual(calls.at(-1),{action:'end',id:'late'});
 assert.equal(a.frames.at(-1)?.stage,'ended');assert.equal(a.tracks,0);assert.deepEqual(a.reservations,[]);
 a.w.kteam.integrationSettings=async()=>config();
 a.w.kteam.mainMicrophone=async()=>undefined;
 await a.start('bad');assert.equal(a.frames.at(-1)?.stage,'failed');assert.equal(a.tracks,0);
 a.w.kteam.mainMicrophone=async()=> 'mine';
 await a.start('new');assert.equal(a.frames.at(-1)?.stage,'live');assert.equal(a.frames.at(-1)?.user,'');
 a.w.dispatchEvent(new Event('pagehide'));await setImmediate();assert.equal(a.tracks,0);
});

test('其他会话、成员、任务与简报不可作为通话答复，静音取消未确认的输入，超时后停止翻页',async t=>{
 t.mock.timers.enable({apis:['setTimeout']});
 const from={kind:'agent',logicalAgentId:'bot'};
 const reply={roomId:'room',sender:from,messageId:'candidate',text:'不可读',replyToMessageId:'origin'};
 let sent=0,pages=0;
 const a=await media(t,{
  send:async()=>{sent++;return {messageId:'origin'};},
  messages:async()=>{pages++;return {messages:[
   {...reply,assistantDailyCard:{}},{...reply,sender:{...from,logicalAgentId:'other'}},{...reply,roomId:'other'},
   {...reply,replyToMessageId:'other'},{...reply,replyToMessageId:undefined,workRef:'ref'}
  ]};},
  workRecords:async()=>({jobs:[{roomId:'room',originId:'other',results:[{botId:'bot',messageId:'candidate',taskRef:'ref'}]}]}),
 });
 await a.start();a.feed(12,1300);a.command({id:'one',action:'mute'});a.feed(80,0);await setImmediate();
 assert.equal(sent,0);a.command({id:'one',action:'unmute'});a.say();await setImmediate();
 assert.equal(sent,1);assert.equal(pages,1);assert.deepEqual(a.reads,[]);
 t.mock.timers.tick(91000);await setImmediate();assert.match(a.frames.at(-1)?.error??'',/超时/);
 const seen=pages;t.mock.timers.tick(9000);await setImmediate();
 assert.equal(pages,seen);assert.equal(a.tracks,0);assert.deepEqual(a.reads,[]);
});

test('麦克风授权仍在等待时挂断，释放占用并丢弃稍后才返回的音轨',async t=>{
 const a=await media(t);
 let allow!:()=>void;
 const devices=a.w.navigator.mediaDevices,open=devices.getUserMedia;
 const pending=new Promise<void>(resolve=>{allow=resolve;});
 devices.getUserMedia=async()=>{await pending;return open();};
 await a.start();assert.deepEqual(a.reservations,['one']);
 a.command({id:'one',action:'stop'});await setImmediate();
 assert.equal(a.frames.at(-1)?.stage,'ended');assert.deepEqual(a.reservations,['one','token']);
 await a.start('new');allow();await setImmediate();
 assert.equal(a.tracks,1);assert.equal(a.frames.at(-1)?.stage,'live');
 assert.equal(a.frames.at(-1)?.id,'new');assert.deepEqual(a.reservations,['one','token','new']);
});

test('中断上一轮后忽略迟到的读取失败，待回复时静音不吞答复，工作受阻则明确结束',async t=>{
 let reject!:(reason:Error)=>void,sent=0;
 const stale=new Promise<never>((_,fail)=>{reject=fail;});
 const reply={roomId:'room',sender:{kind:'agent',logicalAgentId:'bot'},messageId:'answer',text:'第二条',replyToMessageId:'2'};
 const a=await media(t,{
  send:async()=>({messageId:String(++sent)}),
  messages:async()=>sent===1?stale:{messages:[sent===2?reply:{...reply,replyToMessageId:undefined,workRef:'unrelated'}]},
  workRecords:async()=>({jobs:[{roomId:'room',originId:'3',state:'blocked',results:[]}]}),
 });
 await a.start();a.say();await setImmediate();assert.equal(sent,1);
 a.feed(12,2000);reject(Error('private failure'));await setImmediate();
 assert.equal(a.frames.at(-1)?.stage,'live');assert.equal(a.frames.at(-1)?.turn,2);
 a.feed(60,0);await setImmediate();a.command({id:'one',action:'mute'});
 assert.equal(a.frames.at(-1)?.reply,'第二条');assert.equal(a.frames.at(-1)?.phase,'muted');
 a.command({id:'one',action:'unmute'});assert.equal(a.frames.at(-1)?.phase,'speaking');
 a.say();await setImmediate();assert.equal(a.frames.at(-1)?.stage,'failed');
 assert.match(a.frames.at(-1)?.error??'',/未收到小K的回复/);
 assert.deepEqual(a.reads,['answer']);assert.equal(a.playing,'');assert.equal(a.tracks,0);
});

const screen={interrupt:1,user:'我现在打开的是什么界面？',reply:'正在查看文档。',windowAnswer:true,audio:''};

test('本机朗读晚于字幕且只播一次，插话首音上行，四帧暂停，换轮即彻底停播',async t=>{
 t.mock.timers.enable({apis:['setTimeout','setInterval']});
 const inputs:Buffer[]=[];
 const a=await media(t,{integrationSettings:async()=>config(true),voiceDuplex:async(input:any)=>{
  if(input.action!=='audio')return {id:'duplex'};
  inputs.push(Buffer.from(input.pcm,'base64'));
  if(inputs.length===1)return screen;
  if(inputs.length===5)return {...playing,interrupt:2,user:'等一下',audio:'',reply:''};
  return {...screen,user:screen.user+(inputs.length>2?'。':''),audio:Buffer.alloc(48000).toString('base64')};
 }});
 await a.start();a.feed(3,0);await setImmediate();
 assert.equal(a.frames.at(-1)?.reply,screen.reply);assert.deepEqual(a.requests,[]);
 a.feed(3,0);await setImmediate();a.feed(3,0);await setImmediate();
 assert.deepEqual(a.requests,['play']);
 a.feed(3,syllable);await setImmediate();
 assert.deepEqual(inputs[3],Buffer.concat([0,1,2].map(i=>Buffer.from(syllable(i).buffer))));
 a.feed(1,()=>syllable(3));assert.deepEqual(a.requests,['play','pause-24000']);
 a.feed(2,0);await setImmediate();t.mock.timers.tick(900);await setImmediate();
 assert.deepEqual(a.requests,['play','pause-24000','silence','resume-24000']);
 assert.equal(a.frames.at(-1)?.user,'等一下');assert.equal(a.tracks,1);
 a.command({id:'one',action:'stop'});await setImmediate();
});

test('看屏播报误触暂停后继续，静音马上停止且恢复时不重放',async t=>{
 t.mock.timers.enable({apis:['setTimeout','setInterval']});
 const a=await media(t,{integrationSettings:async()=>config(true),voiceDuplex:async(input:any)=>
  input.action==='audio'?{...screen,audio:playing.audio}:{id:'duplex'}});
 await a.start();a.feed(3,0);await setImmediate();a.feed(6,syllable);await setImmediate();
 assert.equal(a.requests.at(-1),'pause-24000');
 t.mock.timers.tick(640);await setImmediate();assert.equal(a.requests.at(-1),'resume-24000');
 a.command({id:'one',action:'mute'});await setImmediate();
 a.command({id:'one',action:'unmute'});a.feed(3,0);await setImmediate();
 assert.deepEqual(a.requests,['play','pause-24000','resume-24000','silence']);
 a.command({id:'one',action:'stop'});await setImmediate();
});

test('看屏音频损坏或收包期间静音再解除，保留字幕，通话不重拨',async t=>{
 for(const stale of [true,false]){
  let release!:()=>void,starts=0;
  const gate=new Promise<void>(resolve=>{release=resolve;});
  const a=await media(t,{integrationSettings:async()=>config(true),voiceDuplex:async(input:any)=>{
   if(input.action==='start'){starts++;return {id:'duplex'};}
   await gate;
   return {...screen,audio:stale?playing.audio:'bad audio!'};
  }});
  await a.start();a.feed(3,0);await setImmediate();
  if(stale){a.command({id:'one',action:'mute'});a.command({id:'one',action:'unmute'});}
  release();await setImmediate();
  assert.equal(a.frames.at(-1)?.reply,screen.reply);
  assert.deepEqual(a.requests,[]);assert.equal(starts,1);
  a.command({id:'one',action:'stop'});await setImmediate();
 }
});

test('服务尚未确认新轮时，暂停后仍在说话就终止看屏朗读，不会每隔 640 毫秒抢话',async t=>{
 t.mock.timers.enable({apis:['setTimeout','setInterval']});
 const audio:Buffer[]=[];
 let next=false;
 const a=await media(t,{integrationSettings:async()=>config(true),voiceDuplex:async(input:any)=>{
  if(input.action!=='audio')return {id:'duplex'};
  audio.push(Buffer.from(input.pcm,'base64'));
  return next?{...screen,interrupt:2,user:'换个话题',reply:'',windowAnswer:false}:{...screen,audio:playing.audio};
 }});
 await a.start();a.feed(3,0);await setImmediate();
 a.feed(4,syllable);await setImmediate();
 assert.equal(a.requests.at(-1),'pause-24000');
 a.feed(7,syllable);await setImmediate();
 assert.ok(!a.requests.includes('silence'));
 a.feed(4,syllable);await setImmediate();
 assert.deepEqual(a.requests,['play','pause-24000','silence','resume-24000']);
 t.mock.timers.tick(750);a.feed(3,200);await setImmediate();
 assert.ok(audio.at(-1)!.readInt16LE(640)>200);
 assert.equal(a.frames.at(-1)?.phase,'hearing');
 next=true;a.feed(3,0);await setImmediate();
 t.mock.timers.tick(2500);a.feed(3,200);await setImmediate();
 assert.equal(audio.at(-1)!.readInt16LE(640),200);assert.equal(a.frames.at(-1)?.user,'换个话题');
 assert.equal(a.requests.filter(r=>r==='play').length,1);
 a.command({id:'one',action:'stop'});await setImmediate();
});
