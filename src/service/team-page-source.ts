import {randomUUID} from 'node:crypto';
import {fields,KTeamError,record,text} from '../errors.js';
import {parseDataJson} from '../protocol/json.js';
import {digest,packageBytes,parseComputedPage,parseTeamRows,queryValues} from '../plugins/team/manifest.js';
import type {TeamPage,TeamResult,TeamRow,TeamSources} from '../protocol/team-plugins.js';
import type {BotPlugins} from './bot-plugins.js';
import {integrationRevision,pageConnections} from './integration-settings.js';

const stale=():never=>{throw new KTeamError('team_source_changed',409);};
const incompatible=():never=>{throw new KTeamError('team_source_contract',409);};
const protocol='2025-11-25';
const expired=()=>new KTeamError('team_source_failed',502);

async function connections(){
 const config=await pageConnections();
 const allowed=new Map<string,{id:string;label:string;origin:string;url:string}>();
 for(const [id,server] of Object.entries(config.servers) as [string,{name:string;enabled:boolean;type:string;url:string}][]){
  if(server?.type!=='http'||server.enabled!==true||!/^[-\w.]{1,80}$/.test(server.name))continue;
  let url:URL;
  try{url=new URL(server.url);}catch{continue;}
  if(url.username||url.password||url.search||url.hash||!(url.protocol==='https:'||
     (url.protocol==='http:'&&['localhost','127.0.0.1','[::1]'].includes(url.hostname))))continue;
  allowed.set(id,{id,label:server.name,origin:url.origin,url:url.href});
 }
 return {...config,allowed};
}

// Intentionally limited to the stateless JSON response profile. No SSE, redirects, session continuation or callbacks.
async function rpc(url:string,auth:Record<string,string>,signal:AbortSignal,method:string,params:unknown,id?:number){
 const response=await fetch(url,{method:'POST',redirect:'error',signal,credentials:'omit',
  headers:{...auth,'content-type':'application/json',accept:'application/json, text/event-stream','mcp-protocol-version':protocol},
  body:JSON.stringify({jsonrpc:'2.0',method,params,id})});
 if(response.headers.has('mcp-session-id')||!response.ok){await response.body?.cancel();incompatible();}
 if(id===undefined){
  await response.body?.cancel();
  if(response.status!==202)incompatible();
  return {};
 }
 if(response.status!==200||!response.headers.get('content-type')?.match(/^application\/json\b/i)||!response.body){
  await response.body?.cancel();return incompatible();
 }
 const reader=response.body.getReader(),chunks:Uint8Array[]=[];
 let length=0;
 for(;;){
  const next=await reader.read();
  if(next.done)break;
  length+=next.value.length;
  if(length>packageBytes+16384){await reader.cancel();incompatible();}
  chunks.push(next.value);
 }
 const data=record(parseDataJson(new TextDecoder('utf8',{fatal:true}).decode(Buffer.concat(chunks)),packageBytes+16384));
 if(data.id!==id||data.jsonrpc!=='2.0'||'error' in data)throw expired();
 return record(data.result);
}

async function queryRemote(page:TeamPage,values:TeamRow,config:{url:string;auth:Record<string,string>},
 signal:AbortSignal,current:()=>Promise<void>){
 const {contract,action}=page.query!;
 const send=(method:string,params:unknown,id?:number)=>rpc(config.url,config.auth,signal,method,params,id);
 const hello=await send('initialize',{protocolVersion:protocol,clientInfo:{name:'KTeam Pages',version:'1.0.0'},capabilities:{}},1);
 if(hello.protocolVersion!==protocol||!record(hello.capabilities).tools)incompatible();
 await send('notifications/initialized',{});
 const list=await send('tools/list',{},2);
 if(!Array.isArray(list.tools)||list.nextCursor||list.tools.length>128)return incompatible();
 const tools=list.tools.map(record).filter(item=>item.name===action.operation);
 if(tools.length!==1)return incompatible();
 const tool=tools[0]!,hints=record(tool.annotations),schema=record(tool.inputSchema);
 if(record(tool._meta)['kteam.app/page']!==contract||hints.readOnlyHint!==true||hints.destructiveHint!==false||
    schema.type!=='object'||schema.additionalProperties!==false)incompatible();
 const properties=record(schema.properties);
 const required=schema.required??[];
 if(!Array.isArray(required)||required.some(name=>!action.inputs.some(input=>input.id===name&&input.required))||
    Object.keys(properties).length!==action.inputs.length||action.inputs.some(input=>
     !Object.hasOwn(properties,input.id)||record(properties[input.id]).type!==(input.kind==='number'?'number':'string')||
     !!input.required!==required.includes(input.id)))incompatible();
 await current();
 const data=await send('tools/call',{name:action.operation,arguments:values},3);
 if(data.isError)throw expired();
 const result=record(data.structuredContent);
 fields(result,['rows']);
 return parseTeamRows(page.view,result.rows);
}

