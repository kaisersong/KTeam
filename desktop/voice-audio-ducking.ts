import {execFile} from 'node:child_process';
import {mkdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {dirname} from 'node:path';
import {promisify} from 'node:util';

const execFileAsync=promisify(execFile);

export type SystemAudioDevice={
 getVolume:()=>Promise<number>;
 setVolume:(volume:number)=>Promise<void>;
 isHeadphoneConnected:()=>Promise<boolean>;
};

export type PersistedDuckingState={
 originalVolume:number;
 targetVolume:number;
 duckedAt:number;
 pid:number;
};

export type DuckResult=
 |{ducked:true;originalVolume:number;targetVolume:number}
 |{ducked:false;reason:'disabled'|'has_system_audio_permission'|'headphones_connected'|'already_ducked'|'already_quiet'|'device_error'};

export type RestoreResult=
 |{restored:true;volume:number}
 |{restored:false;reason:'not_ducked'|'user_adjusted'|'device_error'};

const DEFAULT_DUCK_RATIO=0.25;
const DEFAULT_MIN_VOLUME=12;
const DEFAULT_TOLERANCE=2;

function clampVolume(value:number){
 return Math.max(0,Math.min(100,Math.round(value)));
}

/**
 * Crash-safe speaker volume ducking controller for environments without system-audio permission.
 * - Persists original volume before lowering so a crash never leaves speaker stuck low.
 * - Skips ducking when headphones/headsets are connected.
 * - Respects manual user volume changes during speech and never overwrites them.
 */
export class AudioDuckingController{
 private active?:PersistedDuckingState;
 private readonly ratio:number;
 private readonly minVolume:number;
 private readonly tolerance:number;

 constructor(
  private readonly device:SystemAudioDevice,
  private readonly statePath:string,
  options?:{ratio?:number;minVolume?:number;tolerance?:number}
 ){
  this.ratio=options?.ratio??DEFAULT_DUCK_RATIO;
  this.minVolume=options?.minVolume??DEFAULT_MIN_VOLUME;
  this.tolerance=options?.tolerance??DEFAULT_TOLERANCE;
 }

 private readPersisted():PersistedDuckingState|undefined{
  try{
   const raw=JSON.parse(readFileSync(this.statePath,'utf8'));
   if(typeof raw?.originalVolume==='number'&&typeof raw?.targetVolume==='number'&&
      Number.isFinite(raw.originalVolume)&&Number.isFinite(raw.targetVolume)){
    return {
     originalVolume:clampVolume(raw.originalVolume),
     targetVolume:clampVolume(raw.targetVolume),
     duckedAt:typeof raw.duckedAt==='number'?raw.duckedAt:0,
     pid:typeof raw.pid==='number'?raw.pid:0
    };
   }
  }catch{}
  return undefined;
 }

 private writePersisted(state:PersistedDuckingState){
  mkdirSync(dirname(this.statePath),{recursive:true,mode:0o700});
  const tmp=`${this.statePath}.${process.pid}.tmp`;
  writeFileSync(tmp,JSON.stringify(state),{mode:0o600});
  renameSync(tmp,this.statePath);
 }

 private clearPersisted(){
  try{rmSync(this.statePath,{force:true});}catch{}
 }

 /** Recover volume if a previous process crashed while speakers were ducked. */
 async recoverOnStartup():Promise<RestoreResult>{
  const saved=this.readPersisted();
  if(!saved)return {restored:false,reason:'not_ducked'};
  try{
   const current=clampVolume(await this.device.getVolume());
   if(Math.abs(current-saved.targetVolume)>this.tolerance){
    this.clearPersisted();
    return {restored:false,reason:'user_adjusted'};
   }
   await this.device.setVolume(saved.originalVolume);
   this.clearPersisted();
   return {restored:true,volume:saved.originalVolume};
  }catch{
   return {restored:false,reason:'device_error'};
  }
 }

 async duck(options:{enabled:boolean;hasSystemAudioPermission:boolean}):Promise<DuckResult>{
  if(!options.enabled)return {ducked:false,reason:'disabled'};
  if(options.hasSystemAudioPermission)return {ducked:false,reason:'has_system_audio_permission'};
  if(this.active)return {ducked:false,reason:'already_ducked'};
  try{
   if(await this.device.isHeadphoneConnected()){
    return {ducked:false,reason:'headphones_connected'};
   }
   const originalVolume=clampVolume(await this.device.getVolume());
   if(originalVolume<=this.minVolume){
    return {ducked:false,reason:'already_quiet'};
   }
   const targetVolume=clampVolume(Math.min(originalVolume-1,Math.max(5,originalVolume*this.ratio)));
   const state:PersistedDuckingState={
    originalVolume,
    targetVolume,
    duckedAt:Date.now(),
    pid:process.pid
   };
   // Persist original volume BEFORE changing system volume so crash recovery always has it.
   this.writePersisted(state);
   try{
    await this.device.setVolume(targetVolume);
   }catch{
    this.clearPersisted();
    return {ducked:false,reason:'device_error'};
   }
   this.active=state;
   return {ducked:true,originalVolume,targetVolume};
  }catch{
   return {ducked:false,reason:'device_error'};
  }
 }

 async restore():Promise<RestoreResult>{
  const state=this.active??this.readPersisted();
  this.active=undefined;
  if(!state)return {restored:false,reason:'not_ducked'};
  try{
   const current=clampVolume(await this.device.getVolume());
   // Respect user manual volume adjustment made while ducked.
   if(Math.abs(current-state.targetVolume)>this.tolerance){
    this.clearPersisted();
    return {restored:false,reason:'user_adjusted'};
   }
   await this.device.setVolume(state.originalVolume);
   this.clearPersisted();
   return {restored:true,volume:state.originalVolume};
  }catch{
   return {restored:false,reason:'device_error'};
  }
 }
}

const HEADPHONE_OUTPUT_PATTERN=/headphone|airpods|earbuds|headset|bluetooth|earphone|耳机|蓝牙/i;

/** macOS system audio adapter using osascript and CoreAudio device metadata. */
export function createMacSystemAudioDevice():SystemAudioDevice{
 return {
  async getVolume(){
   const {stdout}=await execFileAsync('osascript',['-e','output volume of (get volume settings)']);
   const value=Number.parseInt(stdout.trim(),10);
   if(!Number.isFinite(value))throw Error('audio_volume_unreadable');
   return clampVolume(value);
  },
  async setVolume(volume:number){
   const safe=clampVolume(volume);
   await execFileAsync('osascript',['-e',`set volume output volume ${safe}`]);
  },
  async isHeadphoneConnected(){
   try{
    const {stdout}=await execFileAsync('system_profiler',['SPAudioDataType','-json']);
    const data=JSON.parse(stdout);
    const items:any[]=data?.SPAudioDataType?.[0]?._items??[];
    const defaultOutput=items.find(item=>item?.coreaudio_default_audio_output_device==='spaudio_yes');
    if(!defaultOutput)return false;
    const descriptor=`${defaultOutput._name??''} ${defaultOutput.coreaudio_device_transport??''}`;
    return HEADPHONE_OUTPUT_PATTERN.test(descriptor);
   }catch{
    return false;
   }
  }
 };
}
