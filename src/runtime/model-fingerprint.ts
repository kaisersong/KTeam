import {AsyncLocalStorage} from 'node:async_hooks';
import {createHash} from 'node:crypto';

type Route={providerId:string;protocol:string;baseUrl:string;wireModel:string;runtimeOptions?:Record<string,unknown>};
type WindowStamp={limit:number;index:number}|{empty:true};
type Scope={
 state<T>(key:string):T|null;
 stateOnce(key:string,value:unknown):unknown;
 bindingsForModel(modelId:string):{kind:string;model:string;fingerprint:string}[];
};
const scope=new AsyncLocalStorage<Scope>();
export function withModelFingerprints<T>(store:Scope,run:()=>T){return scope.run(store,run);}

/** Only the local context window can change without changing a bound model.
 * Retain the exact digest already captured in work, approvals and schedules.
 * Never substitute a cached endpoint, model, credentials or generation options. */
export function modelFingerprint(modelId:string,binding:Route){
 const {providerId,protocol,baseUrl,wireModel,runtimeOptions}=binding;
 const digest=(options?:Record<string,unknown>)=>createHash('sha256').update(JSON.stringify({
  modelId,providerId,protocol,baseUrl,wireModel,runtimeOptions:options,
 })).digest('hex');
 const {contextLimit,...options}=runtimeOptions??{};
 const stable=digest(Object.keys(options).length?options:undefined);
 const store=scope.getStore();
 if(!store)return stable;
 const key='model-window-v1:'+stable;
 const stamp=store.state<WindowStamp>(key);
 if(stamp){
  if(typeof stamp!=='object')return stable;
  if('empty' in stamp)return stamp.empty===true&&!Object.keys(options).length?digest({}):stable;
  const entries=Object.entries(options);
  if(!Number.isSafeInteger(stamp.limit)||stamp.limit<=0||!Number.isInteger(stamp.index)||stamp.index<0||stamp.index>entries.length)return stable;
  entries.splice(stamp.index,0,['contextLimit',stamp.limit]);
  return digest(Object.fromEntries(entries));
 }
 const original=digest(runtimeOptions);
 if(original===stable)return stable;
 // Prove the old full binding before recording the numeric encoding. A drifted
 // or missing binding must still go through the normal explicit rebind flow.
 if(!store.bindingsForModel(modelId).some(b=>b.kind==='xiaok-hosted'&&b.model===wireModel&&b.fingerprint===original))return stable;
 if(runtimeOptions&&!Object.keys(runtimeOptions).length)store.stateOnce(key,{empty:true});
 else if(typeof contextLimit==='number'&&Number.isSafeInteger(contextLimit)&&contextLimit>0)
  store.stateOnce(key,{limit:contextLimit,index:Object.keys(runtimeOptions!).indexOf('contextLimit')});
 else return stable;
 return original;
}
