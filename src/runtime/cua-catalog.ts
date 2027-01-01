import type {Client} from '@modelcontextprotocol/client';
import fs from 'node:fs';
import {delimiter,isAbsolute,join} from 'node:path';

export const macosCuaDriver='/Applications/CuaDriver.app/Contents/MacOS/cua-driver';
export function standardCuaArgs(args?:readonly string[]){
 return args?.[0]==='mcp'&&(args.length===1||args.length===2&&args[1]==='--legacy-mcp');
}

export function driverIn(directories:readonly string[]){
 for(const dir of directories){
  const candidate=join(dir,'cua-driver');
  try{fs.accessSync(candidate,fs.constants.X_OK);return candidate;}catch{}
 }
 return '';
}

type Launch={type:string;command?:string;args?:readonly string[];env?:Record<string,string>};
type Link={client:Pick<Client,'listTools'>;close():Promise<void>};

function nativeCommand(config:Launch){
 if(config.type!=='stdio'||!standardCuaArgs(config.args))return;
 const command=config.command==='cua-driver'
  ?driverIn((config.env?.PATH??process.env.PATH??'').split(delimiter)):config.command;
 if(!command||!isAbsolute(command))return;
 try{if(fs.realpathSync(command)===macosCuaDriver)return command;}catch{}
}

function packed(tools:readonly {name:string}[]){
 const names=new Set(tools.map(t=>t.name));
 return names.size===tools.length&&names.has('apps')&&names.has('computer')&&
    (names.size===2||names.size===3&&names.has('browser'));
}

// Only the native driver's packed surface can request a second, read-only
// handshake. Never retry a failed probe, a custom launcher or a tool call.
export async function connectCuaCatalog<C extends Launch,T extends Link>(
 config:C,open:(launch:C)=>Promise<T>,options:{timeout:number;signal?:AbortSignal},
){
 const read=async(launch:C)=>{
  options.signal?.throwIfAborted();
  const connection=await open(launch);
  try{
   options.signal?.throwIfAborted();
   const catalog=await connection.client.listTools(undefined,options);
   options.signal?.throwIfAborted();
   return {connection,catalog,launch};
  }catch(error){await connection.close();throw error;}
 };
 const command=nativeCommand(config);
 const first=await read(command?{...config,command}:config);
 if(!command||config.args?.length!==1||!packed(first.catalog.tools))return first;
 await first.connection.close();
 if(nativeCommand(first.launch)!==command)throw Error('computer_driver_changed');
 return read({...first.launch,args:['mcp','--legacy-mcp']});
}
