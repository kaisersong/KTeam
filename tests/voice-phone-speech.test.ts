import assert from 'node:assert/strict';
import {spawnSync,type ChildProcess} from 'node:child_process';
import {channel} from 'node:diagnostics_channel';
import {existsSync} from 'node:fs';
import {Socket} from 'node:net';
import {dirname} from 'node:path';
import {test} from 'node:test';
import {phoneSpeech} from '../desktop/phone-speech.js';

const local=process.platform==='darwin'&&/^Tingting\b.*zh_CN/m.test(
 spawnSync('/usr/bin/say',['-v','?'],{encoding:'utf8',timeout:3000}).stdout??''
);

test('本地朗读忽略空文本、嵌入指令和已取消的请求',async()=>{
 for(const text of ['',' \r\n','[[slnc 5000]]','［［rate 1］］','[[rset']){
  assert.equal(await phoneSpeech(text,new AbortController().signal),undefined);
 }
 assert.equal(await phoneSpeech('无需朗读。',AbortSignal.abort()),undefined);
 if(process.platform!=='darwin')assert.equal(await phoneSpeech('没有本地语音。',new AbortController().signal),undefined);
});

// Observe the actual process for this call without substituting a TTS fixture.
async function speak(text:string,cancel=false){
 const events=channel('child_process'),controller=new AbortController();
 let say:ChildProcess|undefined,linked:boolean|undefined;
 const observe=(event:unknown)=>{
  const child=(event as {process:ChildProcess}).process;
  child.once('spawn',()=>{
   if(child.spawnfile!=='/usr/bin/say')return;
   say=child;
   child.stdin?.once('finish',()=>{
    const path=child.spawnargs[child.spawnargs.indexOf('-o')+1];
    linked=!!path&&existsSync(path);
    if(cancel)controller.abort();
   });
  });
 };
 events.subscribe(observe);
 try{
  const pcm=await phoneSpeech(text,controller.signal);
  assert.ok(say);
  const args=say.spawnargs;
  assert.ok(args.includes('--data-format=LEI16@24000')&&args.includes('--channels=1'));
  assert.ok(!args.some(arg=>arg.includes('日历')));
  assert.ok(args.includes('-o'));
  assert.equal(linked,false);
  assert.equal(existsSync(dirname(args[args.indexOf('-o')+1]!)),false);
  assert.ok(say.stdin instanceof Socket);
  return {pcm,bytes:say.stdin.bytesWritten,signal:say.signalCode};
 }finally{events.unsubscribe(observe);}
}

test('本地合成支持中途打断，终止后可再次合成单声道 24 kHz PCM',{skip:!local},async()=>{
 const phrase='已为你打开日历。';
 const cancelled=await speak(phrase.repeat(15)+'不应传入',true);
 assert.equal(cancelled.pcm,undefined);
 assert.equal(cancelled.signal,'SIGKILL');
 assert.equal(cancelled.bytes,Buffer.byteLength(phrase.repeat(15)));
 const {pcm,bytes}=await speak(phrase+'[[slnc 8000]]');
 assert.equal(bytes,Buffer.byteLength(phrase));
 assert.ok(pcm);
 assert.equal(pcm.length%2,0);
 const duration=pcm.length/48000;
 assert.ok(duration>.7&&duration<3.5);
 let energy=0,first=-1,last=0;
 for(let i=0;i<pcm.length;i+=2){
  const sample=pcm.readInt16LE(i);
  energy+=sample*sample;
  if(Math.abs(sample)>=96){
   if(first<0)first=i;
   last=i;
  }
 }
 const rms=Math.sqrt(energy/(pcm.length/2));
 assert.ok(rms>100&&rms<12000);
 assert.ok(first>=0&&first<=24*48);
 assert.ok(pcm.length-last<=55*48+2);
});
