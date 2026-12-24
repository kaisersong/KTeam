import {execFile} from 'node:child_process';
import {randomBytes} from 'node:crypto';
import {mkdirSync,readFileSync,renameSync,rmSync,writeFileSync} from 'node:fs';
import {dirname} from 'node:path';
import {promisify} from 'node:util';

const execFileAsync=promisify(execFile);

export const DEFAULT_DUCK_RATIO=0.25;
export const MIN_DUCK_VOLUME=5;
export const DEFAULT_TOLERANCE=2;
export const HEADPHONE_CACHE_TTL_MS=10000;
const OSASCRIPT_TIMEOUT_MS=1500;
const PROFILER_TIMEOUT_MS=2500;

export type SystemAudioDevice={
 available?:boolean;
 getVolume():Promise<number>;
 isMuted?():Promise<boolean>;
 setVolume(volume:number):Promise<void>;
 isHeadphonesActive():Promise<boolean>;
};

export type PersistedDuckState={
 originalVolume:number;
 targetVolume:number;
 duckedAt:number;
};

export type DuckResult={
 ducked:boolean;
 reason:'ducked'|'disabled'|'already_ducked'|'already_muted'|'headphones_active'|'volume_already_low'|'unsupported_platform'|'device_error';
 originalVolume?:number;
 targetVolume?:number;
};

export type RestoreResult={
 restored:boolean;
 reason:'restored'|'not_ducked'|'user_modified'|'device_error';
 volume?:number;
};

function clampVolume(v:number):number{
 if(!Number.isFinite(v))return 0;
 return Math.max(0,Math.min(100,Math.round(v)));
}

/**
 * Permission-free macOS speaker volume ducking controller with crash-safe persistence
 * and serialized operations (mutex) to prevent concurrent duck/restore races.
 */
export class AudioDuckingController{
 private enabled:boolean;
 private readonly duckRatio:number;
 private readonly minVolume:number;
 private readonly tolerance:number;
 private active?:PersistedDuckState;
 private queue:Promise<unknown>=Promise.resolve();
 private readonly resolveEnabled?:()=>Promise<boolean>|boolean;

 constructor(
  private readonly device:SystemAudioDevice,
  private readonly statePath:string,
  options?:{enabled?:boolean;resolveEnabled?:()=>Promise<boolean>|boolean;duckRatio?:number;minVolume?:number;tolerance?:number}
 ){
  this.enabled=options?.enabled??true;
  this.resolveEnabled=options?.resolveEnabled;
  this.duckRatio=options?.duckRatio??DEFAULT_DUCK_RATIO;
  this.minVolume=options?.minVolume??MIN_DUCK_VOLUME;
  this.tolerance=options?.tolerance??DEFAULT_TOLERANCE;
 }

 private enqueue<T>(task:()=>Promise<T>):Promise<T>{
  const run=this.queue.then(task,task);
  this.queue=run.then(()=>{},()=>{});
  return run;
 }

 get isEnabled():boolean{
  return this.enabled;
 }

 setEnabled(enabled:boolean){
  this.enabled=enabled;
 }

 get isDucked():boolean{
  return this.active!==undefined;
 }

 private readPersisted():PersistedDuckState|undefined{
  try{
   const raw=readFileSync(this.statePath,'utf8');
   const parsed=JSON.parse(raw) as Partial<PersistedDuckState>;
   if(
    typeof parsed.originalVolume==='number'&&
    typeof parsed.targetVolume==='number'&&
    Number.isFinite(parsed.originalVolume)&&
    Number.isFinite(parsed.targetVolume)
   ){
    return {
     originalVolume:clampVolume(parsed.originalVolume),
     targetVolume:clampVolume(parsed.targetVolume),
     duckedAt:typeof parsed.duckedAt==='number'?parsed.duckedAt:Date.now()
    };
   }
  }catch{}
  return undefined;
 }

