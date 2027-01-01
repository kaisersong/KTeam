import {constants} from 'node:fs';
import {parseDataJson} from '../src/protocol/json.js';
import {KTeamError} from '../src/errors.js';
import {lstat,open} from 'node:fs/promises';
import {parsePluginSource,pluginSourceLimit} from './plugin-source.js';

const invalid=()=>new KTeamError('invalid_plugin_file');
async function readBounded(selected:string){
  if(!(await lstat(selected)).isFile())throw invalid();
  const file=await open(selected,constants.O_RDONLY|constants.O_NOFOLLOW|constants.O_NONBLOCK);
  try{
   const info=await file.stat();
   if(!info.isFile()||!info.size)throw invalid();
   if(info.size>pluginSourceLimit)throw new KTeamError('plugin_source_too_large');
   const buffer=Buffer.alloc(info.size+1);
   let offset=0;
   while(offset<buffer.length){
    const {bytesRead}=await file.read(buffer,offset,buffer.length-offset,null);
    if(!bytesRead)break;
    offset+=bytesRead;
   }
   if(offset!==info.size)throw invalid();
   return buffer.subarray(0,offset);
  }finally{await file.close();}
}

export function parseTeamSource(source:string,kind:'team'|'paste'|'rows'){
 if(typeof source!=='string'||Buffer.byteLength(source)>pluginSourceLimit)throw new KTeamError('plugin_source_too_large');
 const value=source.trim();
 const fenced=kind==='paste'&&/^\x60{3}(?:json)?[ \t]*\r?\n([\s\S]*?)\r?\n\x60{3}$/i.exec(value);
 let parsed:unknown;
 try{parsed=parseDataJson(fenced?fenced[1]!:value,pluginSourceLimit);}
 catch{throw new KTeamError('invalid_plugin_json');}
 if(kind==='rows'){
  if(!Array.isArray(parsed))throw new KTeamError('team_plugin_rows');
 }else if(!parsed||typeof parsed!=='object'||Array.isArray(parsed))throw new KTeamError('invalid_plugin_json');
 else if('manifestVersion' in parsed&&parsed.manifestVersion===1)throw new KTeamError('team_plugin_shortcut');
 return parsed;
}

// The selected path never leaves the native picker. The renderer only receives a validated preview.
export async function readSelectedPlugin(selected:string,kind:'team'|'rows'|'shortcut'='shortcut'){
 if(!/\.json$/i.test(selected)&&!(kind==='team'&&/\.kteam$/i.test(selected)))throw invalid();
 const bytes=await readBounded(selected).catch(error=>{
  if(error instanceof Error&&error.message==='plugin_source_too_large')throw error;
  throw invalid();
 });
 let source:string;
 try{source=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
 catch{throw invalid();}
 return kind==='shortcut'?parsePluginSource(source,'file'):parseTeamSource(source,kind);
}
