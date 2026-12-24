import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {privateTempDir} from './helpers/private-temp.js';
import {
 DEFAULT_SYSTEM_AUDIO_SECONDS,
 SYSTEM_AUDIO_SAMPLE_RATE,
 SystemAudioReferenceChannel,
 SystemAudioRingBuffer,
 TTS_ECHO_TAIL_MS,
 isSystemAudioFollowUpQuery
} from '../desktop/voice-system-audio.js';
import {
 AudioDuckingController,
 type SystemAudioDevice
} from '../desktop/voice-audio-ducking.js';
import {IntegrationSettings,integrationDefaults} from '../src/service/integration-settings.js';

test('SystemAudioRingBuffer defaults to 3 minutes, wraps in memory, blocks TTS echo, and zeroes on clear',()=>{
 const defaultBuf=new SystemAudioRingBuffer();
 assert.equal(defaultBuf.maxSamples,DEFAULT_SYSTEM_AUDIO_SECONDS*SYSTEM_AUDIO_SAMPLE_RATE);

 const ring=new SystemAudioRingBuffer({durationSeconds:1,sampleRate:4});
 assert.equal(ring.maxSamples,4);
 assert.equal(ring.append(Int16Array.of(10,20,30),1000),true);
 assert.deepEqual([...ring.snapshotPcm()],[10,20,30]);
 assert.equal(ring.append(Int16Array.of(40,50,60),1100),true);
 assert.deepEqual([...ring.snapshotPcm()],[30,40,50,60]);

 // TTS self-echo suppression + tail guard.
 ring.setTtsSpeaking(true,2000);
 assert.equal(ring.append(Int16Array.of(99,100),2050),false);
 ring.setTtsSpeaking(false,2100);
 assert.equal(ring.append(Int16Array.of(101,102),2100+TTS_ECHO_TAIL_MS-1),false);
 assert.deepEqual([...ring.snapshotPcm()],[30,40,50,60]);
 assert.equal(ring.append(Int16Array.of(70),2100+TTS_ECHO_TAIL_MS),true);
 assert.deepEqual([...ring.snapshotPcm()],[40,50,60,70]);

 const wav=ring.snapshotWav();
 assert.ok(wav&&wav.toString('ascii',0,4)==='RIFF'&&wav.toString('ascii',8,12)==='WAVE');
 assert.equal(wav.byteLength,44+8);

 ring.clear();
 assert.equal(ring.sampleCount,0);
 assert.equal(ring.snapshotWav(),undefined);
});

test('SystemAudioReferenceChannel stays strictly read-only, ignores non-follow-up commands, and wipes on disable/dispose',async()=>{
 let transcribeCalls=0;
 const channel=new SystemAudioReferenceChannel(async()=>{
  transcribeCalls++;
  return '外放里刚才说：发送、删除、停止、打开设置';
 },{durationSeconds:10,sampleRate:16000});

 // Disabled by default: ingest is ignored.
 assert.equal(channel.ingest(new Int16Array([100,200,300])),false);
 assert.equal(channel.buffer.sampleCount,0);

 channel.setEnabled(true);
 assert.equal(channel.ingest(new Int16Array(1600).fill(500)),true);

 // Ordinary user commands never query computer audio buffer.
 assert.equal(isSystemAudioFollowUpQuery('打开侧边栏'),false);
 assert.equal(await channel.queryReference('打开侧边栏'),undefined);
 assert.equal(transcribeCalls,0);

 // Explicit follow-up transcribes on-demand as strictly read-only reference.
 const ref=await channel.queryReference('刚才电脑里说了什么？');
 assert.equal(transcribeCalls,1);
 assert.ok(ref);
 assert.equal(ref.readonly,true);
 assert.equal(ref.canTriggerActions,false);
 assert.match(ref.contextBlock,/不落盘、仅追问时参考、不触发操作/);
 assert.match(ref.transcript,/发送、删除、停止/);

 // Disabling immediately clears the ring buffer.
 channel.setEnabled(false);
 assert.equal(channel.buffer.sampleCount,0);
 channel.setEnabled(true);
 assert.equal(await channel.queryReference('刚才电脑里说了什么？'),undefined);
 assert.equal(transcribeCalls,1);

 // Dispose also wipes immediately.
 channel.ingest(new Int16Array(160).fill(300));
 channel.dispose();
 assert.equal(channel.isEnabled,false);
 assert.equal(channel.buffer.sampleCount,0);
});

