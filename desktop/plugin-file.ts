import {constants} from 'node:fs';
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

// The selected path never leaves the native picker. The renderer only receives a validated preview.
export async function readSelectedPlugin(selected:string){
 if(!/\.json$/i.test(selected))throw invalid();
 const bytes=await readBounded(selected).catch(error=>{
  if(error instanceof Error&&error.message==='plugin_source_too_large')throw error;
  throw invalid();
 });
 let source:string;
 try{source=new TextDecoder('utf-8',{fatal:true}).decode(bytes);}
 catch{throw invalid();}
 return parsePluginSource(source,'file');
}
