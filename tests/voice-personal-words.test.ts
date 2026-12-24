import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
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
  });
  assert.equal(result.ok,true);
  assert.equal(result.text,'打开 KTeam 看 xiaok');
  assert.match(receivedBody,/name="prompt"/);
  assert.match(receivedBody,/KTeam, xiaok/);
 }finally{
  server.closeAllConnections();
  await new Promise<void>(resolve=>server.close(()=>resolve()));
  if(before===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;
  else process.env.KTEAM_MODEL_CONFIG_DIR=before;
  rmSync(root,{recursive:true,force:true});
 }
});