test('AudioDuckingController ducks safely, skips headphones, recovers after crash, and respects manual user volume changes',async()=>{
 const root=privateTempDir(join(tmpdir(),'kteam-ducking-'));
 const statePath=join(root,'ducking-state.json');
 let volume=80;
 let headphones=false;
 const device:SystemAudioDevice={
  async getVolume(){return volume;},
  async setVolume(next){volume=next;},
  async isHeadphoneConnected(){return headphones;}
 };
 try{
  const controller=new AudioDuckingController(device,statePath);

  // Disabled or already has system audio permission -> no-op.
  assert.deepEqual(await controller.duck({enabled:false,hasSystemAudioPermission:false}),{ducked:false,reason:'disabled'});
  assert.deepEqual(await controller.duck({enabled:true,hasSystemAudioPermission:true}),{ducked:false,reason:'has_system_audio_permission'});

  // Headphones connected -> never duck.
  headphones=true;
  assert.deepEqual(await controller.duck({enabled:true,hasSystemAudioPermission:false}),{ducked:false,reason:'headphones_connected'});
  assert.equal(volume,80);
  assert.equal(existsSync(statePath),false);

  // Speaker output -> persist original volume and duck, then restore cleanly.
  headphones=false;
  const ducked=await controller.duck({enabled:true,hasSystemAudioPermission:false});
  assert.equal(ducked.ducked,true);
  assert.equal(volume,20);
  assert.equal(existsSync(statePath),true);
  assert.deepEqual(await controller.restore(),{restored:true,volume:80});
  assert.equal(volume,80);
  assert.equal(existsSync(statePath),false);

  // User manual adjustment during speech takes priority over restore.
  await controller.duck({enabled:true,hasSystemAudioPermission:false});
  assert.equal(volume,20);
  volume=65; // User manually adjusts speaker volume.
  assert.deepEqual(await controller.restore(),{restored:false,reason:'user_adjusted'});
  assert.equal(volume,65);
  assert.equal(existsSync(statePath),false);

  // Crash recovery: simulate crash while ducked, new process recovers original volume.
  volume=72;
  await controller.duck({enabled:true,hasSystemAudioPermission:false});
  assert.equal(volume,18);
  assert.equal(existsSync(statePath),true);
  const afterCrash=new AudioDuckingController(device,statePath);
  assert.deepEqual(await afterCrash.recoverOnStartup(),{restored:true,volume:72});
  assert.equal(volume,72);
  assert.equal(existsSync(statePath),false);
 }finally{
  rmSync(root,{recursive:true,force:true});
 }
});

test('IntegrationSettings defaults voice.audioDucking to true and persists updates',async()=>{
 const root=privateTempDir(join(tmpdir(),'kteam-ducking-settings-'));
 const before=process.env.KTEAM_MODEL_CONFIG_DIR;
 process.env.KTEAM_MODEL_CONFIG_DIR=join(root,'config');
 try{
  const settings=new IntegrationSettings();
  let state=await settings.view();
  assert.equal(state.settings.voice.audioDucking,true);
  state=await settings.save({
   expectedRevision:state.revision,
   section:'voice',
   value:{...integrationDefaults().voice,audioDucking:false}
  });
  assert.equal(state.settings.voice.audioDucking,false);
 }finally{
  if(before===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;
  else process.env.KTEAM_MODEL_CONFIG_DIR=before;
  rmSync(root,{recursive:true,force:true});
 }
});
