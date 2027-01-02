import {insightFixture} from './helpers/insight-fixture.js';
import {VoiceDictation} from '../src/service/voice-dictation.js';
import {createRequire} from 'node:module';
import {gzipSync,gunzipSync} from 'node:zlib';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {privateTempDir} from './helpers/private-temp.js';
import {readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import http from 'node:http';
import {IntegrationSettings,integrationDefaults,readIntegrations} from '../src/service/integration-settings.js';
import {transcribeAudio} from '../src/service/voice.js';
import {encodeMonoWav,PauseDetector} from '../desktop/renderer/src/voice-audio.js';

const clean=(voice:any)=>{const copy=structuredClone(voice);delete copy.hasApiKey;for(const row of Object.values(copy.profiles) as any[])for(const key of ['hasApiKey','hasAppKey','hasAccessKey'])delete row[key];return copy;};
const wav=Buffer.from(encodeMonoWav(new Float32Array(1600))).toString('base64');
async function fixture(){
 const root=privateTempDir(join(tmpdir(),'kteam-asr-')),before=process.env.KTEAM_MODEL_CONFIG_DIR;process.env.KTEAM_MODEL_CONFIG_DIR=join(root,'config');
 const calls:{url:string;headers:http.IncomingHttpHeaders;body:any}[]=[];let status=200,providerCode='20000000',response:any={result:{text:'豆包测试'}};
 const server=http.createServer(async(req,res)=>{let body='';for await(const chunk of req)body+=chunk;calls.push({url:req.url!,headers:req.headers,body:JSON.parse(body)});res.writeHead(status,{'Content-Type':'application/json','X-Api-Status-Code':providerCode});res.end(JSON.stringify(response));});
 await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
 return {root,server,calls,settings:new IntegrationSettings(),baseUrl:'http://127.0.0.1:'+(server.address() as any).port,setResponse:(value:any,code='20000000',httpStatus=200)=>{response=value;providerCode=code;status=httpStatus;},close:async()=>{server.closeAllConnections();await new Promise<void>(r=>server.close(()=>r()));if(before===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=before;rmSync(root,{recursive:true,force:true});}};
}
test('豆包和千问 use their native protocols and only the selected protected credentials; edits and restart preserve them',async t=>{
 const f=await fixture();try{
  let state=await f.settings.view();state=await f.settings.save({expectedRevision:state.revision,section:'voice',value:{...integrationDefaults().voice,asrEnabled:true,defaultProfileId:'doubao',profiles:{doubao:{name:'豆包',provider:'volcengine',authMode:'app-access-key',appKey:'FICTIONAL_APP',accessKey:'FICTIONAL_ACCESS',baseUrl:f.baseUrl+'/flash',model:'bigmodel',resourceId:'volc.bigasr.auc_turbo'},qwen:{name:'千问',provider:'qwen',baseUrl:f.baseUrl+'/compatible-mode/v1',model:'qwen3-asr-flash',apiKey:'FICTIONAL_QWEN'}}}});
  assert(!JSON.stringify(state).includes('FICTIONAL_'));assert(!readFileSync(join(f.root,'config/integrations.json'),'utf8').includes('FICTIONAL_'));
  assert.equal(state.settings.voice.profiles.doubao.hasAppKey,true);assert.equal(state.settings.voice.profiles.doubao.hasAccessKey,true);assert.equal((await readIntegrations('voice')).voice.profiles.qwen.apiKey,undefined);
  const audio={audioBase64:wav,mimeType:'audio/wav',expectedRevision:state.revision};assert.equal((await transcribeAudio(audio)).text,'豆包测试');
  const first=f.calls[0]!;assert.equal(first.url,'/flash');assert.equal(first.headers['x-api-app-key'],'FICTIONAL_APP');assert.equal(first.headers['x-api-access-key'],'FICTIONAL_ACCESS');assert.equal(first.headers['x-api-key'],undefined);assert.equal(first.headers['x-api-resource-id'],'volc.bigasr.auc_turbo');assert.equal(first.headers['x-api-sequence'],'-1');assert.equal(first.body.audio.data,wav);assert.equal(first.body.request.model_name,'bigmodel');
  const stats=insightFixture(t);
  const {VoiceStream}=await import('../src/service/voice-stream.js');
  const stream=new VoiceStream(),dictation=new VoiceDictation(stream,stats);
  try{
   const lease=await dictation.handle({action:'open'}) as {id:string};
   const finish={action:'finish',id:lease.id,recording:audio};
   const delivered=dictation.handle(finish);
   await assert.rejects(dictation.handle(finish),/voice_stream_closed/);
   await delivered;
   await assert.rejects(new VoiceDictation(stream,stats).handle(finish),/voice_stream_closed/);
   assert.equal(stats.read('all').activities.dictation,1);
   assert.equal(stats.read('all').usage.requests,0);
  }finally{stream.close();}
  const voice=clean(state.settings.voice);voice.profiles.doubao.name='改名';state=await f.settings.save({expectedRevision:state.revision,section:'voice',value:voice});
  const restarted=new IntegrationSettings();assert.equal((await restarted.view()).settings.voice.profiles.doubao.hasAccessKey,true);await transcribeAudio({...audio,expectedRevision:state.revision});assert.equal(f.calls.at(-1)!.headers['x-api-access-key'],'FICTIONAL_ACCESS');
  voice.defaultProfileId='qwen';state=await f.settings.save({expectedRevision:state.revision,section:'voice',value:voice});f.setResponse({choices:[{message:{content:'千问测试'}}]});
  await assert.rejects(transcribeAudio(audio),/integration_changed/);const before=f.calls.length;assert.equal((await transcribeAudio({...audio,expectedRevision:state.revision})).text,'千问测试');assert.equal(f.calls.length,before+1);
  const last=f.calls.at(-1)!;assert.equal(last.url,'/compatible-mode/v1/chat/completions');assert.equal(last.headers.authorization,'Bearer FICTIONAL_QWEN');assert.equal(last.headers['x-api-app-key'],undefined);assert.equal(last.body.model,'qwen3-asr-flash');assert.deepEqual(last.body.asr_options,{language:'zh',enable_itn:true});assert.equal(last.body.messages[0].content[0].input_audio.data,'data:audio/wav;base64,'+wav);
  assert.equal((await readIntegrations('voice')).voice.profiles.doubao.accessKey,undefined);
  const copy=clean(state.settings.voice);copy.language='';state=await f.settings.save({expectedRevision:state.revision,section:'voice',value:copy});await transcribeAudio({...audio,expectedRevision:state.revision});assert.equal(f.calls.at(-1)!.body.asr_options.language,undefined);
  delete copy.profiles.doubao;state=await f.settings.save({expectedRevision:state.revision,section:'voice',value:copy});assert.equal(state.settings.voice.profiles.doubao,undefined);assert(!readFileSync(join(f.root,'config/integrations.json'),'utf8').includes('"accessKey"'));
 }finally{await f.close();}
});
test('豆包新版 API Key, failures, disabled input and invalid provider settings never upload to a fallback',async()=>{
 const f=await fixture();try{
  let state=await f.settings.view();const voice={...integrationDefaults().voice,asrEnabled:true,defaultProfileId:'new',profiles:{new:{name:'新版豆包',provider:'volcengine',authMode:'api-key',apiKey:'FICTIONAL_NEW_KEY',baseUrl:f.baseUrl,model:'bigmodel',resourceId:'volc.bigasr.auc_turbo'}}};
  state=await f.settings.save({expectedRevision:state.revision,section:'voice',value:voice});const audio={audioBase64:wav,mimeType:'audio/wav'};
  await transcribeAudio(audio);assert.equal(f.calls[0]!.headers['x-api-key'],'FICTIONAL_NEW_KEY');assert.equal(f.calls[0]!.headers['x-api-access-key'],undefined);
  for(const [payload,code,status,error]of [[{},'20000003',200,'voice_no_speech'],[{},'45000001',200,'voice_transcription_failed'],[{result:{text:''}},'20000000',200,'voice_no_speech'],[{},'20000000',401,'voice_auth_failed'],[{},'20000000',429,'voice_quota_exceeded'],[{error:{message:'FICTIONAL_SECRET_ECHO'}},'20000000',200,'voice_transcription_failed']] as const){f.setResponse(payload,code,status);const before=f.calls.length;await assert.rejects(transcribeAudio(audio),new RegExp(error));assert.equal(f.calls.length,before+1);}
  f.setResponse({result:{text:'恢复成功'}});await transcribeAudio(audio);
  let before=f.calls.length;await assert.rejects(transcribeAudio({...audio,mimeType:'audio/webm'}),/voice_audio_unsupported/);assert.equal(f.calls.length,before);
  await assert.rejects(transcribeAudio({...audio,baseUrl:'http://example.invalid'}),/unknown_field/);
  const broken=clean(state.settings.voice);broken.profiles.new.provider='qwen';await assert.rejects(f.settings.save({expectedRevision:state.revision,section:'voice',value:broken}),/integration_input_invalid/);
  await assert.rejects(f.settings.save({expectedRevision:state.revision,section:'voice',value:{...voice,profiles:{other:{name:'未配置千问',provider:'qwen',baseUrl:f.baseUrl,model:'qwen3-asr-flash'}}}}),/voice_credentials_required/);
  assert.equal((await f.settings.view()).revision,state.revision);
  const disabled=clean(state.settings.voice);disabled.asrEnabled=false;state=await f.settings.save({expectedRevision:state.revision,section:'voice',value:disabled});before=f.calls.length;await assert.rejects(transcribeAudio(audio),/voice_asr_unconfigured/);assert.equal(f.calls.length,before);assert.equal((await readIntegrations('voice')).voice.profiles.new.apiKey,undefined);
 }finally{await f.close();}
});
test('WAV encoding writes mono PCM16 with correct duration and clamps samples',()=>{
 const encoded=Buffer.from(encodeMonoWav(new Float32Array([-2,-1,0,1,2])));assert.equal(encoded.toString('ascii',0,4),'RIFF');assert.equal(encoded.toString('ascii',8,12),'WAVE');assert.equal(encoded.readUInt16LE(22),1);assert.equal(encoded.readUInt32LE(24),16000);assert.equal(encoded.readUInt32LE(40),10);assert.equal(encoded.readInt16LE(44),-32768);assert.equal(encoded.readInt16LE(52),32767);
});

test('豆包 native WebSocket sends PCM packets and accepts only final bounded results; malformed replies and disconnects settle without retry',async()=>{
 const {WebSocketServer}=createRequire(import.meta.url)('ws');const f=await fixture(),wss=new WebSocketServer({server:f.server});let mode='ok',connections=0,request:any,headers:any;const packets:Buffer[]=[];
 const response=(text:string,final:boolean)=>{const body=gzipSync(Buffer.from(JSON.stringify({result:{text}}))),prefix=Buffer.alloc(12);prefix.set([0x11,final?0x93:0x91,0x11,0]);prefix.writeInt32BE(final?-1:1,4);prefix.writeUInt32BE(body.length,8);return Buffer.concat([prefix,body]);};
 wss.on('connection',(socket:any,req:any)=>{connections++;headers=req.headers;socket.on('message',(raw:Buffer)=>{
  if(mode==='drop'){socket.close();return;}if(mode==='invalid'){socket.send(Buffer.from([0x11]));return;}
  const type=raw[1]!>>4,payload=gunzipSync(raw.subarray(8));if(type===1){request=JSON.parse(payload.toString());socket.send(response('未完成结果',false));}else{packets.push(payload);if(raw[1]!&2)socket.send(response('最终完整文字',true));}
 });});
 try{
  let state=await f.settings.view();state=await f.settings.save({expectedRevision:state.revision,section:'voice',value:{...integrationDefaults().voice,asrEnabled:true,defaultProfileId:'socket',profiles:{socket:{name:'豆包流式',provider:'volcengine',authMode:'api-key',apiKey:'FICTIONAL_WS_KEY',baseUrl:f.baseUrl.replace('http:','ws:')+'/sauc/bigmodel_async',model:'bigmodel',resourceId:'volc.seedasr.sauc.duration'}}}});
  const recording=Buffer.from(encodeMonoWav(new Float32Array(16000))),audio={audioBase64:recording.toString('base64'),mimeType:'audio/wav'};
  assert.equal((await transcribeAudio(audio)).text,'最终完整文字');assert.equal(connections,1);assert.equal(headers['x-api-key'],'FICTIONAL_WS_KEY');assert.equal(headers['x-api-resource-id'],'volc.seedasr.sauc.duration');assert(headers['x-api-connect-id']);assert.deepEqual(request.audio,{format:'pcm',codec:'raw',rate:16000,bits:16,channel:1});assert.equal(request.request.result_type,'full');assert(Buffer.concat(packets).equals(recording.subarray(44)));assert.equal(packets.length,5);
  mode='drop';await assert.rejects(transcribeAudio(audio),/voice_transcription_failed/);assert.equal(connections,2);
  mode='invalid';await assert.rejects(transcribeAudio(audio),/voice_transcription_failed/);assert.equal(connections,3);
  await assert.rejects(transcribeAudio({...audio,audioBase64:'YWJj'}),/voice_audio_unsupported/);assert.equal(connections,3);
 }finally{for(const socket of wss.clients)socket.terminate();await new Promise<void>(r=>wss.close(()=>r()));await f.close();}
});

test('native ASR adapter is self-contained in a packaged CommonJS bundle outside node_modules',async()=>{
 const {build}=await import('esbuild'),{rmSync}=await import('node:fs');const root=privateTempDir(join(tmpdir(),'kteam-asr-cjs-')),file=join(root,'adapter.cjs');
 try{await build({entryPoints:['src/service/voice-volcengine.ts'],outfile:file,bundle:true,platform:'node',format:'cjs'});const adapter=createRequire(import.meta.url)(file);assert.equal(typeof adapter.transcribeVolcengineSocket,'function');}finally{rmSync(root,{recursive:true,force:true});}
});

test('streaming uses one authenticated socket per utterance, enforces order and cancels on revision change',async t=>{
 const {VoiceStream}=await import('../src/service/voice-stream.js');
 const {WebSocketServer}=createRequire(import.meta.url)('ws');
 const f=await fixture(),wss=new WebSocketServer({server:f.server}),stream=new VoiceStream();
 let connections=0,partial:string|undefined='测试';

 wss.on('connection',(socket:any,req:any)=>{
  connections++;
  assert.equal(req.headers['x-api-key'],'TEST_SPEECH');
  socket.on('message',(data:Buffer)=>{
   if((data[1]!>>4)!==2)return;
   const final=!!(data[1]!&2),payload=gzipSync(Buffer.from(JSON.stringify({result:{text:final?'测试完成':partial}})));
   const prefix=Buffer.alloc(12);prefix.set([0x11,final?0x93:0x91,0x11,0]);prefix.writeInt32BE(final?-1:1,4);prefix.writeUInt32BE(payload.length,8);
   socket.send(Buffer.concat([prefix,payload]));
  });
 });
 try{
  const voice={...integrationDefaults().voice,asrEnabled:true,defaultProfileId:'live',profiles:{live:{name:'语音',baseUrl:f.baseUrl.replace('http:','ws:'),provider:'volcengine',apiKey:'TEST_SPEECH',model:'bigmodel',resourceId:'volc.bigasr.sauc.duration'}}};
  const state=await f.settings.save({section:'voice',expectedRevision:(await f.settings.view()).revision,value:voice});
  const start={action:'start',expectedRevision:state.revision};
  await assert.rejects(stream.handle({...start,baseUrl:f.baseUrl}),/unknown_field/);
  const {id}=await stream.handle(start) as {id:string};
  await assert.rejects(stream.handle(start),/voice_stream_busy/);
  const chunk={action:'audio',sequence:0,id,pcm:Buffer.alloc(3200).toString('base64')};
  await assert.rejects(stream.handle({...chunk,id:'unrelated'}),/voice_stream_closed/);
  await stream.handle(chunk);
  await assert.rejects(stream.handle(chunk),/voice_stream_closed/);

  let found=false;
  for(let i=1;i<24;i++){
   await new Promise(r=>setTimeout(r,10));
   const result=await stream.handle({...chunk,sequence:i});
   if('text' in result&&result.text==='测试'){
    // An omitted snapshot retains the last text. An explicit withdrawal
    // must clear it before the last audio packet.
    const readNext=async()=>{
     await new Promise(r=>setTimeout(r,10));
     const response=await stream.handle({...chunk,sequence:++i});
     return 'text' in response?response.text:undefined;
    };
    partial=undefined;
    for(let n=0;n<3;n++)assert.equal(await readNext(),'测试');
    partial='';
    let cleared=false;
    for(let n=0;n<30;n++)if(await readNext()===''){cleared=true;break;}
    assert.equal(cleared,true);
    const finish={...chunk,sequence:i+1,action:'finish'};
    assert.deepEqual(await stream.handle(finish),{ok:true,text:'测试完成'});
    await assert.rejects(stream.handle(finish),/voice_stream_closed/);found=true;break;
   }
  }
  assert.equal(found,true);assert.equal(connections,1);
  const stats=insightFixture(t),input=new VoiceDictation(stream,stats);
  const dictation=await input.handle(start) as {id:string};
  await input.handle({...chunk,id:dictation.id});
  const done={...chunk,action:'finish',id:dictation.id,sequence:1};
  assert.deepEqual(await input.handle(done),{ok:true,text:'测试完成'});
  await assert.rejects(input.handle(done),/voice_stream_closed/);
  const cancelled=await input.handle(start) as {id:string};
  await input.handle({action:'cancel',id:cancelled.id});
  assert.equal(stats.read('all').activities.dictation,1);
  const next=await stream.handle(start) as {id:string};
  const updated=await f.settings.save({section:'realtime',expectedRevision:state.revision,value:{apiKey:'TEST_DUPLEX'}});
  assert.equal(updated.settings.voice.hasRealtimeApiKey,true);
  assert.equal((await readIntegrations('realtime')).voice.realtimeApiKey,'TEST_DUPLEX');
  assert.equal((await readIntegrations('voice')).voice.realtimeApiKey,undefined);
  assert.doesNotMatch(JSON.stringify(updated)+readFileSync(join(f.root,'config/integrations.json'),'utf8'),/TEST_DUPLEX/);
  await assert.rejects(stream.handle({...chunk,id:next.id}),/integration_changed/);
  const {id:last}=await stream.handle({...start,expectedRevision:updated.revision}) as {id:string};
  await stream.handle({action:'cancel',id:last});
  await assert.rejects(stream.handle({...chunk,id:last}),/voice_stream_closed/);
  const off=await f.settings.save({section:'realtime',expectedRevision:updated.revision,value:{enabled:false}});
  assert.equal(off.settings.voice.realtimeEnabled,false);
  assert.equal(off.settings.voice.hasRealtimeApiKey,true);
  const on=await f.settings.save({section:'realtime',expectedRevision:off.revision,value:{enabled:true}});
  assert.equal(on.settings.voice.realtimeEnabled,true);
  assert.equal((await readIntegrations('realtime')).voice.realtimeApiKey,'TEST_DUPLEX');
  assert.doesNotMatch(JSON.stringify(on)+JSON.stringify(off),/TEST_DUPLEX/);
 }finally{stream.close();for(const socket of wss.clients)socket.terminate();wss.close();await f.close();}
});

test('流式终稿去掉纯填充词并剥掉句首填充，确认用语保持原样',async()=>{
 const {VoiceStream}=await import('../src/service/voice-stream.js');
 const {WebSocketServer}=createRequire(import.meta.url)('ws');
 const f=await fixture(),wss=new WebSocketServer({server:f.server}),stream=new VoiceStream();
 let spoken='嗯。';
 wss.on('connection',(socket:any)=>{
  socket.on('message',(data:Buffer)=>{
   if((data[1]!>>4)!==2)return;
   const final=!!(data[1]!&2),payload=gzipSync(Buffer.from(JSON.stringify({result:{text:final?spoken:'嗯'}})));
   const prefix=Buffer.alloc(12);prefix.set([0x11,final?0x93:0x91,0x11,0]);prefix.writeInt32BE(final?-1:1,4);prefix.writeUInt32BE(payload.length,8);
   socket.send(Buffer.concat([prefix,payload]));
  });
 });
 try{
  const voice={...integrationDefaults().voice,asrEnabled:true,defaultProfileId:'live',profiles:{live:{name:'语音',baseUrl:f.baseUrl.replace('http:','ws:'),provider:'volcengine',apiKey:'TEST_SPEECH',model:'bigmodel',resourceId:'volc.bigasr.sauc.duration'}}};
  const state=await f.settings.save({section:'voice',expectedRevision:(await f.settings.view()).revision,value:voice});
  const start={action:'start',expectedRevision:state.revision};
  const once=async(text:string)=>{
   spoken=text;
   const {id}=await stream.handle(start) as {id:string};
   await stream.handle({action:'audio',sequence:0,id,pcm:Buffer.alloc(3200).toString('base64')});
   return stream.handle({action:'finish',sequence:1,id,pcm:Buffer.alloc(640).toString('base64')});
  };
  assert.deepEqual(await once('嗯。'),{ok:true,text:''});
  assert.deepEqual(await once('那个'),{ok:true,text:''});
  assert.deepEqual(await once('嗯，打开设置'),{ok:true,text:'打开设置'});
  assert.deepEqual(await once('好的'),{ok:true,text:'好的'});
  assert.deepEqual(await once('确认'),{ok:true,text:'确认'});
  assert.deepEqual(await once('可以'),{ok:true,text:'可以'});
  assert.deepEqual(await once('停一下'),{ok:true,text:'停一下'});
 }finally{stream.close();for(const socket of wss.clients)socket.terminate();wss.close();await f.close();}
});

test('dictation waits for speech, ignores short pauses and ends after 1.6 seconds of silence',()=>{
 const detector=new PauseDetector();
 const quiet=new Int16Array(320).fill(45),speech=new Int16Array(320).fill(1200);
 for(let i=0;i<200;i++)assert.equal(detector.push(i===20?speech:quiet),false);
 assert.equal(detector.started,false);
 for(let i=0;i<9;i++)assert.equal(detector.push(speech),false);
 assert.equal(detector.started,true);
 for(let i=0;i<48;i++)assert.equal(detector.push(quiet),false);
 detector.push(speech);
 for(let i=0;i<79;i++)assert.equal(detector.push(quiet),false);
 assert.equal(detector.push(quiet),true);
});

test('duplex calls reject missing keys, caller-selected endpoints, stale settings and unknown sessions',async()=>{
 const {VoiceDuplex}=await import('../src/service/voice-duplex.js');
 const f=await fixture(),duplex=new VoiceDuplex(async()=>assert.fail("invalid request reached context"));
 try{
  const start={action:'start',expectedRevision:(await f.settings.view()).revision};
  await assert.rejects(duplex.handle({...start,endpoint:f.baseUrl}),/unknown_field/);
  await assert.rejects(duplex.handle({...start,expectedRevision:'old'}),/integration_changed/);
  await assert.rejects(duplex.handle(start),/voice_call_key_required/);
  await assert.rejects(duplex.handle({action:'audio',sequence:0,id:'stale',pcm:''}),/voice_stream_closed/);
  assert.deepEqual(await duplex.handle({action:'end',id:'stale'}),{ok:true});
 }finally{duplex.close();await f.close();}
});

test('live captions replace revised hypotheses and ignore late packets from the previous utterance',async()=>{
 const {CallTranscript}=await import('../src/service/voice-duplex.js');
 const captions=new CallTranscript();
 const emit=(name:string,delta?:string,item_id='a')=>captions.update({type:'conversation.item.input_audio_transcription.'+name,item_id,...(name==='completed'?{text:delta}:{delta})});
 emit('started');
 for(const value of ['你','你如果','你如果没有。','你如果没有增加','你如果没有增加的上下文','你如果没有增加的上下文']){
  emit('delta',value);assert.equal(captions.text,value);
 }
 emit('completed','你如果没有增加的上下文。');
 emit('delta','旧的部分结果');
 assert.equal(captions.text,'你如果没有增加的上下文。');
 emit('started',undefined,'b');assert.equal(captions.text,'');
 emit('delta','谢谢，谢谢。','b');emit('completed','上轮迟到的结果');
 assert.equal(captions.text,'谢谢，谢谢。');
});

test('call context bounds recent visible dialogue to the selected room and Bot without metadata, credentials or other senders',async()=>{
 const {voiceInstructions}=await import('../src/service/voice-context.js');
 const bot={id:'test-member',name:'测试同事',description:'产品设计',instructions:'说话简明',workspace:'hidden-workspace'};
 const user={roomId:'one',sender:{kind:'user'},sourceRef:{kind:'aimp_l0',envelope:{id:'hidden-id'}}};
 const assistant={roomId:'one',sender:{kind:'agent',logicalAgentId:bot.id},sourceRef:{kind:'aimp_reply',taskRef:'hidden-task'}};
 const messages=[
  {...user,text:'hidden-old'},
  ...Array.from({length:10},(_,i)=>({...user,text:'前文'+i})),
  {...user,text:'请继续 secret-value'},
  {...assistant,text:'代号蓝鲸'},
  {...assistant,text:'hidden-member',sender:{kind:'agent',logicalAgentId:'other'}},
  {...user,roomId:'other',text:'hidden-room'},
  {...assistant,text:'hidden-event',sourceRef:{kind:'aimp_event'}},
  {...user,text:'hidden-tool',sender:{kind:'tool'}}
 ];
 const context=voiceInstructions(bot,'one',messages,value=>value.replace('secret-value','[redacted]'));
 assert.match(context,/测试同事.*产品设计.*说话简明/);
 assert.match(context,/前文0.*请继续 \[redacted\].*代号蓝鲸/);
 assert.doesNotMatch(context,/hidden|secret-value/);
});

test('静音尾部可预取识别结果，但只能用最终收音确认，续说撤销短句并完整识别一次',async()=>{
 const {AssistVoiceAudio}=await import('../src/service/assist-voice.js');
 const {WebSocketServer}=createRequire(import.meta.url)('ws');
 const f=await fixture(),server=new WebSocketServer({server:f.server});
 const controller=new AbortController();
 const connections:{pcm:Buffer[];final:boolean;speechStart?:number}[]=[];
 const wait=async(predicate:()=>boolean)=>{
  for(let i=0;i<150&&!predicate();i++)await new Promise(r=>setTimeout(r,10));
  assert.ok(predicate());
 };
 server.on('connection',(socket:any,req:any)=>{
  assert.equal(req.headers['x-api-key'],'TEST_SPEECH');
  const stream:typeof connections[number]={pcm:[],final:false};
  connections.push(stream);
  socket.on('message',(data:Buffer)=>{
   if(data[1]!>>4===1)stream.speechStart=JSON.parse(gunzipSync(data.subarray(8)).toString()).request.force_to_speech_time;
   if(data[1]!>>4!==2)return;
   assert.equal(stream.final,false);
   stream.pcm.push(gunzipSync(data.subarray(8)));
   const final=stream.final=!!(data[1]!&2);
   if(final&&stream.pcm[0]?.[0]===21){socket.send(Buffer.from([0x11,0xf0,0,0,0,0,0,0]));return;}
   const text=final?(Buffer.concat(stream.pcm).includes(19)?'请隐藏侧栏，然后显示侧栏。':'请隐藏侧栏。'):'请隐藏';
   const body=gzipSync(Buffer.from(JSON.stringify({result:{text}})));
   const prefix=Buffer.alloc(12);prefix.set([0x11,final?0x93:0x91,0x11,0]);prefix.writeInt32BE(final?-1:1,4);prefix.writeUInt32BE(body.length,8);
   socket.send(Buffer.concat([prefix,body]));
  });
 });
 try{
  const profile={name:'语音',baseUrl:f.baseUrl.replace('http:','ws:'),provider:'volcengine',apiKey:'TEST_SPEECH',model:'bigmodel',resourceId:'volc.bigasr.sauc.duration'};
  const voice={...integrationDefaults().voice,asrEnabled:true,defaultProfileId:'live',profiles:{live:profile}};
  const state=await f.settings.save({section:'voice',expectedRevision:(await f.settings.view()).revision,value:voice});
  const audio=new AssistVoiceAudio(state.revision,true,controller.signal);
  for(const mode of ['continue','complete','long','loud','cancel','ordinary','error','changed']){
   const n=connections.length;
   const enabled=mode!=='ordinary';
   const start=await audio.handle({action:'start'},enabled);
   assert.ok('id'in start&&start.id);
   const id=start.id;
   const chunks:Buffer[]=[];
   let sequence=0;
   const send=async(level:number,quiet=true,finish=false)=>{
    const data=Buffer.alloc(6400,level);
    chunks.push(data);
    return audio.handle({action:finish?'finish':'audio',id,sequence:sequence++,pcm:data.toString('base64'),
     ...(quiet?{quietTail:true as const}:{})},enabled);
   };
   await send(mode==='error'?21:12,false);
   await send(0);
   await wait(()=>!!connections[n]?.pcm[1]&&(!enabled||connections[n]!.final));
   assert.equal(connections[n]!.final,enabled);
   assert.equal(connections[n]!.speechStart,undefined);
   if(mode==='error'){
    await wait(()=>server.clients.size===0);
    await assert.rejects(send(19,false),/voice_transcription_failed/);
    assert.equal(connections.length,n+1);
    continue;
   }
   if(mode==='long')for(let i=0;i<6;i++)await send(0);
   if(enabled)await wait(()=>server.clients.size===0);
   const silent=await send(0);
   if(enabled)assert.deepEqual(silent,{ok:true,text:'请隐藏侧栏。'});
   else assert.ok('text'in silent&&(silent.text===''||silent.text==='请隐藏'));
   if(mode==='cancel'){
    await audio.handle({action:'cancel',id});
    await assert.rejects(send(0,true,true),/voice_stream_closed/);
   }else if(mode==='changed'){
    await f.settings.save({section:'realtime',expectedRevision:state.revision,value:{apiKey:'CHANGED'}});
    await assert.rejects(send(19,false),/integration_changed/);
   }else{
    const extended=mode==='continue'||mode==='loud';
    if(extended)await send(19,mode==='loud');
    const result=await send(0,true,true);
    assert.deepEqual(result,{ok:true,text:extended?'请隐藏侧栏，然后显示侧栏。':'请隐藏侧栏。'});
    assert.ok(connections.at(-1)!.final);
    assert.equal(connections.at(-1)!.speechStart,undefined);
    if(extended||!enabled)assert.deepEqual(Buffer.concat(connections.at(-1)!.pcm),Buffer.concat(chunks));
    assert.equal(connections.length,n+(extended?2:1));
    await assert.rejects(send(0,true,true),/voice_stream_closed/);
   }
  }
 }finally{
  controller.abort();for(const socket of server.clients)socket.terminate();server.close();await f.close();
 }
});

test('控制流仅在短开头未出字且停顿后恢复时保护首词一次，撤回、取消或失败不能触发重放',async()=>{
 const {AssistVoiceAudio}=await import('../src/service/assist-voice.js');
 const {WebSocketServer}=createRequire(import.meta.url)('ws');
 const f=await fixture(),server=new WebSocketServer({server:f.server}),controller=new AbortController();
 const streams:{audio:Buffer[];force?:number;ready:boolean}[]=[];
 let mode='';
 const wait=async(check:()=>boolean)=>{
  for(let i=0;i<180&&!check();i++)await new Promise(r=>setTimeout(r,10));
  assert.ok(check(),mode);
 };
 server.on('connection',(socket:any,req:any)=>{
  assert.equal(req.headers['x-api-key'],'TEST_LEAD');
  const stream:typeof streams[number]={audio:[],ready:false};
  streams.push(stream);
  const reply=(text:string,final=false)=>{
   const payload=gzipSync(Buffer.from(JSON.stringify({result:{text}})));
   const prefix=Buffer.alloc(12);prefix.set([0x11,final?0x93:0x91,0x11,0]);
   prefix.writeInt32BE(final?-1:1,4);prefix.writeUInt32BE(payload.length,8);
   socket.send(Buffer.concat([prefix,payload]));
  };
  socket.on('message',(data:Buffer)=>{
   if(data[1]!>>4===1){
    stream.force=JSON.parse(gunzipSync(data.subarray(8)).toString()).request.force_to_speech_time;
    return;
   }
   stream.audio.push(gunzipSync(data.subarray(8)));
   if(data[1]!&2){
    if(mode==='drop'&&stream.force)socket.terminate();
    else reply('大家继续讨论。',true);
   }else if(stream.audio.length===1){
    if(mode==='partial'||mode==='withdraw')reply('大家');
    if(mode==='withdraw')reply('');
    // The pong follows both partials, including the withdrawal.
    socket.once('pong',()=>{stream.ready=true;});
    socket.ping();
   }
  });
 });
 try{
  const profile={name:'语音',baseUrl:f.baseUrl.replace('http:','ws:'),provider:'volcengine',apiKey:'TEST_LEAD',model:'bigmodel',resourceId:'volc.bigasr.sauc.duration'};
  const voice={...integrationDefaults().voice,asrEnabled:true,defaultProfileId:'live',profiles:{live:profile}};
  const state=await f.settings.save({section:'voice',expectedRevision:(await f.settings.view()).revision,value:voice});
  const audio=new AssistVoiceAudio(state.revision,true,controller.signal);
  for(mode of ['resume','ordinary','partial','withdraw','short','long','brief','noise','limit','cancel','drop','changed']){
   const n=streams.length,enabled=mode!=='ordinary';
   const start=await audio.handle({action:'start'},enabled);
   assert.ok('id'in start&&start.id);
   const id=start.id;
   const chunks:Buffer[]=[];
   let sequence=0;
   const send=(frames:number,loud=false,final=false)=>{
    const chunk=Buffer.alloc(640*frames,loud?15:0);
    chunks.push(chunk);
    return audio.handle({action:final?'finish':'audio',id,sequence:sequence++,pcm:chunk.toString('base64')},enabled);
   };
   await send(mode==='short'?4:10,true);
   await wait(()=>!!streams[n]?.ready);
   assert.equal(streams[n]!.force,undefined);
   if(mode==='long'){await send(10,true);await send(6,true);}
   if(mode==='limit')for(let i=0;i<12;i++)await send(10);
   await send(10);await send(10);await send(mode==='brief'?9:10);
   await send(2,true);
   assert.equal(streams.length,n+1);
   if(mode==='changed'){
    await f.settings.save({section:'realtime',expectedRevision:state.revision,value:{apiKey:'CHANGED'}});
    await assert.rejects(send(1,true),/integration_changed/);
    assert.equal(streams.length,n+1);
    continue;
   }
   await send(1,mode!=='noise');
   const restart=['resume','cancel','drop'].includes(mode);
   if(restart){
    await wait(()=>!!streams[n+1]?.ready);
    assert.equal(streams[n+1]!.force,2000);
    if(mode==='cancel'){
     await audio.handle({action:'cancel',id});
     await assert.rejects(send(1,false,true),/voice_stream_closed/);
     assert.equal(streams.length,n+2);
     continue;
    }
    await send(10);await send(10);await send(10);await send(5,true);
   }
   const result=send(1,false,true);
   if(mode==='drop')await assert.rejects(result,/voice_transcription_failed/);
   else assert.deepEqual(await result,{ok:true,text:'大家继续讨论。'});
   assert.equal(streams.length,n+(restart?2:1),mode);
   assert.deepEqual(Buffer.concat(streams.at(-1)!.audio),Buffer.concat(chunks),mode);
   await assert.rejects(send(1,false,true),/voice_stream_closed/);
  }
 }finally{controller.abort();for(const client of server.clients)client.terminate();server.close();await f.close();}
});

test('导航尾词丢失只在同一控制录音中重识别一次，不使用预览补词或更换操作',async()=>{
 const {AssistVoiceAudio}=await import('../src/service/assist-voice.js');
 const {WebSocketServer}=createRequire(import.meta.url)('ws');
 const f=await fixture(),server=new WebSocketServer({server:f.server});
 const controller=new AbortController();
 let streams:Buffer[][]=[],mode='';
 const wait=async(predicate:()=>boolean)=>{
  for(let i=0;i<150&&!predicate();i++)await new Promise(r=>setTimeout(r,10));
  assert.ok(predicate());
 };
 server.on('connection',(socket:any)=>{
  const samples:Buffer[]=[];
  const attempt=streams.push(samples);
  socket.on('message',(data:Buffer)=>{
   if(data[1]!>>4!==2)return;
   samples.push(gunzipSync(data.subarray(8)));
   const final=!!(data[1]!&2);
   if(attempt===2&&mode==='cancel')return;
   const partial=mode==='bare'||mode==='late'?'请展开':mode==='unsafe'?'请展开密码':'请展开 Re';
   const complete=mode==='complete'?'请展开 Review。':'请展开。';
   const retry=mode==='changed'?'请隐藏 Review。':mode==='again'?'请展开。':mode==='danger'?'请展开密码。':mode==='conflict'?'请展开侧边栏。':'请展开 Review。';
   const reply=(text:string,done:boolean)=>{
    const body=gzipSync(Buffer.from(JSON.stringify({result:{text}})));
    const prefix=Buffer.alloc(12);prefix.set([0x11,done?0x93:0x91,0x11,0]);prefix.writeInt32BE(done?-1:1,4);prefix.writeUInt32BE(body.length,8);
    socket.send(Buffer.concat([prefix,body]));
   };
   if(final&&attempt===1){
    if(mode==='late')reply('请展开 Rev',false);
    if(mode==='withdrawn')reply('',false);
    if(mode==='lateConflict')reply('请展开 Other',false);
    if(mode==='lateUnsafe')reply('请不要展开 Review',false);
   }
   reply(!final?partial:attempt===1?complete:retry,final);
  });
 });
 try{
  const profile={name:'语音',baseUrl:f.baseUrl.replace('http:','ws:'),provider:'volcengine',apiKey:'TEST_SPEECH',model:'bigmodel',resourceId:'volc.bigasr.sauc.duration'};
  const voice={...integrationDefaults().voice,asrEnabled:true,defaultProfileId:'live',profiles:{live:profile}};
  const state=await f.settings.save({section:'voice',expectedRevision:(await f.settings.view()).revision,value:voice});
  const audio=new AssistVoiceAudio(state.revision,true,controller.signal);
  for(mode of ['lost','late','lateConflict','lateUnsafe','withdrawn','sealed','changed','danger','conflict','again','cancel','complete','bare','unsafe','ordinary']){
   streams=[];
   const enabled=mode!=='ordinary';
   const start=await audio.handle({action:'start'},enabled);
   assert.ok('id'in start&&start.id);
   const id=start.id;
   const chunks:Buffer[]=[];
   const send=(n:number,finish=false,quiet=false)=>{
    const data=Buffer.alloc(n,quiet?0:12),sequence=chunks.length;
    chunks.push(data);
    return audio.handle({action:finish?'finish':'audio',id,sequence,pcm:data.toString('base64'),
     ...(quiet?{quietTail:true as const}:{})},enabled);
   };
   let hint='';
   await send(6400);
   for(let i=0;i<60&&!hint;i++){
    await new Promise(r=>setTimeout(r,5));
    const response=await send(640);
    if('text'in response)hint=response.text??'';
   }
   assert.ok(hint);
   if(mode==='sealed')await send(3200,false,true);
   const result=send(1280,true,true);
   if(mode==='cancel'){
    const cancelled=assert.rejects(result,/voice_stream_closed/);
    await wait(()=>streams.length===2);
    await audio.handle({action:'cancel',id});
    await cancelled;
   }else{
    const recovered=['lost','late','sealed','complete'].includes(mode);
    assert.deepEqual(await result,{ok:true,text:recovered?'请展开 Review。':'请展开。'},mode);
    const count=['complete','lateConflict','lateUnsafe','withdrawn','bare','unsafe','ordinary'].includes(mode)?1:2;
    assert.equal(streams.length,count,mode);
    assert.deepEqual(Buffer.concat(streams.at(-1)!),Buffer.concat(chunks));
    await assert.rejects(send(640,true,true),/voice_stream_closed/);
   }
   await wait(()=>!server.clients.size);
  }
 }finally{
  controller.abort();for(const socket of server.clients)socket.terminate();server.close();await f.close();
 }
});

test('控制短句只恢复临时服务错误、异常断线或有明确预览的空白结果，拒绝冲突、认证失败和重复派发',async()=>{
 const {AssistVoiceAudio}=await import('../src/service/assist-voice.js');
 const {WebSocketServer}=createRequire(import.meta.url)('ws');
 const f=await fixture(),controller=new AbortController();
 const phrase='同事说请显示侧边栏。';
 let mode='',attempts=0,received:Buffer[][]=[];
 const server=new WebSocketServer({server:f.server,verifyClient:(_info:any,respond:any)=>{
  attempts++;
  if(mode==='auth'||mode==='quota')respond(false,mode==='auth'?401:429);
  else respond(true);
 }});
 const wait=async(predicate:()=>boolean)=>{
  for(let i=0;i<180&&!predicate();i++)await new Promise(r=>setTimeout(r,10));
  assert.ok(predicate(),mode);
 };
 server.on('connection',(socket:any,req:any)=>{
  assert.equal(req.headers['x-api-key'],'TEST_SPEECH');
  const parts:Buffer[]=[];
  const attempt=received.push(parts);
  socket.on('message',(data:Buffer)=>{
   if(data[1]!>>4!==2)return;
   parts.push(gunzipSync(data.subarray(8)));
   const final=!!(data[1]!&2);
   if(!final&&attempt===1&&['mid','cancel','changed'].includes(mode)){socket.terminate();return;}
   if(final&&(attempt===1||mode==='busyTwice')&&['busy','busyTwice','processing','timeout','invalid','truncated','corrupt'].includes(mode)){
    const code=mode==='processing'?55000001:mode==='timeout'?45000081:mode==='invalid'?45000001:55000031;
    const frame=Buffer.alloc(12),compressed=mode==='processing'||mode==='corrupt';
    frame.set([0x11,0xf0,compressed?1:0,0]);
    const message=Buffer.from('private detail');
    const body=mode==='processing'?gzipSync(message):message;
    frame.writeUInt32BE(code,4);frame.writeUInt32BE(body.length+Number(mode==='truncated'),8);
    socket.send(Buffer.concat([frame,body]));return;
   }
   if(final&&attempt===1){
    if(mode==='malformed'){socket.send(Buffer.from([0x11]));return;}
    if(mode==='provider'){socket.send(Buffer.from([0x11,0xf0,0,0,0,0,0,0]));return;}
    if(mode==='refused'){socket.close(1008);return;}
    if(['drop','ordinary','twice','long'].includes(mode)){socket.terminate();return;}
   }
   if(final&&attempt===2&&mode==='twice'){socket.terminate();return;}
   let text:string|undefined=phrase;
   if(!final&&(mode==='empty'||mode==='withdraw'&&parts.length>1))text='';
   if(attempt===1&&mode.startsWith('soft'))text=mode==='softWithdraw'&&parts.length===1?phrase:'';
   if(!final&&mode==='short')text='啊';
   if(!final&&mode==='unsafe')text='请发送短信';
   if(final&&attempt===1)text=mode==='missing'?undefined:mode==='punctuation'?'。':'';
   if(final&&attempt===1&&mode==='softMissing')text=undefined;
   if(final&&attempt===2&&mode==='soft')text='下一项。';
   if(final&&attempt===2&&mode==='softConfirm')text='好。';
   if(final&&attempt===2&&mode==='softDanger')text='请发送文件';
   if(final&&attempt===2&&mode==='softEmpty')text='';
   if(final&&attempt===2&&mode==='conflict')text='请显示侧边栏。';
   if(final&&attempt===2&&mode==='different')text=phrase.slice(0,-1);
   const body=gzipSync(Buffer.from(JSON.stringify({result:{text}})));
   const prefix=Buffer.alloc(12);prefix.set([0x11,final?0x93:0x91,0x11,0]);prefix.writeInt32BE(final?-1:1,4);prefix.writeUInt32BE(body.length,8);
   socket.send(Buffer.concat([prefix,body]));
  });
 });
 try{
  const profile={name:'语音',baseUrl:f.baseUrl.replace('http:','ws:'),provider:'volcengine',apiKey:'TEST_SPEECH',model:'bigmodel',resourceId:'volc.bigasr.sauc.duration'};
  const voice={...integrationDefaults().voice,asrEnabled:true,defaultProfileId:'live',profiles:{live:profile}};
  const state=await f.settings.save({section:'voice',expectedRevision:(await f.settings.view()).revision,value:voice});
  const audio=new AssistVoiceAudio(state.revision,true,controller.signal);
  for(mode of ['soft','softMissing','softWithdraw','softConfirm','softDanger','softEmpty','softTone','busy','busyTwice','processing','timeout','invalid','truncated','corrupt','mid','drop','twice','ordinary','long','auth','quota','malformed','provider','refused','blank','punctuation','short','unsafe','empty','withdraw','missing','conflict','different','cancel','changed']){
   attempts=0;received=[];
   const enabled=mode!=='ordinary';
   const start=await audio.handle({action:'start'},enabled);
   assert.ok('id'in start&&start.id);
   const id=start.id,clip=[Buffer.alloc(6400,12),Buffer.alloc(640,15),Buffer.alloc(640,0)];
   if(mode.startsWith('soft')){
    const voiced=Buffer.alloc(6400);
    for(let i=0;i<3200;i++){
     const t=i/16000,phase=2*Math.PI*(168*t+(mode==='softTone'?0:226*t*t));
     voiced.writeInt16LE(Math.round(880*Math.sin(phase)),2*i);
    }
    clip.splice(0,clip.length,Buffer.alloc(6400),voiced,Buffer.alloc(6400));
   }
   if(mode==='long')clip.unshift(...Array.from({length:40},()=>Buffer.alloc(6400,12)));
   const run=async()=>{
    for(const [sequence,data] of clip.entries()){
     const final=sequence===clip.length-1;
     const reply=await audio.handle({action:final?'finish':'audio',id,sequence,pcm:data.toString('base64')},enabled);
     if(final)return reply;
     if(!sequence&&['mid','cancel','changed'].includes(mode)){
      await wait(()=>received.length===1&&server.clients.size===0);
      if(mode==='cancel')await audio.handle({action:'cancel',id});
      if(mode==='changed')await f.settings.save({section:'realtime',expectedRevision:state.revision,value:{apiKey:'CHANGED'}});
     }
    }
   };
   const errors:Record<string,RegExp>={auth:/voice_auth_failed/,quota:/voice_quota_exceeded/,cancel:/voice_stream_closed/,changed:/integration_changed/};
   const success=['busy','processing','timeout','mid','drop','blank','punctuation'].includes(mode);
   if(mode==='soft')assert.deepEqual(await run(),{ok:true,text:'下一项。'});
   else if(success)assert.deepEqual(await run(),{ok:true,text:phrase},mode);
   else await assert.rejects(run(),errors[mode]??(mode.startsWith('soft')||['empty','withdraw','missing','short','unsafe','conflict','different'].includes(mode)?/voice_no_speech/:/voice_transcription_failed/),mode);
   await wait(()=>!server.clients.size);
   const count=success||['soft','softConfirm','softDanger','softEmpty','busyTwice','twice','conflict','different'].includes(mode)?2:1;
   assert.equal(attempts,count,mode);
   if(count===2&&mode.startsWith('soft')){
    assert.deepEqual(Buffer.concat(received[0]!),Buffer.concat(clip));
    assert.equal(Buffer.concat(received[1]!).length,Buffer.concat(clip).length);
    assert.notDeepEqual(Buffer.concat(received[1]!),Buffer.concat(clip));
   }else if(count===2)assert.deepEqual(Buffer.concat(received[1]!),Buffer.concat(clip),mode);
  }
 }finally{
  controller.abort();for(const socket of server.clients)socket.terminate();server.close();await f.close();
 }
});

test('控制流合并连续的静音短包，恢复说话和最后一包不丢样本，不跨语段',async()=>{
 const {openVolcengine}=await import('../src/service/voice-volcengine.js');
 const {WebSocketServer}=createRequire(import.meta.url)('ws');
 const f=await fixture(),server=new WebSocketServer({server:f.server});
 const received:Buffer[]=[];
 server.on('connection',(socket:any)=>socket.on('message',(raw:Buffer)=>{
  if(raw[1]!>>4!==2)return;
  received.push(gunzipSync(raw.subarray(8)));
  if(!(raw[1]!&2))return;
  const body=Buffer.from(JSON.stringify({result:{text:'完成'}}));
  const head=Buffer.alloc(8);head.set([0x11,0x92,0x10,0]);head.writeUInt32BE(body.length,4);
  socket.send(Buffer.concat([head,body]));
 }));
 const connect=()=>openVolcengine({baseUrl:f.baseUrl.replace('http:','ws:'),model:'test'},{});
 const cancelled=connect(),socket=connect();
 try{
  cancelled.write(Buffer.alloc(640,41),false,true);
  cancelled.close();
  await assert.rejects(cancelled.result,/voice_stream_closed/);
  const expected:Buffer[]=[];
  for(const [n,bytes] of [640,640,1280,640,1280,6400,640,640].entries()){
   const chunk=Buffer.alloc(bytes,n);
   expected.push(Buffer.from(chunk));
   socket.write(chunk,n===7,n!==5);
   chunk.fill(0);
  }
  assert.equal(await socket.result,'完成');
  assert.deepEqual(received.map(b=>b.length),[3200,3200,4480,1280]);
  assert.deepEqual(Buffer.concat(received),Buffer.concat(expected));
 }finally{socket.close();cancelled.close();for(const client of server.clients)client.terminate();server.close();await f.close();}
});

test("paired phone streams PCM to the configured SAUC socket without receiving credentials or sharing sessions", async () => {
  const { MobileVoice } = await import("../src/mobile/voice.js");
  const { MobileDevices, mobilePairFingerprint } = await import("../src/mobile/devices.js");
  const { MobileGateway } = await import("../src/mobile/gateway.js");
  const { MobileFacade } = await import("../src/mobile/facade.js");
  const { mobileB64 } = await import("../src/protocol/mobile-wire.js");
  const { mobileClient } = await import("./helpers/mobile-client.js");
  const { TeamStore } = await import("../src/service/team-store.js");
  const { WebSocketServer } = await import("ws");
  const f = await fixture();
  const wss = new WebSocketServer({ server: f.server });
  const store = new TeamStore(f.root);
  const devices = new MobileDevices(store);
  devices.configure({ action: "enable" });
  const facade = new MobileFacade({ conversations: { async owner(room: string) {
    if (room !== "owned") throw Error("wrong room");
  } } }, store, devices);
  const gateway = new MobileGateway(devices, (p, method, input) => facade.call(p, method, input), p => facade.disconnect(p));
  const packets: Buffer[] = [];
  wss.on("connection", (socket, req) => {
    assert.equal(req.headers["x-api-key"], "TEST_MOBILE_ASR");
    socket.on("message", (raw: Buffer) => {
      if ((raw[1]! >> 4) !== 2) return;
      packets.push(gunzipSync(raw.subarray(8)));
      const final = !!(raw[1]! & 2);
      const data = gzipSync(Buffer.from(JSON.stringify({ result: { text: final ? "测试完成" : "预览" } })));
      const prefix = Buffer.alloc(12);
      prefix.set([0x11, final ? 0x93 : 0x91, 0x11, 0]);
      prefix.writeInt32BE(final ? -1 : 1, 4);
      prefix.writeUInt32BE(data.length, 8);
      socket.send(Buffer.concat([prefix, data]));
    });
  });
  let pair, phone, other;
  try {
    await gateway.start();
    const { payload } = devices.invite(gateway.port);
    const url = "ws://127.0.0.1:" + gateway.port + "/mobile/connect";
    pair = await mobileClient(url, { credentialId: payload.inviteId, secret: payload.secret, publicKey: payload.publicKey });
    const prepare = { action: "prepare", roomId: "owned" };
    await assert.rejects(pair.call("voice.stream", prepare), /mobile_pair_required/);
    await pair.call("pair", { name: "语音手机" });
    devices.configure({ action: "approve", id: payload.inviteId, fingerprint: mobilePairFingerprint(mobileB64(pair.key.publicKey)), allowApprovals: false });
    const auth = await pair.call("pair", { name: "语音手机" });
    await pair.call("pair", { action: "finish" });
    const saved = { credentialId: auth.deviceId, secret: auth.secret, publicKey: auth.publicKey };
    phone = await mobileClient(url, saved, pair.key);
    other = await mobileClient(url, saved, pair.key);
    await assert.rejects(phone.call("voice.stream", prepare), /voice_asr_unconfigured/);
    const voice = { ...integrationDefaults().voice, asrEnabled: true, defaultProfileId: "live", profiles: {
      live: { name: "豆包", provider: "volcengine", baseUrl: f.baseUrl.replace("http:", "ws:"), apiKey: "TEST_MOBILE_ASR",
        model: "bigmodel", resourceId: "volc.bigasr.sauc.duration" },
    } };
    await f.settings.save({ section: "voice", expectedRevision: (await f.settings.view()).revision, value: voice });
    await assert.rejects(phone.call("voice.stream", { ...prepare, baseUrl: f.baseUrl }), /unknown_field/);
    await assert.rejects(phone.call("voice.stream", { ...prepare, roomId: "foreign" }));
    const ready = await phone.call("voice.stream", prepare);
    assert.deepEqual(Object.keys(ready), ["session"]);
    const start = { ...ready, action: "start" };
    await assert.rejects(other.call("voice.stream", start), /voice_stream_closed/);
    const { id } = await phone.call("voice.stream", start);
    const bytes = Buffer.alloc(3200, 1);
    const packet = { ...ready, action: "audio", id, sequence: 0, pcm: bytes.toString("base64") };
    await phone.call("voice.stream", packet);
    await assert.rejects(phone.call("voice.stream", packet), /voice_stream_closed/);
    const result = await phone.call("voice.stream", { ...packet, action: "finish", sequence: 1 });
    assert.equal(result.text, "测试完成");
    assert.deepEqual(packets, [bytes, bytes]);
    assert.equal(store.operationsWithPrefix("mobile-operation:").length, 0);
    await phone.call("voice.stream", { ...ready, action: "stop" });
    await assert.rejects(phone.call("voice.stream", start), /voice_stream_closed/);
    const expired = new MobileVoice();
    expired.close();
    await assert.rejects(expired.handle(prepare, async () => {}), /voice_stream_closed/);
  } finally {
    pair?.close();
    phone?.close();
    other?.close();
    await gateway.close();
    store.close();
    for (const client of wss.clients) client.terminate();
    wss.close();
    await f.close();
  }
});
