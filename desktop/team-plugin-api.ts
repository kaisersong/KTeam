import {fields,KTeamError,record} from '../src/errors.js';
import type {BotPluginOpen,BotPluginStamp} from '../src/protocol/bot-plugins.js';
import type {TeamComputeResult,TeamInstallSource,TeamPageTarget,TeamPreview,TeamProposal,TeamQuery,TeamRegistry,TeamResult,TeamRow,TeamSources} from '../src/protocol/team-plugins.js';
import {parseTeamSource} from './plugin-file.js';
import type {OfficialRegistry,OfficialRequest} from '../src/protocol/official-plugins.js';
import type {TeamReview} from '../src/protocol/team-plugins.js';

type Call=(route:string,value?:unknown)=>Promise<any>;
type Proof=Omit<BotPluginOpen,'reference'>&{handle:string;windowId:string};
type Picker=(kind:'team'|'rows')=>Promise<unknown>;
function changed():never{throw new KTeamError('team_plugin_changed',409);}

export function teamPluginAPI(call:Call,windowId:string,handshake:(wasm?:boolean,official?:boolean)=>Promise<BotPluginStamp>,active:(target:TeamPageTarget)=>Proof,pick?:Picker){
 const route='/v1/app/team-plugins/';
 async function plan(value:unknown):Promise<TeamPreview>{
  const manifest=record(value).manifest as {provider?:{kind?:string}}|undefined;
  const stamp=await handshake(manifest?.provider?.kind==='wasm');
  return call(route+'plan',{...record(value),...stamp,windowId});
 }
 async function read<T>(target:TeamPageTarget,action:'data'|'sources'|'query'|'verify'|'compute',params:Record<string,unknown>={}):Promise<T>{
  fields(record(target),['scope','revision','botId','roomId','key','handle']);
  const proof=active(target),stamp=await handshake(action==='compute');
  if(proof.instanceId!==stamp.instanceId||proof.ownerEpoch!==stamp.ownerEpoch||proof.handle!==active(target).handle)changed();
  const result=await call(route+action,{proof,...params});
  if(proof.handle!==active(target).handle)changed();
  return result;
 }
 return {
  officialPlugins:async(mode:'local'|'refresh'):Promise<OfficialRegistry>=>{
   if(mode!=='local'&&mode!=='refresh')throw new KTeamError('unknown_field');
   return call(route+(mode==='local'?'official':'official-refresh'),{...await handshake(true,true),windowId});
  },
  previewOfficialPlugin:async(input:OfficialRequest):Promise<TeamReview>=>{
   fields(record(input),['action','id','expectedRevision','catalogRevision']);
   return call(route+'official-plan',{...input,...await handshake(true,true),windowId});
  },
  teamPlugins:async(...args:never[]):Promise<TeamRegistry>=>{
   if(args.length)throw new KTeamError('unknown_field');
   return call(route+'list',{...await handshake(),windowId});
  },
  previewTeamPlugin:async(input:TeamInstallSource)=>{
   fields(record(input),input.action==='install'?['action','source']:['action','id','expectedRevision']);
   return plan(input.action==='install'?{action:'install',manifest:parseTeamSource(input.source,'paste')}:input);
  },
  previewTeamPluginFile:async(...args:never[])=>{
   if(args.length)throw new KTeamError('unknown_field');
   if(!pick)throw new KTeamError('plugin_picker_unavailable');
   const manifest=await pick('team');
   return manifest===null?null:plan({action:'install',manifest});
  },
  commitTeamPlugin:async(input:TeamProposal):Promise<TeamRegistry>=>{
   fields(record(input),['action','id','digest','previewId','expectedRevision','instanceId','ownerEpoch']);
   const stamp=await handshake();
   if(stamp.instanceId!==input.instanceId||stamp.ownerEpoch!==input.ownerEpoch)changed();
   return call(route+'commit',{...input,windowId});
  },
  importTeamData:async(target:TeamPageTarget)=>{
   fields(record(target),['scope','revision','botId','roomId','key','handle']);
   const proof=active(target);
   if(!pick)throw new KTeamError('plugin_picker_unavailable');
   const rows=await pick('rows');
   if(rows===null)return null;
   if(proof.handle!==active(target).handle)changed();
   return read<TeamResult>(target,'data',{rows});
  },
  verifyTeamPage:(target:TeamPageTarget)=>read<{ok:true}>(target,'verify'),
  computeTeamPage:(input:{target:TeamPageTarget;values:TeamRow})=>{
   fields(record(input),['target','values']);
   return read<TeamComputeResult>(input.target,'compute',{values:input.values});
  },
  teamPageSources:(target:TeamPageTarget)=>read<TeamSources>(target,'sources'),
  queryTeamPage:async(input:TeamQuery)=>{
   fields(record(input),['target','sourceId','expectedRevision','requestId','values']);
   const {target,...params}=input;
   return read<TeamResult>(target,'query',params);
  },
 };
}
