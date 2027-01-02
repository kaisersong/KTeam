import assert from 'node:assert/strict';
import {once} from 'node:events';
import {registerHooks} from 'node:module';
import {test} from 'node:test';
import {WebSocketServer,type WebSocket} from 'ws';
import {isolateRuntimeProfile} from './helpers/private-temp.js';
import {IntegrationSettings} from '../src/service/integration-settings.js';

test('双工通话使用隔离服务核对连接、转写与消费边界',{timeout:15000},async t=>{
 isolateRuntimeProfile(t);
 const socket=new WebSocketServer({port:0,host:'127.0.0.1'});
 t.after(async()=>{
  for(const ws of socket.clients)ws.terminate();
  await new Promise<void>(done=>socket.close(()=>done()));
 });
 await once(socket,'listening');
 const address=socket.address();assert.ok(address&&typeof address==='object');
 const code="import WS from "+JSON.stringify(import.meta.resolve('ws'))+";"+
  "export default class extends WS{constructor(_,options){super('ws://127.0.0.1:"+address.port+"',options)}}";
 let redirected=false;
 const hooks=registerHooks({resolve(specifier,context,next){
  if(specifier==='ws'&&context.parentURL?.endsWith('/service/voice-duplex.js')){
   redirected=true;return {shortCircuit:true,url:'data:text/javascript,'+encodeURIComponent(code)};
  }
  return next(specifier,context);
 }});
 t.after(()=>hooks.deregister());
 const {VoiceDuplex}=await import('../src/service/voice-duplex.js');
 assert.ok(redirected);
 const settings=new IntegrationSettings();
 const {revision}=await settings.save({section:'realtime',expectedRevision:(await settings.view()).revision,value:{apiKey:'isolated-duplex'}});
 const duplex=new VoiceDuplex(async()=>'测试');
 t.after(()=>duplex.close());
 const target={roomId:'room',botId:'bot'};
 const start=async()=>{
  const connection=once(socket,'connection');
  const opening=duplex.handle({action:'start',expectedRevision:revision,...target});
  const [ws]=await connection as [WebSocket];
  const [first]=await once(ws,'message');
  assert.equal(JSON.parse(first.toString()).type,'session.create');
  ws.send(JSON.stringify({type:'session.created'}));
  const opened=await opening;assert.ok('id' in opened);
  const id=opened.id;
  let sequence=0;
  const poll=async(muted=false)=>{
   const value=await duplex.handle({action:'audio',id,sequence:sequence++,muted,pcm:muted?'':Buffer.alloc(640).toString('base64')});
   assert.ok('interrupt' in value);return value;
  };
  // A pong acts as a wire barrier after all preceding text frames.
  const emit=async(...events:object[])=>{
   for(const event of events)ws.send(JSON.stringify(event));
   const barrier=once(ws,'pong');ws.ping();await barrier;
  };
  return {ws,id,poll,emit,end:()=>duplex.handle({action:'end',id})};
 };
 const asr='conversation.item.input_audio_transcription.';
 const begin=(item_id:string)=>({type:asr+'started',item_id});
 const finish=(item_id:string,text:string)=>({type:asr+'completed',item_id,text});
 await t.test('只消费当前已完成的原文，错误绑定、过期、空终稿、迟到或重复的事件均不放行',async t=>{
  const {id,poll,emit,end}=await start();
  const take=(turn:number)=>duplex.consumeTranscript(id,turn,target,revision);
  await emit(begin('a'),{type:asr+'delta',item_id:'a',delta:'帮我看看屏幕'});
  assert.equal((await poll()).final,undefined);assert.equal(take(1),undefined);
  await emit(finish('a','   '),finish('a','旧结果'));
  const empty=await poll();assert.equal(empty.user,'帮我看看屏幕');assert.equal(empty.final,undefined);assert.equal(take(1),undefined);
  await emit(begin('b'),finish('a','不是本轮'));assert.equal((await poll()).final,undefined);
  const text='  请帮我看看这里  ';
  await emit(finish('b',text));assert.equal((await poll()).final,true);
  assert.equal(duplex.consumeTranscript('another',2,target,revision),undefined);
  assert.equal(duplex.consumeTranscript(id,2,{...target,botId:'other'},revision),undefined);
  assert.equal(duplex.consumeTranscript(id,2,{...target,roomId:'other'},revision),undefined);
  assert.equal(duplex.consumeTranscript(id,2,target,'another'),undefined);
  assert.equal(take(1),undefined);assert.equal(take(2),text);assert.equal(take(2),undefined);
  await emit(begin('b'),finish('b',text));assert.equal((await poll()).interrupt,2);assert.equal(take(2),undefined);
  await emit(begin('c'),finish('c',text));await poll(true);await poll(false);assert.equal(take(3),undefined);
  await poll(true);await emit(begin('d'));await poll(false);await emit(finish('d',text));assert.equal(take(4),undefined);
  await emit(begin('e'),finish('e',text));await emit(begin('f'));assert.equal(take(5),undefined);
  const now=performance.now();
  await emit(finish('f',text));
  const clock=t.mock.method(performance,'now',()=>now+10_000);
  assert.equal(take(6),undefined);clock.mock.restore();
  await emit(begin('g'),finish('g',text));await end();assert.equal(take(7),undefined);
 });
 for(const [seconds,period,blocked] of [[12,1000,200],[24,100,70]] as const)
 await t.test('宿主每 '+period+' 毫秒阻塞 '+blocked+' 毫秒，真实连接按原时钟有序发送 '+seconds+' 秒音频',async t=>{
  const {id,ws,emit,end}=await start();
  const wire:number[]=[];
  ws.on('message',data=>{
   const packet=JSON.parse(data.toString());
   if(packet.type==='input_audio_buffer.append')wire.push(Buffer.from(packet.audio,'base64').readUInt16LE());
  });
  // Simulate a busy host without sleeping in CI. The microphone keeps
  // advancing even when a single callback can no longer keep up.
  let at=0,previous=0,sequence=0,frame=0,peak=0;
  t.mock.timers.enable({apis:['setTimeout']});
  const clock=t.mock.method(performance,'now',()=>at);
  try{
   for(;at<=seconds*1000+400;at+=10){
    if(at%period>=10&&at%period<10+blocked)continue;
    t.mock.timers.tick(at-previous);previous=at;
    while(sequence*60<seconds*1000&&sequence*60<=at){
     const data=Buffer.alloc(3*640);
     for(let i=0;i<3;i++)data.writeUInt16LE(frame++,640*i);
     const reply=await duplex.handle({action:'audio',id,sequence:sequence++,muted:false,pcm:data.toString('base64')});
     assert.ok('bufferedFrames' in reply&&Number.isSafeInteger(reply.bufferedFrames));
     peak=Math.max(peak,reply.bufferedFrames);
     // The socket uses real I/O even while the clock advances virtually.
     // Drain it regularly so this measures the host queue, not TCP limits.
     if(sequence%10===0)await emit();
    }
   }
   await emit();
  }finally{
   clock.mock.restore();t.mock.timers.reset();
   const closed=once(ws,'close');await end();await closed;
  }
  assert.deepEqual(wire,Array.from({length:seconds*50},(_,i)=>i));
  assert.ok(peak>0&&peak<25);
  t.diagnostic('队列峰值 '+peak+' 帧');
 });
 await t.test('未到期不提前发送，每次至多补两帧，静音和挂断撤掉排队音频',async t=>{
  const {id,ws,emit,end}=await start();
  const wire:number[]=[];
  ws.on('message',data=>{
   const packet=JSON.parse(data.toString());
   if(packet.type==='input_audio_buffer.append')wire.push(Buffer.from(packet.audio,'base64').readUInt16LE());
  });
  let at=0,sequence=0,frame=0;
  t.mock.timers.enable({apis:['setTimeout']});
  const clock=t.mock.method(performance,'now',()=>at);
  const tick=async(ms:number)=>{at+=ms;t.mock.timers.tick(ms);await emit();};
  const enqueue=async(count:number)=>{
   const data=Buffer.alloc(count*640);
   for(let i=0;i<count;i++)data.writeUInt16LE(frame++,640*i);
   const reply=await duplex.handle({action:'audio',id,sequence:sequence++,muted:!count,pcm:data.toString('base64')});
   assert.ok('bufferedFrames' in reply);await emit();return reply.bufferedFrames;
  };
  try{
   assert.equal(await enqueue(10),9);assert.deepEqual(wire,[0]);
   await tick(19);assert.deepEqual(wire,[0]);
   await tick(1);assert.deepEqual(wire,[0,1]);
   await tick(99);assert.deepEqual(wire,[0,1,2,3,4]);
   await tick(10);assert.deepEqual(wire,[0,1,2,3,4,5,6]);
   assert.equal(await enqueue(0),0);assert.equal(await enqueue(3),2);
   await tick(10);assert.deepEqual(wire,[0,1,2,3,4,5,6,10]);
   const closed=once(ws,'close');await end();await closed;
   at+=500;t.mock.timers.tick(500);
   assert.deepEqual(wire,[0,1,2,3,4,5,6,10]);
  }finally{clock.mock.restore();t.mock.timers.reset();await end();}
 });
 await t.test('积压到 75 帧仍接受，下一帧触发保护，不接收重复序号',async t=>{
  const {id,end}=await start();
  t.mock.timers.enable({apis:['setTimeout']});
  const enqueue=(sequence:number,count:number)=>duplex.handle({action:'audio',id,sequence,muted:false,
   pcm:Buffer.alloc(count*640).toString('base64')});
  try{
   for(let n=0;n<7;n++)await enqueue(n,10);
   await assert.rejects(enqueue(6,1),/voice_stream_closed/);
   const full=await enqueue(7,6);
   assert.ok('bufferedFrames' in full);assert.equal(full.bufferedFrames,75);
   await assert.rejects(enqueue(8,1),/voice_call_failed/);
  }finally{t.mock.timers.reset();await end();}
 });
 await t.test('断线保留同会话错误，不泄露服务端内容，结束、跨连接与异常恢复隔离',async()=>{
  for(const [code,message,expected] of [
   [401,'authentication failed','voice_call_auth_failed'],
   [55000001,'ExceededConcurrentDurationLimit','voice_quota_exceeded'],
   [55000001,'ClientError:InvalidSpeaker','voice_call_rejected'],
   [50700000,'stream recv timeout','voice_call_failed'],
   [42000020,'bad parameter','voice_call_rejected'],
   [0,'','voice_call_failed'],
  ] as const){
   const {ws,id,poll,emit,end}=await start();
   await emit(begin('a'),finish('a','请求'));assert.equal((await poll()).final,true);
   const closed=once(ws,'close');
   if(code)ws.send(JSON.stringify({type:'error',error:{code,message:message+' PRIVATE_DIAGNOSTIC'}}));
   else ws.close(1012);
   await closed;
   assert.equal(duplex.consumeTranscript(id,1,target,revision),undefined);
   await assert.rejects(poll(),{message:expected});
   await assert.rejects(duplex.handle({action:'audio',id:'other'}),/voice_stream_closed/);
   await end();await assert.rejects(poll(),/voice_stream_closed/);
  }
 });
});
