import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import {gunzipSync} from 'node:zlib';
import {WebSocketServer} from 'ws';
import {voiceHints} from '../desktop/voice-lexicon.js';
import {voiceSurface} from '../desktop/voice-controls.js';
import {vocabularyHints} from '../src/protocol/voice-vocabulary.js';
import {AssistVoiceAudio} from '../src/service/assist-voice.js';
import {rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {privateTempDir} from './helpers/private-temp.js';
import {
 MAX_PERSONAL_WORDS,
 applyPersonalWords,
 buildLocalWhisperPrompt,
 isLoopbackAsrUrl,
 parsePersonalWords,
 parsePersonalWordsText
} from '../src/protocol/voice-personal-words.js';
import {IntegrationSettings,integrationDefaults} from '../src/service/integration-settings.js';
import {transcribeAudio} from '../src/service/voice.js';
import {encodeMonoWav} from '../desktop/renderer/src/voice-audio.js';

const wav=Buffer.from(encodeMonoWav(new Float32Array(1600))).toString('base64');

test('parsePersonalWords normalizes, dedupes, and enforces 100-item limit',()=>{
 assert.deepEqual(
  parsePersonalWords([' KTeam ','kteam','xiaok','  小K  ','']),
  ['KTeam','xiaok','小K']
 );
 const exact=Array.from({length:MAX_PERSONAL_WORDS},(_,i)=>`term-${i}`);
 assert.equal(parsePersonalWords(exact).length,MAX_PERSONAL_WORDS);
 assert.throws(
  ()=>parsePersonalWords([...exact,'term-overflow']),
  /voice_personal_words_limit/
 );
 assert.throws(
  ()=>parsePersonalWords(['bad\nword']),
  /voice_personal_words_invalid/
 );
 assert.throws(
  ()=>parsePersonalWords(['a'.repeat(49)]),
  /voice_personal_words_invalid/
 );
 assert.deepEqual(
  parsePersonalWordsText('KTeam\nxiaok，小K; KTeam'),
  ['KTeam','xiaok','小K']
 );
});

test('applyPersonalWords fixes local casing and split-space ASR errors without touching unrelated words',()=>{
 const words=['KTeam','xiaok','小K','Kaiser'];
 assert.equal(
  applyPersonalWords('帮我打开 k team 和 xiao k 看看 小 k 的 kaiser 任务',words),
  '帮我打开 KTeam 和 xiaok 看看 小K 的 Kaiser 任务'
 );
 assert.equal(
  applyPersonalWords('desktop keyboard stay unchanged',words),
  'desktop keyboard stay unchanged'
 );
});

test('isLoopbackAsrUrl only allows loopback addresses and buildLocalWhisperPrompt bounds length',()=>{
 assert.equal(isLoopbackAsrUrl('http://127.0.0.1:8080/v1'),true);
 assert.equal(isLoopbackAsrUrl('http://localhost:9000/v1'),true);
 assert.equal(isLoopbackAsrUrl('http://[::1]:9000/v1'),true);
 assert.equal(isLoopbackAsrUrl('https://api.openai.com/v1'),false);
 assert.equal(isLoopbackAsrUrl('http://user:pass@127.0.0.1:8080/v1'),false);
 const prompt=buildLocalWhisperPrompt(Array.from({length:100},(_,i)=>`ProjectTerm${i}`));
 assert.ok(prompt.length>0&&prompt.length<=400);
});

test('IntegrationSettings persists voice.personalWords locally and rejects >100 items',async()=>{
 const root=privateTempDir(join(tmpdir(),'kteam-personal-words-'));
 const before=process.env.KTEAM_MODEL_CONFIG_DIR;
 process.env.KTEAM_MODEL_CONFIG_DIR=join(root,'config');
 try{
  const settings=new IntegrationSettings();
  let state=await settings.view();
  state=await settings.save({
   expectedRevision:state.revision,
   section:'voice',
   value:{...integrationDefaults().voice,personalWords:['KTeam','xiaok','kteam']}
  });
  assert.deepEqual(state.settings.voice.personalWords,['KTeam','xiaok']);
  await assert.rejects(
   ()=>settings.save({
    expectedRevision:state.revision,
    section:'voice',
    value:{
     ...integrationDefaults().voice,
     personalWords:Array.from({length:MAX_PERSONAL_WORDS+1},(_,i)=>`w${i}`)
    }
   }),
   /voice_personal_words_limit/
  );
 }finally{
  if(before===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;
  else process.env.KTEAM_MODEL_CONFIG_DIR=before;
  rmSync(root,{recursive:true,force:true});
 }
});

test('transcribeAudio sends local Whisper prompt on loopback and applies local post-correction',async()=>{
 const root=privateTempDir(join(tmpdir(),'kteam-voice-words-asr-'));
 const before=process.env.KTEAM_MODEL_CONFIG_DIR;
 process.env.KTEAM_MODEL_CONFIG_DIR=join(root,'config');
 let receivedBody='';
 const server=http.createServer((req,res)=>{
  const chunks:Buffer[]=[];
  req.on('data',chunk=>chunks.push(Buffer.from(chunk)));
  req.on('end',()=>{
   receivedBody=Buffer.concat(chunks).toString('utf8');
   res.setHeader('content-type','application/json');
   res.end(JSON.stringify({text:'打开 k team 看 xiao k'}));
  });
 });
 await new Promise<void>(resolve=>server.listen(0,'127.0.0.1',()=>resolve()));
 const address=server.address();
 assert.ok(address&&typeof address==='object');
 try{
  const settings=new IntegrationSettings();
  let state=await settings.view();
  state=await settings.save({
   expectedRevision:state.revision,
   section:'voice',
   value:{
    ...integrationDefaults().voice,
    asrEnabled:true,
    baseUrl:`http://127.0.0.1:${address.port}/v1`,
    model:'whisper-1',
    language:'zh',
    personalWords:['KTeam','xiaok']
   }
  });
  const result=await transcribeAudio({
   audioBase64:wav,
   mimeType:'audio/wav',
   expectedRevision:state.revision
  },undefined,{apps:['星河画板'],controls:['侧边栏']});
  assert.equal(result.ok,true);
  assert.equal(result.text,'打开 KTeam 看 xiaok');
  assert.match(receivedBody,/name="prompt"/);
  assert.match(receivedBody,/KTeam, xiaok, 星河画板, 侧边栏/);
 }finally{
  server.closeAllConnections();
  await new Promise<void>(resolve=>server.close(()=>resolve()));
  if(before===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;
  else process.env.KTEAM_MODEL_CONFIG_DIR=before;
  rmSync(root,{recursive:true,force:true});
 }
});

test('foreground vocabulary is per utterance, limited to safe controls and scoped to one ASR destination',async()=>{
 const nodes=['展开侧边栏','示例同事','发送','文件名.pdf','隐藏侧栏'].map((label,i)=>({
  role:'AXButton',label,element_index:i,frame:{x:4,y:i*32+3,w:100,h:24},enabled:i!==4,actions:['AXPress'],element_token:'snap:'+i
 }));
 const surface=voiceSurface('示例','示例',{x:0,y:0,width:400,height:300,frontTitle:'示例'},nodes,Buffer.alloc(0)).surface;
 const words=voiceHints(['星河画板','Token Manager','abc@example.test','点击确认'],surface);
 assert.deepEqual(words,{apps:['星河画板'],controls:['展开侧边栏']});
 const remote={provider:'volcengine',baseUrl:'wss://example.test/v1'};
 assert.deepEqual(vocabularyHints(remote,words),[]);
 assert.deepEqual(vocabularyHints({...remote,shareVocabulary:true},{apps:[],controls:['示例同事']}),[]);
 assert.deepEqual(vocabularyHints({...remote,shareVocabulary:true,provider:'qwen'},words),[]);
 const root=privateTempDir(join(tmpdir(),'kteam-voice-vocabulary-'));
 const before=process.env.KTEAM_MODEL_CONFIG_DIR;
 process.env.KTEAM_MODEL_CONFIG_DIR=join(root,'config');
 const requests:unknown[]=[],controller=new AbortController();
 const server=new WebSocketServer({host:'127.0.0.1',port:0});
 try{
  await new Promise<void>(resolve=>server.on('listening',resolve));
  const address=server.address();
  assert.ok(address&&typeof address==='object');
  server.on('connection',socket=>socket.on('message',(data:Buffer)=>{
   if(data[1]!>>4===1){requests.push(JSON.parse(gunzipSync(data.subarray(8)).toString()).request.corpus);return;}
   const payload=Buffer.from(JSON.stringify({result:{text:'示例'}})),header=Buffer.alloc(8);
   header.set([0x11,0x92,0x10,0]);header.writeUInt32BE(payload.length,4);
   socket.send(Buffer.concat([header,payload]));
  }));
  const settings=new IntegrationSettings();
  let state=await settings.view();
  const save=(baseUrl:string,shareVocabulary=false)=>settings.save({section:'voice',expectedRevision:state.revision,value:{
   ...integrationDefaults().voice,asrEnabled:true,personalWords:['私人词条'],defaultProfileId:'live',
   profiles:{live:{name:'示例',provider:'volcengine',model:'bigmodel',resourceId:'fixture',apiKey:'FICTIONAL_VOICE_KEY',baseUrl,shareVocabulary}}
  }});
  state=await save('ws://127.0.0.1:'+address.port);
  const channel=new AssistVoiceAudio(state.revision,true,controller.signal);
  for(const vocabulary of [words,undefined]){
   const start=await channel.handle({action:'start'},true,vocabulary);
   assert.ok('id' in start&&typeof start.id==='string');
   await channel.handle({action:'finish',id:start.id,sequence:0,pcm:Buffer.alloc(3200).toString('base64')},true);
  }
  assert.deepEqual(requests,[{context:JSON.stringify({hotwords:[{word:'星河画板'},{word:'展开侧边栏'}]})},undefined]);
  state=await save(remote.baseUrl,true);
  const hints=()=>vocabularyHints(state.settings.voice.profiles.live,words);
  assert.deepEqual(hints(),[]);
  state=await save(remote.baseUrl,true);
  assert.deepEqual(hints(),['星河画板','展开侧边栏']);
  await assert.rejects(channel.handle({action:'start'},true,words),/integration_changed/);
  state=await save(remote.baseUrl,false);
  assert.deepEqual(hints(),[]);
 }finally{
  controller.abort();
  for(const socket of server.clients)socket.terminate();
  server.close();
  if(before===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;
  else process.env.KTEAM_MODEL_CONFIG_DIR=before;
  rmSync(root,{recursive:true,force:true});
 }
});
