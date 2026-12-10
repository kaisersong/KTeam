#!/usr/bin/env node
import {localRequest} from './service/windows-transport.js';
import {ensurePrivateRoot,privateRead} from './service/config.js';
import {DatabaseSync} from 'node:sqlite';
import {randomBytes,createHash} from 'node:crypto';
import {mkdirSync,lstatSync,readFileSync,writeFileSync,existsSync,realpathSync,openSync,fsyncSync,closeSync,renameSync,readdirSync} from 'node:fs';
import {join,resolve,dirname} from 'node:path';
import {homedir} from 'node:os';
import {installWaitTool} from './agent-wait-tool.js';
import {KTeamError} from './errors.js';
import {setTimeout as delay} from 'node:timers/promises';
import {sessionAgentRenewAfter,WORKBUDDY_SESSION_AGENT,workBuddyWaitInstruction} from './session-agent-sources.js';
interface Connection{version:1;id:string;root:string;clientId:string;token:string;workspace:string;cursors:Record<string,number>}
function flags(values:string[]){const result:Record<string,string>={};for(let i=0;i<values.length;i+=2){const key=values[i],value=values[i+1];if(!key?.startsWith('--')||value===undefined||Object.hasOwn(result,key.slice(2)))throw new KTeamError('invalid_arguments');result[key.slice(2)]=value;}return result;}
function privateDirectory(path:string){ensurePrivateRoot(path);return realpathSync(path);}
function readConnection(path:string):Connection{let raw:string;try{raw=privateRead(path);}catch{throw new KTeamError('private_connection_required');}const v=JSON.parse(raw);if(v.version!==1||!/^invite-[a-f0-9]{32}$/.test(v.id)||!/^[a-f0-9]{64}$/.test(v.token)||typeof v.root!=='string'||typeof v.clientId!=='string')throw new KTeamError('agent_connection_invalid');return v;}
function save(path:string,value:Connection,initial=false){if(initial){const fd=openSync(path,'wx',0o600);try{writeFileSync(fd,JSON.stringify(value));fsyncSync(fd);}finally{closeSync(fd);}return;}const temp=path+'.'+randomBytes(8).toString('hex')+'.tmp',fd=openSync(temp,'wx',0o600);try{writeFileSync(fd,JSON.stringify(value));fsyncSync(fd);}finally{closeSync(fd);}renameSync(temp,path);}
function request(connection:Pick<Connection,'root'|'id'|'token'>,route:string,value?:unknown,authenticated=true,signal?:AbortSignal):Promise<any>{return new Promise((resolvePromise,reject)=>{const req=localRequest(connection.root,{path:'/v1/agent/'+route,agent:false,signal,method:value===undefined?'GET':'POST',headers:{'x-kteam-api-version':'1','x-kteam-schema-version':'1',...(authenticated?{authorization:'Agent '+connection.id+'.'+connection.token}:{}),...(value===undefined?{}:{'content-type':'application/json'})}},res=>{let size=0;const chunks:Buffer[]=[];res.on('data',chunk=>{size+=chunk.length;if(size>2*1024*1024){res.destroy();reject(new KTeamError('agent_response_too_large'));return;}chunks.push(chunk);});res.on('error',reject);res.on('end',()=>{try{const result=JSON.parse(Buffer.concat(chunks).toString('utf8'));if(!res.statusCode||res.statusCode>=400||result.ok===false)throw new KTeamError(String(result.code??'agent_request_failed'),res.statusCode);resolvePromise(result);}catch(error){reject(error);}});});req.setTimeout(15000,()=>req.destroy(new KTeamError(value===undefined?'agent_timeout':'agent_operation_unknown',503)));req.on('error',reject);if(value!==undefined)req.write(JSON.stringify(value));req.end();});}
function number(value:string|undefined,fallback:number,max:number){if(value===undefined)return fallback;if(!/^\d+$/.test(value)||!Number.isSafeInteger(Number(value))||Number(value)>max)throw new KTeamError('invalid_arguments');return Number(value);}
async function readWhileWaiting(connection: Connection, route: string, signal?: AbortSignal) {
  for (;;) {
    try {
      return await request(connection, route, undefined, true, signal);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (!['ECONNREFUSED', 'ECONNRESET', 'ENOENT', 'EPIPE', 'agent_timeout', 'host_closing'].includes(code ?? '')) throw error;
      await delay(2000, undefined, {signal});
    }
  }
}

async function waitForInboxApproval(connection: Connection, signal?: AbortSignal): Promise<string> {
  for (;;) {
    const session = await readWhileWaiting(connection, 'session', signal);
    if (session.connection?.id !== connection.id) throw new KTeamError('agent_connection_changed');
    if (session.connection.status === 'connected' && typeof session.connection.roomId === 'string') {
      return session.connection.roomId;
    }
    if (!['candidate', 'confirming'].includes(session.connection.status)) {
      throw new KTeamError('agent_approval_required', 403);
    }
    await delay(1000, undefined, {signal});
  }
}

