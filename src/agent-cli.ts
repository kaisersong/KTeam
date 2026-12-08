#!/usr/bin/env node
import {localRequest} from './service/windows-transport.js';
import {ensurePrivateRoot,privateRead} from './service/config.js';
import http from 'node:http';
import {randomBytes,createHash} from 'node:crypto';
import {mkdirSync,lstatSync,readFileSync,writeFileSync,existsSync,realpathSync,openSync,fsyncSync,closeSync,renameSync} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {homedir} from 'node:os';
import {KTeamError} from './errors.js';
interface Connection{version:1;id:string;root:string;clientId:string;token:string;workspace:string;cursors:Record<string,number>}
function flags(values:string[]){const result:Record<string,string>={};for(let i=0;i<values.length;i+=2){const key=values[i],value=values[i+1];if(!key?.startsWith('--')||value===undefined||Object.hasOwn(result,key.slice(2)))throw new KTeamError('invalid_arguments');result[key.slice(2)]=value;}return result;}
function privateDirectory(path:string){ensurePrivateRoot(path);return realpathSync(path);}
function readConnection(path:string):Connection{let raw:string;try{raw=privateRead(path);}catch{throw new KTeamError('private_connection_required');}const v=JSON.parse(raw);if(v.version!==1||!/^invite-[a-f0-9]{32}$/.test(v.id)||!/^[a-f0-9]{64}$/.test(v.token)||typeof v.root!=='string'||typeof v.clientId!=='string')throw new KTeamError('agent_connection_invalid');return v;}
function save(path:string,value:Connection,initial=false){if(initial){const fd=openSync(path,'wx',0o600);try{writeFileSync(fd,JSON.stringify(value));fsyncSync(fd);}finally{closeSync(fd);}return;}const temp=path+'.'+randomBytes(8).toString('hex')+'.tmp',fd=openSync(temp,'wx',0o600);try{writeFileSync(fd,JSON.stringify(value));fsyncSync(fd);}finally{closeSync(fd);}renameSync(temp,path);}
function request(connection:Pick<Connection,'root'|'id'|'token'>,route:string,value?:unknown,authenticated=true):Promise<any>{return new Promise((resolvePromise,reject)=>{const req=localRequest(connection.root,{path:'/v1/agent/'+route,agent:false,method:value===undefined?'GET':'POST',headers:{'x-kteam-api-version':'1','x-kteam-schema-version':'1',...(authenticated?{authorization:'Agent '+connection.id+'.'+connection.token}:{}),...(value===undefined?{}:{'content-type':'application/json'})}},res=>{let size=0;const chunks:Buffer[]=[];res.on('data',chunk=>{size+=chunk.length;if(size>2*1024*1024){res.destroy();reject(new KTeamError('agent_response_too_large'));return;}chunks.push(chunk);});res.on('error',reject);res.on('end',()=>{try{const result=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(!res.statusCode||res.statusCode>=400||result.ok===false)throw new KTeamError(String(result.code??'agent_request_failed'),res.statusCode);resolvePromise(result);}catch(error){reject(error);}});});req.setTimeout(15000,()=>req.destroy(new KTeamError(value===undefined?'agent_timeout':'agent_operation_unknown',503)));req.on('error',reject);if(value!==undefined)req.write(JSON.stringify(value));req.end();});}
function number(value:string|undefined,fallback:number,max:number){if(value===undefined)return fallback;if(!/^\d+$/.test(value)||!Number.isSafeInteger(Number(value))||Number(value)>max)throw new KTeamError('invalid_arguments');return Number(value);}
export async function agentMain(argv=process.argv.slice(2)){
 const args=argv[0]==='agent'?argv.slice(1):argv,[command='help',...rest]=args,options=flags(rest);if(command==='help'||command==='--help'){process.stdout.write('KTeam original-session connector\nagent connect --invite LOCATOR [--root DIRECTORY]\nagent status | rooms | listen | reply | disconnect --connection PRIVATE_FILE\nlisten: [--room ROOM_ID] [--after SEQUENCE] [--wait 0..10]\nreply: --room ROOM_ID --origin MESSAGE_ID (--text ANSWER | --text-file FILE)\n');return;}
 let path:string,connection:Connection;
 if(command==='connect'){
  if(Object.keys(options).some(k=>!['invite','root','connection'].includes(k))||!/^invite-[a-f0-9]{32}$/.test(options.invite??''))throw new KTeamError('agent_invite_invalid');const root=privateDirectory(resolve(options.root??join(homedir(),'.kteam'))),directory=privateDirectory(resolve(process.env.KTEAM_AGENT_STATE_DIR??join(homedir(),'.kteam','agent-connections')));path=options.connection?resolve(options.connection):join(directory,options.invite+'-'+randomBytes(8).toString('hex')+'.json');
  if(options.connection){connection=readConnection(path);if(connection.root!==root||connection.id!==options.invite)throw new KTeamError('agent_connection_root_mismatch');}else{connection={version:1,id:options.invite!,root,clientId:randomBytes(16).toString('hex'),token:randomBytes(32).toString('hex'),workspace:realpathSync(process.cwd()),cursors:{}};save(path,connection,true);}
  let result:any;try{result=await request(connection,'claim',{inviteId:connection.id,clientId:connection.clientId,token:connection.token,workspace:connection.workspace},false);}catch(error){process.stderr.write(JSON.stringify({connectionFile:path,resume:'Use agent connect with this --connection file and the same --invite locator; do not generate another credential.'})+'\n');throw error;}
  const entryDirectory=dirname(process.argv[1]??'');
  const packagedSkill=resolve(entryDirectory,'../../skills/kteam-collaboration/SKILL.md');
  const skill=process.env.KTEAM_AGENT_SKILL??(existsSync(packagedSkill)?packagedSkill:
   resolve(entryDirectory,'../../desktop/skills/kteam-collaboration/SKILL.md'));
  process.stdout.write(JSON.stringify({...result,connectionFile:path,skillFile:skill,instruction:'请在KTeam核对确认码并确认接入；阅读随包Skill，然后使用agent listen/reply在当前Agent会话持续协作。连接文件含私有令牌，不要打印或发送。'},null,2)+'\n');return;
 }
 if(!options.connection)throw new KTeamError('private_connection_required');path=resolve(options.connection);connection=readConnection(path);
 if(command==='status'){process.stdout.write(JSON.stringify(await request(connection,'session'),null,2)+'\n');return;}
 if(command==='rooms'){process.stdout.write(JSON.stringify(await request(connection,'rooms'),null,2)+'\n');return;}
 if(command==='disconnect'){process.stdout.write(JSON.stringify(await request(connection,'disconnect',{}),null,2)+'\n');return;}
 if(command==='listen'){
  const session=await request(connection,'session');if(session.connection.status!=='connected'){process.stdout.write(JSON.stringify({...session,instruction:'等待KTeam确认此会话，尚未获得消息访问。'},null,2)+'\n');return;}const roomId=options.room??session.connection.roomId,after=number(options.after,connection.cursors[roomId]??0,Number.MAX_SAFE_INTEGER),wait=number(options.wait,10,10),result=await request(connection,'messages?roomId='+encodeURIComponent(roomId)+'&after='+after+'&wait='+wait);
  const pending=result.requests.filter((r:any)=>!r.answered),cursor=result.paused?after:pending.length?Math.min(...pending.map((r:any)=>r.roomSequence))-1:Math.max(after,...result.messages.map((m:any)=>m.roomSequence));connection.cursors[roomId]=Math.max(after,cursor);save(path,connection);process.stdout.write(JSON.stringify(result,null,2)+'\n');return;
 }
 if(command==='reply'){if(!options.room||!options.origin||!!options.text===!!options['text-file'])throw new KTeamError('invalid_arguments');const body=options.text??readFileSync(resolve(options['text-file']!),'utf8');process.stdout.write(JSON.stringify(await request(connection,'reply',{roomId:options.room,originId:options.origin,text:body}),null,2)+'\n');return;}
 throw new KTeamError('unknown_command');
}
void agentMain().catch(error=>{const code=error instanceof KTeamError?error.code:(error as NodeJS.ErrnoException).code??'agent_operation_failed';process.stderr.write(JSON.stringify({ok:false,code})+'\n');process.exitCode=1;});
