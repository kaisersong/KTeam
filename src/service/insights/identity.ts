import {createHmac} from 'node:crypto';
import {quality,type UsageLabel} from '../../protocol/work-insights.js';
import {limits, type Dimension,type Control,type Totals} from './tables.js';

type Label={id:string;name:string;route?:'local'|'remote'};
export type InsightDirectory=Partial<Record<Dimension,Label[]>>&{incomplete?:Dimension[]};
const changed={agent:256,model:512,peer:1024};
export function modelRoute(binding:{providerId:string;protocol:string;baseUrl:string;wireModel:string}){
 const {providerId,protocol,baseUrl,wireModel}=binding;
 if(!providerId||!protocol||!baseUrl||!wireModel)return undefined;
 // Neither sampling options nor the configured context window change the target.
 return JSON.stringify([providerId,protocol,baseUrl,wireModel]);
}
function category(c:Control,table:Dimension,id:string){
 return createHmac('sha256',c.salt).update(table).update('\0').update(id).digest('hex').slice(0,32);
}
type Slot={code:string;holders:Set<()=>void>};
export class IdentitySlots {
 private active=new Map<string,Slot>();
 // A directory response cannot revoke categories claimed while it was in flight.
 revision=0;
 constructor(private totals:Totals){}
 reset(){this.revision++;this.active.clear();}
 private discard(table:Dimension,code:string){
  this.revision++;
  const slot=this.active.get(table+code);
  if(slot)for(const invalidate of [...slot.holders])invalidate();
  this.totals.merge(table,code,'unknown',quality.identity);
 }
 /** Only a successful, complete local directory read can prove revocation. */
 resolve(c:Control,table:Dimension,directory:InsightDirectory,prune:boolean){
  const known=new Map<string,UsageLabel>();
  const labels=directory[table];
  if(labels){
   for(const {id,name,route} of labels){
    const clean=name.replace(/[\x00-\x1f\x7f\u202a-\u202e\u2066-\u2069]/g,'').trim().slice(0,80);
    if(!id||!clean)continue;
    known.set(category(c,table,id),{kind:'named',name:clean,...(route?{route}:{})});
   }
   if(prune&&!directory.incomplete?.includes(table))for(const code of this.totals.identified(table))if(!known.has(code))this.discard(table,code);
  }
  return (code:string):UsageLabel=>{
   if(table==='agent'&&code==='system')return {name:'系统调用',kind:'system'};
   if(code==='other')return {name:'其他',kind:'other'};
   return known.get(code)??{name:'未识别',kind:'unknown'};
  };
 }
 assign(c:Control,table:Dimension,id?:string|null,claim=true){
  if(table==='agent'&&id===null)return 'system';
  if(!id)return 'unknown';
  const code=category(c,table,id);
  if(this.totals.exists(table,code))return code;
  if(!claim)return 'unknown';
  this.revision++;
  if(this.totals.identified(table).length<limits[table])return code;
  const stamp=changed[table];
  if(!(this.totals.flags(c.highDay)&stamp)){
   const old=this.totals.coldest(table,c.highDay,key=>this.active.has(table+key));
   if(old){
    this.totals.merge(table,old,'other',quality.merged);
    this.totals.mark(c.highDay,stamp);
    return code;
   }
  }
  this.totals.mark(c.highDay,quality.merged);
  this.totals.mark(0,quality.merged);
  return 'other';
 }
 /** A completion may affect only its original buckets. Revocation drops the entire receipt. */
 protect(keys:[Dimension,string][],invalidated:()=>void){
  const release=()=>{
   for(const [dimension,code] of keys){
    const key=dimension+code,slot=this.active.get(key);
    if(slot?.holders.delete(invalidate)&&!slot.holders.size)this.active.delete(key);
   }
  };
  const invalidate=()=>{release();invalidated();};
  for(const [table,code] of keys){
   if(code.length!==32)continue;
   const key=table+code;
   let slot=this.active.get(key);
   if(!slot){slot={code,holders:new Set()};this.active.set(key,slot);}
   slot.holders.add(invalidate);
  }
  return release;
 }
}