// The host uses command completion to wake its original session. Only routing
// metadata belongs in that notification; listen still authorizes the body.
async function inboxPage(connection: Connection, roomId: string, after: number, wait: number, signal?: AbortSignal) {
  const query = new URLSearchParams({roomId, after: String(after), wait: String(wait), view:'readiness'});
  const page = await readWhileWaiting(connection, 'messages?' + query, signal);
  if (page.roomId !== roomId || page.connection?.id !== connection.id) throw new KTeamError('agent_connection_changed');
  return page;
}

function readyMessage(page: {roomId: string; requests: {answered: boolean; messageId: string; roomSequence: number}[]}) {
  const next = page.requests.find(item => !item.answered);
  if (next) return {status: 'message_ready', roomId: page.roomId, origin: next.messageId, after: next.roomSequence - 1};
}

async function waitForInbox(connection: Connection, roomId: string, after: number, signal?: AbortSignal) {
  let cursor = after;
  for (;;) {
    const page = await inboxPage(connection, roomId, cursor, 10, signal);
    if (page.paused) return {status: 'paused', roomId};
    const ready = readyMessage(page);
    if (ready) return ready;
    for (const item of page.messages) cursor = Math.max(cursor, item.roomSequence);
  }
}

async function waitForJoinedInbox(connection: Connection, directRoom: string, cursors: Map<string, number>, signal?: AbortSignal) {
  let groupRooms: string[] = [];
  let refreshAt = 0;
  for (;;) {
    if (Date.now() >= refreshAt) {
      const result = await readWhileWaiting(connection, 'rooms', signal);
      groupRooms = result.rooms.filter((room: {kind: string}) => room.kind === 'group').map((room: {roomId: string}) => room.roomId);
      refreshAt = Date.now() + 15000;
    }
    let active = false;
    for (const roomId of [directRoom, ...groupRooms]) {
      const after = cursors.get(roomId) ?? 0;
      let page;
      try {
        page = await inboxPage(connection, roomId, after, 0, signal);
      } catch (error) {
        // Membership may have changed since the authorized room list was read.
        if (roomId === directRoom || !(error instanceof KTeamError)
          || !['agent_room_forbidden', 'conversation_identity_changed'].includes(error.code)) throw error;
        continue;
      }
      if (page.paused) continue;
      active = true;
      const ready = readyMessage(page);
      if (ready) return ready;
      let cursor = after;
      for (const item of page.messages) cursor = Math.max(cursor, item.roomSequence);
      cursors.set(roomId, cursor);
    }
    if (!active) return {status: 'paused', roomId: directRoom};
    await delay(1500, undefined, {signal});
  }
}
const inviteLocator=/^invite-[a-f0-9]{32}$/;
const stateDirectory=()=>resolve(process.env.KTEAM_AGENT_STATE_DIR??join(homedir(),'.kteam','agent-connections'));
function reportConnection(result:any,path:string){
 const entryDirectory=dirname(process.argv[1]??'');
 const packagedSkill=resolve(entryDirectory,'../../skills/kteam-collaboration/SKILL.md');
 const skill=process.env.KTEAM_AGENT_SKILL??(existsSync(packagedSkill)?packagedSkill:
  resolve(entryDirectory,'../../desktop/skills/kteam-collaboration/SKILL.md'));
 const approval=result.connection.status==='connected'?'接入已确认。':'先把确认码告诉用户。';
 const renewAfter=sessionAgentRenewAfter(result.connection.driver);
 const waitLimit=renewAfter?` --renew-after ${renewAfter}`:'';
 const renewal=renewAfter?`给 reply-and-wait 加${waitLimit}；收到 renew_wait 后，重新启动 wait-next。`:'';
 const waitTool=result.connection.driver===WORKBUDDY_SESSION_AGENT?workBuddyWaitInstruction:'后台结果无法唤醒原会话时，在当前回合等待工具结果。';
 const instruction=approval+'按 skillFile 在当前原会话启动 agent wait-next --connection CONNECTION_FILE --scope joined'+waitLimit+'。将 CONNECTION_FILE 换成 connectionFile。它会在确认后等待单聊或已加入群的消息。'+waitTool+'收到 message_ready 后按事件的 roomId 读消息，再用 reply-and-wait --scope joined 回传并继续接收。'+renewal;
 process.stdout.write(JSON.stringify({...result,connectionFile:path,skillFile:skill,instruction},null,2)+'\n');
}
function previousConnection(options:Record<string,string>){
 if(Object.keys(options).some(k=>!['invite','client-id','root'].includes(k))||
    !inviteLocator.test(options.invite??'')||!/^[a-zA-Z0-9_-]{16,100}$/.test(options['client-id']??''))
  throw new KTeamError('agent_claim_invalid');
 const root=realpathSync(resolve(options.root??join(homedir(),'.kteam')));
 const directory=stateDirectory();
 if(!existsSync(directory))throw new KTeamError('private_connection_required');
 const prefix=options.invite+'-';
 const matching=readdirSync(directory).filter(name=>name.startsWith(prefix)&&/^[a-f0-9]{16}\.json$/.test(name.slice(prefix.length)))
  .flatMap(name=>{
   const path=join(directory,name);
   try{
    const connection=readConnection(path);
    return connection.root===root&&connection.id===options.invite&&connection.clientId===options['client-id']?[{path,connection}]:[];
   }catch{return [];}
  });
 if(matching.length!==1)throw new KTeamError('private_connection_required');
 return matching[0]!;
}
async function submitReply(connection:Connection,options:Record<string,string>){
 if(!options.room||!options.origin||!!options.text===!!options['text-file'])throw new KTeamError('invalid_arguments');
 const body=options.text??readFileSync(resolve(options['text-file']!),'utf8');
 return request(connection,'reply',{roomId:options.room,originId:options.origin,text:body});
}
// One joined-inbox waiter per private connection, including across CLI processes.
// The OS releases the SQLite lock if the host terminates its background tool.
function lockJoinedWait(connection:Connection){
 const directory=privateDirectory(stateDirectory());
 const db=new DatabaseSync(join(directory,connection.id+'-wait.sqlite'));
 try{db.exec('BEGIN IMMEDIATE');return db;}
 catch(error){
  db.close();
  if((error as {errcode?:number}).errcode===5)return undefined;
  throw error;
 }
}
export async function agentMain(argv=process.argv.slice(2)){
 const args=argv[0]==='agent'?argv.slice(1):argv,[command='help',...rest]=args,options=flags(rest);if(command==='help'||command==='--help'){process.stdout.write('KTeam original-session connector\nagent connect --invite LOCATOR [--root DIRECTORY]\nagent resume --invite LOCATOR --client-id ID [--root DIRECTORY]\nagent await-approval | status | rooms | listen | reply | wait-next | reply-and-wait | disconnect --connection PRIVATE_FILE\nenable-wait-tool --connection PRIVATE_FILE --session BUILD_SESSION_ID\nwait-next: [--room ROOM_ID] [--after SEQUENCE] until a request or pause; omit --room to wait for approval and use the direct chat\nreply-and-wait: reply arguments plus optional --after SEQUENCE\nBoth wait commands accept --scope joined to wait in the direct chat and joined groups, and --renew-after SECONDS (1..3600) to return a renew_wait event before the host cuts off the tool.\nlisten: [--room ROOM_ID] [--after SEQUENCE] [--wait 0..10]\nreply: --room ROOM_ID --origin MESSAGE_ID (--text ANSWER | --text-file FILE)\n');return;}
 let path:string,connection:Connection;
 if(command==='connect'){
  if(Object.keys(options).some(k=>!['invite','root','connection'].includes(k))||!inviteLocator.test(options.invite??''))throw new KTeamError('agent_invite_invalid');const root=privateDirectory(resolve(options.root??join(homedir(),'.kteam'))),directory=privateDirectory(stateDirectory());path=options.connection?resolve(options.connection):join(directory,options.invite+'-'+randomBytes(8).toString('hex')+'.json');
  if(options.connection){connection=readConnection(path);if(connection.root!==root||connection.id!==options.invite)throw new KTeamError('agent_connection_root_mismatch');}else{connection={version:1,id:options.invite!,root,clientId:randomBytes(16).toString('hex'),token:randomBytes(32).toString('hex'),workspace:realpathSync(process.cwd()),cursors:{}};save(path,connection,true);}
  let result:any;try{result=await request(connection,'claim',{inviteId:connection.id,clientId:connection.clientId,token:connection.token,workspace:connection.workspace},false);}catch(error){process.stderr.write(JSON.stringify({connectionFile:path,resume:'Use agent connect with this --connection file and the same --invite locator; do not generate another credential.'})+'\n');throw error;}
  reportConnection(result,path);return;
 }
 if(command==='resume'){
  const existing=previousConnection(options);
  const result=await request(existing.connection,'session');
  if(result.connection.status!=='connected')throw new KTeamError('agent_approval_required',403);
  reportConnection(result,existing.path);return;
 }
 if(!options.connection)throw new KTeamError('private_connection_required');path=resolve(options.connection);connection=readConnection(path);
 if(command==='await-approval'){
  if(Object.keys(options).some(name=>!['connection','wait'].includes(name)))throw new KTeamError('invalid_arguments');
  const deadline=Date.now()+number(options.wait,60,120)*1000;
  for(;;){
   const result=await request(connection,'session');
   if(result.connection.status==='connected'||Date.now()>=deadline){reportConnection(result,path);return;}
   if(!['candidate','confirming'].includes(result.connection.status))throw new KTeamError('agent_approval_required',403);
   await delay(1000);
  }
 }
 if(command==='enable-wait-tool'){
  if(Object.keys(options).some(key=>!['session','connection'].includes(key)))throw new KTeamError('invalid_arguments');
  const {connection:approved}=await request(connection,'session');
  process.stdout.write(JSON.stringify(installWaitTool(approved,path,options.session??'',process.argv[1]!))+'\n');
  return;
 }
 if(command==='status'){process.stdout.write(JSON.stringify(await request(connection,'session'),null,2)+'\n');return;}
 if(command==='rooms'){process.stdout.write(JSON.stringify(await request(connection,'rooms'),null,2)+'\n');return;}
 if(command==='disconnect'){process.stdout.write(JSON.stringify(await request(connection,'disconnect',{}),null,2)+'\n');return;}
 if(command==='wait-next'||command==='reply-and-wait'){
  const replying=command==='reply-and-wait';
  const waitOptions=['room','connection','after','renew-after','scope'];
  const allowed=replying?[...waitOptions,'origin','text','text-file']:waitOptions;
  if(Object.keys(options).some(k=>!allowed.includes(k))||(replying&&!options.room))throw new KTeamError('invalid_arguments');
  const explicitAfter=options.after===undefined?undefined:number(options.after,0,Number.MAX_SAFE_INTEGER);
  const joined=options.scope==='joined';
  if(options.scope!==undefined&&(!joined||(!replying&&(options.room!==undefined||explicitAfter!==undefined))))throw new KTeamError('invalid_arguments');
  const renewAfter=number(options['renew-after'],0,3600);
  if(options['renew-after']!==undefined&&renewAfter===0)throw new KTeamError('invalid_arguments');
  if(replying)await submitReply(connection,options);
  const lock=joined?lockJoinedWait(connection):undefined;
  if(joined&&!lock){
   process.stdout.write(JSON.stringify({status:'waiting_elsewhere'})+'\n');
   return;
  }
  const signal=renewAfter?AbortSignal.timeout(renewAfter*1000):undefined;
  try {
   const roomId=joined||options.room===undefined?await waitForInboxApproval(connection,signal):options.room;
   const cursors=new Map(Object.entries(connection.cursors));
   if(explicitAfter!==undefined)cursors.set(options.room??roomId,explicitAfter);
   const result=joined?await waitForJoinedInbox(connection,roomId,cursors,signal)
    :await waitForInbox(connection,roomId,cursors.get(roomId)??0,signal);
   process.stdout.write(JSON.stringify(result)+'\n');
  } catch(error) {
   if(!signal?.aborted||(error as NodeJS.ErrnoException).code!=='ABORT_ERR')throw error;
   process.stdout.write(JSON.stringify({status:'renew_wait'})+'\n');
  } finally {lock?.close();}
  return;
 }
 if(command==='listen'){
  const session=await request(connection,'session');if(session.connection.status!=='connected'){process.stdout.write(JSON.stringify({...session,instruction:'等待KTeam确认此会话，尚未获得消息访问。'},null,2)+'\n');return;}const roomId=options.room??session.connection.roomId,after=number(options.after,connection.cursors[roomId]??0,Number.MAX_SAFE_INTEGER),wait=number(options.wait,10,10),result=await request(connection,'messages?roomId='+encodeURIComponent(roomId)+'&after='+after+'&wait='+wait);
  const pending=result.requests.filter((r:any)=>!r.answered),cursor=result.paused?after:pending.length?Math.min(...pending.map((r:any)=>r.roomSequence))-1:Math.max(after,...result.messages.map((m:any)=>m.roomSequence));connection.cursors[roomId]=Math.max(after,cursor);save(path,connection);process.stdout.write(JSON.stringify(result,null,2)+'\n');return;
 }
 if(command==='reply'){process.stdout.write(JSON.stringify(await submitReply(connection,options),null,2)+'\n');return;}
 throw new KTeamError('unknown_command');
}
void agentMain().catch(error=>{const code=error instanceof KTeamError?error.code:(error as NodeJS.ErrnoException).code??'agent_operation_failed';process.stderr.write(JSON.stringify({ok:false,code})+'\n');process.exitCode=1;});
