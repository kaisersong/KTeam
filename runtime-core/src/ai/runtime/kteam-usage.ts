/** Protocol-specific totals before adapters supply defaults or session estimates. */
export interface KTeamUsage {input:number;output:number;cached?:number;written?:number}
function count(value:unknown):value is number{return typeof value==='number'&&Number.isSafeInteger(value)&&value>=0;}
function record(value:unknown):Record<string,unknown>{
 return typeof value==='object'&&value!==null&&!Array.isArray(value)?value as Record<string,unknown>:{};
}
function agreed(values:unknown[]){
 const supplied=values.filter(n=>n!==undefined);
 const first=supplied[0];
 return count(first)&&supplied.every(n=>first===n)?first:undefined;
}
function valid(value:KTeamUsage,total:unknown){
 const sum=value.input+value.output;
 return count(sum)&&(total===undefined||sum===total)?value:undefined;
}
/** For inclusive inputs the cache is a subset, never an extra cost. */
export function kteamInclusiveUsage(value:unknown,format:'chat'|'responses'|'decision'='chat'):KTeamUsage|undefined{
 const row=record(value);
 if(row.estimated===true)return;
 const chat=format==='chat';
 const input=row[chat?'prompt_tokens':'input_tokens'],output=row[chat?'completion_tokens':'output_tokens'];
 if(!count(input)||!count(output))return;
 const usage:KTeamUsage={input,output};
 const details=record(row[chat?'prompt_tokens_details':'input_tokens_details']);
 const read=agreed([details.cached_tokens,row.prompt_cache_hit_tokens,row.cached_tokens,row.cache_read_input_tokens]);
 const miss=row.prompt_cache_miss_tokens;
 if(read!==undefined&&read<=input&&(miss===undefined||count(miss)&&read+miss===input))usage.cached=read;
 const write=agreed([details.cache_creation_tokens,row.cache_creation_input_tokens]);
 if(write!==undefined&&write<=input)usage.written=write;
 // Explicit cache creation and read fields describe disjoint input components.
 if(usage.cached!==undefined&&usage.written!==undefined&&usage.cached+usage.written>input){
  delete usage.cached;delete usage.written;
 }
 return valid(usage,row.total_tokens);
}
/** The three input components are disjoint. Missing components cannot be silently zeroed. */
export function kteamSplitUsage(start:unknown,terminal:unknown):KTeamUsage|undefined{
 const first=record(start),end=record(terminal);
 if(first.estimated===true||end.estimated===true)return;
 const component=(name:string)=>agreed([first[name],end[name]]);
 const base=component('input_tokens'),cached=component('cache_read_input_tokens'),written=component('cache_creation_input_tokens');
 const output=end.output_tokens;
 if(base===undefined||cached===undefined||written===undefined||!count(output))return;
 return valid({input:base+cached+written,output,cached,written},end.total_tokens);
}

/** Numeric state only. Never turn an intermediate cumulative snapshot into final usage. */
export class KTeamChatUsage {
 private id?:string;
 private stopped=false;
 private invalid=false;
 private usage?:KTeamUsage;
 private readConflict=false;
 private writeConflict=false;
 observe(id:unknown,raw:unknown,finished:boolean,metadata:boolean){
  if(typeof id!=='string'||!id||this.id!==undefined&&id!==this.id){this.invalid=true;return;}
  this.id=id;
  if(this.stopped&&!metadata){this.invalid=true;return;}
  if(finished)this.stopped=true;
  if(!this.stopped||raw==null)return;
  const last=kteamInclusiveUsage(raw);
  if(!last){this.invalid=true;return;}
  if(this.usage){
   const previous=this.usage;
   if(last.input!==previous.input||last.output!==previous.output){this.invalid=true;return;}
   if(previous.cached!==undefined&&previous.cached!==last.cached)this.readConflict=true;
   if(previous.written!==undefined&&previous.written!==last.written)this.writeConflict=true;
  }
  // A repeated terminal packet must not restore a counter invalidated by a conflicting packet.
  const row=record(raw),details=record(row.prompt_tokens_details);
  if(last.cached===undefined&&[details.cached_tokens,row.prompt_cache_hit_tokens,row.cached_tokens,
   row.cache_read_input_tokens].some(n=>n!==undefined))this.readConflict=true;
  if(last.written===undefined&&[details.cache_creation_tokens,row.cache_creation_input_tokens].some(n=>n!==undefined))this.writeConflict=true;
  if(this.readConflict)delete last.cached;
  if(this.writeConflict)delete last.written;
  this.usage=last;
 }
 final(){return this.stopped&&!this.invalid?this.usage:undefined;}
}
