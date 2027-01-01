import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdirSync,writeFileSync} from 'node:fs';
import {registerHooks} from 'node:module';
import {join,resolve} from 'node:path';
import {test} from 'node:test';
import {WebSocketServer} from 'ws';
import {realUpstreams} from './helpers/real-upstreams.js';

test('服务冷启动与首次普通双工通话不加载 RTC，显式协商媒体才加载',{timeout:60000},async t=>{
 const service=await realUpstreams();
 const root=join(service.root,'host');
 mkdirSync(root,{mode:0o700});
 const before={KTEAM_MODEL_CONFIG_DIR:process.env.KTEAM_MODEL_CONFIG_DIR,KTEAM_RUNTIME_ENTRY:process.env.KTEAM_RUNTIME_ENTRY};
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
 process.env.KTEAM_MODEL_CONFIG_DIR=join(service.root,'model');
 const socket=new WebSocketServer({port:0,host:'127.0.0.1'});
 const loaded=new Set<string>();
 let host:Awaited<ReturnType<typeof import('../src/service/server.js').startHost>>|undefined;
 t.after(async()=>{
  try{await host?.close();}finally{
   hooks.deregister();
   for(const conn of socket.clients)conn.terminate();
   await new Promise<void>(done=>socket.close(()=>done()));
   await service.close();
   for(const [key,value] of Object.entries(before))if(value===undefined)delete process.env[key];else process.env[key]=value;
  }
 });
 await once(socket,'listening');
 const address=socket.address();assert.ok(address&&typeof address==='object');
 // Only this test process redirects the provider's WebSocket. Neither the
 // product nor its IPC accepts a caller-provided endpoint.
 const redirect="import WS from "+JSON.stringify(import.meta.resolve('ws'))+";"+
  "export default class extends WS {constructor(_,options){super('ws://127.0.0.1:"+address.port+"',options)}}";
 const hooks=registerHooks({
  resolve(specifier,context,next){
   if(specifier==='ws'&&context.parentURL?.endsWith('/service/voice-duplex.js'))
    return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(redirect)};
   return next(specifier,context);
  },
  load(url,context,next){
   for(const name of ['voice-duplex','voice-context','voice-media'])
    if(url.endsWith('/service/'+name+'.js'))loaded.add(name);
   if(url.includes('/node_modules/werift/'))loaded.add('werift');
   return next(url,context);
  },
 });
 let sessions=0;
 const frame=new Promise<string>(done=>socket.on('connection',conn=>{
  conn.on('message',raw=>{
   const msg=JSON.parse(raw.toString());
   if(msg.type==='session.create'){
    sessions++;
    conn.send(JSON.stringify({type:'session.created'}));
   }
   if(msg.type==='input_audio_buffer.append')done(msg.audio);
  });
 }));
 const {sharedRuntime}=await import('../src/runtime/native.js');
 const config=await (await sharedRuntime()).loadConfig();
 config.providers.fixture={protocol:'openai_legacy',apiKey:'fixture',baseUrl:'http://127.0.0.1:'+address.port+'/v1'};
 config.models.fixture={provider:'fixture',model:'fixture'};
 config.defaultModelId='fixture';
 writeFileSync(join(process.env.KTEAM_MODEL_CONFIG_DIR,'config.json'),JSON.stringify(config),{mode:0o600});
 const start=performance.now();
 const {startHost}=await import('../src/service/server.js');
 const {hostRequest}=await import('../src/service/client.js');
 const {initConfig}=await import('../src/service/config.js');
 const {createDesktopAPI}=await import('../desktop/semantic-api.js');
 const upstream=service.upstream.options;
 initConfig(root,{version:1,brokerUrl:upstream.brokerUrl,kswarmUrl:upstream.kswarmUrl});
 host=await startHost({root,upstream});
 const call=(path:string,input?:unknown)=>hostRequest(root,'kteam-main',path,input);
 const desktop=createDesktopAPI(call);
 await call('/v1/handshake');
 const boot=performance.now()-start;
 assert.deepEqual([...loaded],[]);
 const {roomId,botId}=await desktop.ensureAssistant();
 assert.ok(roomId&&botId);
 const initial=await desktop.integrationSettings();
 const {revision}=await desktop.saveIntegrationSettings({section:'realtime',expectedRevision:initial.revision,value:{apiKey:'isolated-voice'}});
 const duplex=(input:unknown)=>call('/v1/app/voice/duplex',input);
 assert.deepEqual([...loaded],[]);
 const first=performance.now();
 const {id}=await duplex({action:'start',roomId,botId,expectedRevision:revision});
 assert.ok(id);
 const connected=performance.now()-first;
 const pcm=Buffer.alloc(640,1).toString('base64');
 await duplex({action:'audio',id,sequence:0,pcm,muted:false});
 assert.equal(await frame,pcm);
 await duplex({action:'end',id});
 assert.equal(sessions,1);
 assert.deepEqual([...loaded].sort(),['voice-context','voice-duplex']);
 t.diagnostic('服务启动 '+Math.round(boot)+' ms，首通 '+Math.round(connected)+' ms，普通 WebSocket 已收音频，RTC 加载 0 次');
 const {VoiceMedia}=await import('../src/service/voice-media.js');
 assert.ok(loaded.has('voice-media')&&!loaded.has('werift'));
 const client=new VoiceMedia(),peer=new VoiceMedia();
 try{
  await client.offer(offer=>peer.answer(offer));
  assert.ok(loaded.has('werift'));
 }finally{client.close();peer.close();}
});
