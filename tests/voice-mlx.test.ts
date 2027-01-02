import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {once} from 'node:events';
import {readFileSync} from 'node:fs';
import {test} from 'node:test';
import {IntegrationSettings,integrationDefaults} from '../src/service/integration-settings.js';
import {transcribeAudio} from '../src/service/voice.js';
import {isolateRuntimeProfile} from './helpers/private-temp.js';

const baseUrl='http://127.0.0.1:8765/v1',model='whisper-small-mlx';
const profile=(apiKey:string)=>({name:'本机 MLX Whisper · Metal',provider:'whisper',baseUrl,model,apiKey});

test('添加本机 Metal 转写配置保留原服务与默认选择，密钥不随配置返回',async t=>{
 isolateRuntimeProfile(t);
 const settings=new IntegrationSettings(),initial=await settings.view();
 const apiKey=randomBytes(24).toString('hex');
 const previous={name:'原服务',provider:'whisper',baseUrl:'http://127.0.0.1:8080/v1',model:'whisper'};
 const value={...integrationDefaults().voice,defaultProfileId:'prior',profiles:{prior:previous,metal:profile(apiKey)}};
 const saved=await settings.save({section:'voice',expectedRevision:initial.revision,value});
 assert.equal(saved.settings.voice.defaultProfileId,'prior');
 assert.equal(saved.settings.voice.profiles.prior.model,'whisper');
 assert.equal(saved.settings.voice.profiles.metal.hasApiKey,true);
 assert.equal(saved.settings.voice.asrEnabled,false);
 assert.equal(JSON.stringify(saved).includes(apiKey),false);
});

// Explicit offline hardware probe. Use a Python environment with the script dependencies,
// a downloaded model and an authorized speech fixture. No system microphone is opened.
if(process.platform==='darwin'&&process.env.KTEAM_MLX_PROBE_WAV){
 test('已缓存的 Metal 模型从本机兼容服务识别中文，拒绝错误来源和重复字段并恢复', {timeout:120_000},async t=>{
  isolateRuntimeProfile(t);
  const sample=process.env.KTEAM_MLX_PROBE_WAV,expected=process.env.KTEAM_MLX_PROBE_TEXT;
  const directory=process.env.KTEAM_MLX_PROBE_MODEL_DIR;
  assert.ok(sample&&expected&&directory);
  const bytes=readFileSync(sample),apiKey=randomBytes(24).toString('hex');
  const child=spawn('python3',['-B','scripts/voice-mlx.py','--model-dir',directory],{
   env:{...process.env,HF_HUB_OFFLINE:'1'},stdio:['pipe','pipe','inherit'],
  });
  const closed=once(child,'exit');
  t.after(async()=>{
   if(child.pid&&child.exitCode===null&&child.signalCode===null){child.kill('SIGINT');await closed;}
  });
  child.stdin.end(apiKey+'\n');
  const ready=await Promise.race([once(child.stdout,'data'),closed.then(()=>{throw Error('mlx_start_failed');})]);
  assert.match(String(ready[0]),/Metal/);
  const url=baseUrl+'/audio/transcriptions',authorization='Bearer '+apiKey;
  const post=(body:FormData|string,headers:Record<string,string>)=>fetch(url,{method:'POST',body,headers,redirect:'error'});
  assert.equal((await post('_',{authorization:'Bearer wrong'})).status,401);
  assert.equal((await post('_',{authorization,origin:'https://example.invalid'})).status,401);
  const form=new FormData();
  form.append('model',model);form.append('model',model);
  form.append('file',new Blob([bytes],{type:'audio/wav'}),'speech.wav');
  assert.equal((await post(form,{authorization})).status,400);
  const settings=new IntegrationSettings(),state=await settings.view();
  const value={...integrationDefaults().voice,asrEnabled:true,defaultProfileId:'metal',profiles:{metal:profile(apiKey)}};
  const saved=await settings.save({section:'voice',expectedRevision:state.revision,value});
  const audio={audioBase64:bytes.toString('base64'),mimeType:'audio/wav',expectedRevision:saved.revision};
  await assert.rejects(transcribeAudio({...audio,expectedRevision:state.revision}),/integration_changed/);
  await assert.rejects(transcribeAudio({...audio,audioBase64:'dGVzdA=='}),/voice_transcription_failed|voice_audio_invalid/);
  for(let i=0;i<2;i++)assert.ok((await transcribeAudio(audio)).text===expected);
 });
}