 private writePersisted(state:PersistedDuckState){
  mkdirSync(dirname(this.statePath),{recursive:true});
  const tmp=`${this.statePath}.${process.pid}.${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(tmp,JSON.stringify(state),{mode:0o600});
  renameSync(tmp,this.statePath);
 }

 private clearPersisted(){
  try{rmSync(this.statePath,{force:true});}catch{}
 }

 /** Restore volume if a previous process crashed while ducked. */
 recoverOnStartup():Promise<RestoreResult>{
  return this.enqueue(async()=>{
   if(this.device.available===false){
    this.clearPersisted();
    return {restored:false,reason:'not_ducked'};
   }
   const persisted=this.readPersisted();
   if(!persisted)return {restored:false,reason:'not_ducked'};
   try{
    const current=clampVolume(await this.device.getVolume());
    const muted=this.device.isMuted?await this.device.isMuted():false;
    if(muted||Math.abs(current-persisted.targetVolume)>this.tolerance){
     this.clearPersisted();
     this.active=undefined;
     return {restored:false,reason:'user_modified',volume:current};
    }
    await this.device.setVolume(persisted.originalVolume);
    this.clearPersisted();
    this.active=undefined;
    return {restored:true,reason:'restored',volume:persisted.originalVolume};
   }catch{
    // Keep persisted sentinel intact so next startup/retry can still recover original volume.
    return {restored:false,reason:'device_error'};
   }
  });
 }

 /** Temporarily lower speaker volume while the user is speaking. */
 duck():Promise<DuckResult>{
  return this.enqueue(async()=>{
   let enabled=this.enabled;
   if(enabled&&this.resolveEnabled){
    try{enabled=Boolean(await this.resolveEnabled());}catch{enabled=this.enabled;}
   }
   if(!enabled)return {ducked:false,reason:'disabled'};
   if(this.device.available===false)return {ducked:false,reason:'unsupported_platform'};
   if(this.active||this.readPersisted())return {ducked:false,reason:'already_ducked'};
   try{
    if(this.device.isMuted&&(await this.device.isMuted())){
     return {ducked:false,reason:'already_muted'};
    }
    if(await this.device.isHeadphonesActive()){
     return {ducked:false,reason:'headphones_active'};
    }
    const originalVolume=clampVolume(await this.device.getVolume());
    const requestedTarget=clampVolume(Math.max(this.minVolume,Math.round(originalVolume*this.duckRatio)));
    if(originalVolume<=this.minVolume||requestedTarget>=originalVolume){
     return {ducked:false,reason:'volume_already_low',originalVolume};
    }
    const pendingState:PersistedDuckState={originalVolume,targetVolume:requestedTarget,duckedAt:Date.now()};
    this.writePersisted(pendingState);
    await this.device.setVolume(requestedTarget);
    let effectiveTarget=requestedTarget;
    try{
     effectiveTarget=clampVolume(await this.device.getVolume());
    }catch{}
    const settledState:PersistedDuckState={originalVolume,targetVolume:effectiveTarget,duckedAt:pendingState.duckedAt};
    this.writePersisted(settledState);
    this.active=settledState;
    return {ducked:true,reason:'ducked',originalVolume,targetVolume:effectiveTarget};
   }catch{
    this.clearPersisted();
    this.active=undefined;
    return {ducked:false,reason:'device_error'};
   }
  });
 }

 /** Restore volume after user finishes speaking, unless the user manually adjusted it. */
 restore():Promise<RestoreResult>{
  return this.enqueue(async()=>{
   const state=this.active??this.readPersisted();
   if(!state)return {restored:false,reason:'not_ducked'};
   if(this.device.available===false){
    this.active=undefined;
    this.clearPersisted();
    return {restored:false,reason:'not_ducked'};
   }
   try{
    if(this.device.isMuted&&(await this.device.isMuted())){
     this.active=undefined;
     this.clearPersisted();
     return {restored:false,reason:'user_modified'};
    }
    const current=clampVolume(await this.device.getVolume());
    if(Math.abs(current-state.targetVolume)>this.tolerance){
     this.active=undefined;
     this.clearPersisted();
     return {restored:false,reason:'user_modified',volume:current};
    }
    await this.device.setVolume(state.originalVolume);
    this.active=undefined;
    this.clearPersisted();
    return {restored:true,reason:'restored',volume:state.originalVolume};
   }catch{
    // Keep persisted sentinel intact if setVolume fails so recovery can still restore.
    return {restored:false,reason:'device_error'};
   }
  });
 }
}

const HEADPHONE_OUTPUT_PATTERN=/headphone|airpods|earbuds|headset|bluetooth|beats|bose|sony\s+wh|wf-/iu;

export function createMacSystemAudioDevice(options?:{cacheTtlMs?:number;now?:()=>number}):SystemAudioDevice{
 const cacheTtlMs=options?.cacheTtlMs??HEADPHONE_CACHE_TTL_MS;
 const now=options?.now??(()=>performance.now());
 let cachedHeadphones:{value:boolean;expiresAt:number}|undefined;

 return {
  available:true,
  async getVolume():Promise<number>{
   const {stdout}=await execFileAsync('osascript',['-e','output volume of (get volume settings)'],{timeout:OSASCRIPT_TIMEOUT_MS});
   const parsed=Number.parseInt(stdout.trim(),10);
   if(!Number.isFinite(parsed))throw new Error('invalid_mac_volume');
   return clampVolume(parsed);
  },
  async isMuted():Promise<boolean>{
   const {stdout}=await execFileAsync('osascript',['-e','output muted of (get volume settings)'],{timeout:OSASCRIPT_TIMEOUT_MS});
   return stdout.trim().toLowerCase()==='true';
  },
  async setVolume(volume:number):Promise<void>{
   const safe=clampVolume(volume);
   await execFileAsync('osascript',['-e',`set volume output volume ${safe}`],{timeout:OSASCRIPT_TIMEOUT_MS});
  },
  async isHeadphonesActive():Promise<boolean>{
   const currentNow=now();
   if(cachedHeadphones&&currentNow<cachedHeadphones.expiresAt){
    return cachedHeadphones.value;
   }
   try{
    const {stdout}=await execFileAsync('system_profiler',['SPAudioDataType','-json'],{timeout:PROFILER_TIMEOUT_MS});
    const parsed=JSON.parse(stdout) as {SPAudioDataType?:Array<{_items?:Array<Record<string,unknown>>}>};
    const items=parsed.SPAudioDataType?.flatMap(entry=>entry._items??[])??[];
    const defaultOutput=items.find(item=>
     item.coreaudio_default_audio_output_device==='spaudio_yes'||
     item.coreaudio_default_audio_system_device==='spaudio_yes'
    );
    let result=false;
    if(defaultOutput){
     const name=String(defaultOutput._name??'');
     const transport=String(defaultOutput.coreaudio_device_transport??'');
     result=HEADPHONE_OUTPUT_PATTERN.test(name)||/bluetooth/iu.test(transport);
    }
    cachedHeadphones={value:result,expiresAt:currentNow+cacheTtlMs};
    return result;
   }catch{
    // Fail-closed: if audio device inspection fails, assume headphones to avoid wrongly ducking them.
    return true;
   }
  }
 };
}

export function resolveAudioDuckingEnabled(response:unknown):boolean{
 const record=response as {settings?:{voice?:{audioDucking?:boolean}}} | null | undefined;
 return record?.settings?.voice?.audioDucking!==false;
}

export function createPlatformSystemAudioDevice():SystemAudioDevice{
 if(process.platform==='darwin')return createMacSystemAudioDevice();
 return {
  available:false,
  async getVolume(){return 0;},
  async isMuted(){return false;},
  async setVolume(){},
  async isHeadphonesActive(){return false;}
 };
}