function ticketBinding(proof:unknown){
 const {windowId,instanceId,ownerEpoch,roomId,botId,handle}=record(proof);
 return digest([windowId,instanceId,ownerEpoch,roomId,botId,handle]);
}
type Ticket={binding:string;revision:string;expires:number};

/** Missing permissions, navigation and revocation invalidate even an already in-flight response. */
export class TeamPageSource{
 private pending=new Map<string,Ticket>();
 private inFlight=new Map<AbortController,string>();
 constructor(private plugins:BotPlugins){}
 close(){this.plugins.team.wasm.close();this.pending.clear();for(const controller of this.inFlight.keys())controller.abort();}

 private page(value:unknown){return this.plugins.page(value);}
 dismiss(value:unknown){
  const input=record(value);
  fields(input,['proof']);
  this.plugins.dismiss(input.proof);
  const binding=ticketBinding(input.proof);
  for(const [id,ticket] of this.pending)if(ticket.binding===binding)this.pending.delete(id);
  for(const [controller,key] of this.inFlight)if(key===binding)controller.abort();
  return {ok:true};
 }
 async verify(value:unknown){
  const input=record(value);
  fields(input,['proof']);
  await this.page(input.proof);
  return {ok:true as const};
 }
 async compute(value:unknown,signal?:AbortSignal){
  const input=record(value);
  fields(input,['proof','values']);
  const page=await this.page(input.proof);
  const {view}=page,registry=this.plugins.team.catalog();
  const route=registry.routes.get(page.key);
  const provider=registry.items.get(page.id)?.active.manifest.provider;
  if(route?.operation!=='team_page'||route.page!==page||!view.compute||provider?.kind!=='wasm')
   throw new KTeamError('bot_plugin_forbidden',403);
  const values=queryValues(view.compute.inputs,input.values);
  const binding=ticketBinding(input.proof);
  if([...this.inFlight.values()].includes(binding))throw new KTeamError('team_wasm_busy',409);
  const controller=new AbortController();
  const abort=signal?AbortSignal.any([controller.signal,signal]):controller.signal;
  this.inFlight.set(controller,binding);
  try{
   const args={abi:1,view:view.id,values,rows:provider.data?.[view.id]??[]};
   const output=await this.plugins.team.wasm.run(provider,JSON.stringify(args),abort);
   if(abort.aborted||page!==await this.page(input.proof))throw new KTeamError('team_plugin_changed',409);
   return parseComputedPage(view,output);
  }finally{this.inFlight.delete(controller);}
 }
 async import(value:unknown):Promise<TeamResult>{
  const input=record(value);
  fields(input,['proof','rows']);
  const page=await this.page(input.proof);
  if(!page.view.allowImport||page.query)throw new KTeamError('bot_plugin_forbidden',403);
  return {ok:true,rows:parseTeamRows(page.view,input.rows)};
 }
 async sources(value:unknown):Promise<TeamSources>{
  const input=record(value);
  fields(input,['proof']);
  const page=await this.page(input.proof);
  if(!page.query)throw new KTeamError('bot_plugin_forbidden',403);
  const {allowed,revision}=await connections();
  if(page!==await this.page(input.proof))stale();
  const requestId=randomUUID();
  for(const [key,ticket] of this.pending)if(ticket.expires<=Date.now()||this.pending.size>=32)this.pending.delete(key);
  this.pending.set(requestId,{binding:ticketBinding(input.proof),revision,expires:Date.now()+120_000});
  return {ok:true,revision,requestId,sources:[...allowed.values()].map(({id,label,origin})=>({id,label,origin}))};
 }
 async query(value:unknown,signal?:AbortSignal):Promise<TeamResult>{
  const input=record(value);
  fields(input,['proof','requestId','sourceId','expectedRevision','values']);
  const id=text(input.requestId,'request_id',64);
  const ticket=this.pending.get(id)??stale();
  this.pending.delete(id);
  if(ticket.binding!==ticketBinding(input.proof)||ticket.revision!==input.expectedRevision||ticket.expires<=Date.now())stale();
  const page=await this.page(input.proof);
  if(!page.query)throw new KTeamError('bot_plugin_forbidden',403);
  const values=queryValues(page.query.action.inputs,input.values);
  const {allowed,headers,revision}=await connections();
  const source=allowed.get(text(input.sourceId,'source_id',80))??stale();
  if(ticket.revision!==revision||this.inFlight.size>=4)stale();
  const controller=new AbortController();
  const abort=AbortSignal.any([controller.signal,AbortSignal.timeout(12_000),...(signal?[signal]:[])]);
  const current=async()=>{
   if(ticket.revision!==await integrationRevision()||page!==await this.page(input.proof)||abort.aborted)stale();
  };
  this.inFlight.set(controller,ticket.binding);
  try{
   const auth=headers(source.id);
   await current();
   const rows=await queryRemote(page,values,{url:source.url,auth},abort,current);
   await current();
   return {ok:true,rows};
  }catch(error){
   if(error instanceof KTeamError&&/^(team_source_|team_plugin_|bot_plugin_)/.test(error.code))throw error;
   throw expired();
  }finally{this.inFlight.delete(controller);controller.abort();}
 }
}
