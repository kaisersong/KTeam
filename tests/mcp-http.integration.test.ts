import assert from 'node:assert/strict';
import {once} from 'node:events';
import {mkdirSync,rmSync} from 'node:fs';
import {createServer} from 'node:http';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {test} from 'node:test';
import {sharedRuntime} from '../src/runtime/native.js';
import {createHarness} from '../src/runtime/harness.js';
import {IntegrationSettings,readHarnessIntegrations} from '../src/service/integration-settings.js';
import {resetMcpAuthRejections} from '../src/service/mcp-auth-state.js';
import {privateTempDir} from './helpers/private-temp.js';

test('真实 MCP HTTP 调用按原连接隔离迟到回执，拒绝、会话失效和丢失写回执各自处理',async t=>{
 const root=privateTempDir(join(tmpdir(),'kt-mcp-http-')),cwd=join(root,'work');
 mkdirSync(cwd);
 const env={KTEAM_RUNTIME_ENTRY:resolve('build/shared/kteam-runtime.mjs'),
  KTEAM_MODEL_CONFIG_DIR:join(root,'settings'),KTEAM_DISABLE_GLOBAL_PLUGINS:'1'};
 const before=Object.keys(env).map(k=>[k,process.env[k]] as const);
 Object.assign(process.env,env);
 resetMcpAuthRejections();
 const releases=new Map<string,()=>void>();
 const calls:string[]=[];
 const pending=new Map<string,()=>void>();
 const server=createServer(async(req,res)=>{
  if(req.method!=='POST'){res.writeHead(405).end();return;}
  let body='';for await(const chunk of req)body+=chunk;
  const {id,method,params}=JSON.parse(body);
  if(id===undefined){res.writeHead(202).end();return;}
  const reply=(result:unknown)=>res.writeHead(200,{'Content-Type':'application/json','Mcp-Session-Id':'isolated'})
   .end(JSON.stringify({jsonrpc:'2.0',id,result}));
  const fail=(status:number,message:string)=>res.writeHead(status,{'Content-Type':'text/plain'}).end(message);
  if(method==='initialize')reply({protocolVersion:'2025-03-26',serverInfo:{name:'box',version:'1'},capabilities:{tools:{}}});
  else if(method==='tools/list'){
   if(req.url==='/catalog-denied')fail(401,'Unauthorized');
   else reply({tools:[{name:'save',description:'保存',inputSchema:{type:'object',properties:{mode:{type:'string'}}}}]});
  }else if(method==='tools/call'){
   const mode=params.arguments.mode;
   calls.push(mode);
   if(pending.has(mode)){
    const wait=new Promise<void>(resolve=>releases.set(mode,resolve));
    pending.get(mode)!();
    await wait;
   }
   if(mode==='expired')fail(401,'MCP session expired (mcp-session-id)');
   else if(mode==='deny'||mode==='late-deny')fail(401,'authorization timeout');
   else if(mode==='forbidden')fail(403,'upstream HTTP 401 timeout');
   else if(mode==='broken')fail(502,'upstream HTTP 401');
   else if(mode==='rpc')res.writeHead(200,{'Content-Type':'application/json'}).end(JSON.stringify({
    jsonrpc:'2.0',id,error:{code:-32602,message:'HTTP 401 in field title'},
   }));
   else if(mode==='business')reply({isError:true,content:[{type:'text',text:'HTTP 401 in business data'}]});
   else reply({content:[{type:'text',text:'saved'}]});
  }else fail(404,'unsupported');
 });
 const contexts:{dispose:()=>Promise<void>}[]=[];
 let owner:Awaited<ReturnType<NonNullable<Awaited<ReturnType<typeof createHarness>>['prepare']>>>|undefined;
 t.after(async()=>{
  for(const release of releases.values())release();
  await owner?.close();
  for(const context of contexts)await context.dispose();
  server.closeAllConnections();server.close();
  resetMcpAuthRejections();
  for(const [name,value] of before)if(value===undefined)delete process.env[name];else process.env[name]=value;
  rmSync(root,{force:true,recursive:true});
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const address=server.address();assert.ok(address&&typeof address==='object');
 const core=await sharedRuntime(),settings=new IntegrationSettings();
 let serverId:string|undefined;
 const edit=async(path:string)=>{
  const saved=await settings.save({section:'mcp',id:serverId,expectedRevision:(await settings.view()).revision,
   value:{name:'box',type:'http',url:'http://127.0.0.1:'+address.port+'/'+path,enabled:true}});
  serverId=Object.keys(saved.settings.mcp)[0]!;
  assert.deepEqual(saved.mcpAuthRejections,{});
 };
 const state=async()=>(await settings.view()).mcpAuthRejections[serverId!];
 const open=async()=>{
  const {integrations,onMcpAuthStateChanged}=await readHarnessIntegrations();
  const ctx=await core.createPlatformRuntimeContext({cwd,builtinCommands:[],kteamDisableLsp:true,teamService:{},
   stateRootDir:join(root,'platform-'+contexts.length),kteamMcpServers:{box:integrations.mcp[serverId!]},onMcpAuthStateChanged});
  contexts.push(ctx);
  await ctx.mcpReady;
  return ctx.mcpTools.find((tool:any)=>tool.definition.name==='mcp__box__save');
 };
 await edit('original');
 const old=await open();assert.ok(old);
 const defer=async(mode:string)=>{
  const started=new Promise<void>(done=>pending.set(mode,done));
  const result=old.execute({mode}).catch((error:Error)=>error);
  await Promise.race([started,result.then(()=>assert.fail('call did not reach endpoint'))]);
  return ()=>{releases.get(mode)!();return result;};
 };
 const success=await defer('late-success'),failure=await defer('late-deny');
 await edit('replacement');
 const current=await open();assert.ok(current);
 const denied=async(mode:string,status:number,reason?:string)=>{
  const error=await current.execute({mode}).then(()=>assert.fail('expected rejection'),(e:Error)=>e);
  assert.equal(error.status,status);
  assert.equal(core.classifyPostDispatchUncertainError(error),reason);
  return error;
 };
 await denied('forbidden',403);
 await denied('expired',401);
 await denied('broken',502,'transport_disconnect');
 assert.match(await current.execute({mode:'business'}),/HTTP 401 in business data/);
 await assert.rejects(current.execute({mode:'rpc'}),(error:any)=>error.code!=='MCP_AUTH_REJECTED'&&/HTTP 401/.test(error.message));
 assert.equal(await state(),undefined);
 assert.equal((await denied('deny',401)).code,'MCP_AUTH_REJECTED');
 const rejected=await state();assert.equal(rejected?.serverName,'box');
 assert.equal(await success(),'saved');
 assert.deepEqual(await state(),rejected);
 assert.equal(await current.execute({mode:'ok'}),'saved');
 assert.equal((await failure()).code,'MCP_AUTH_REJECTED');
 assert.equal(await state(),undefined);
 await edit('catalog-denied');
 assert.equal(await open(),undefined);
 assert.equal((await state())?.serverName,'box');
 await edit('harness');
 const harness=await createHarness({scope:{root:join(root,'host'),botId:'bot',roomId:'room',bindingRevision:1,fingerprint:'bound',profileRevision:1},
  workspace:cwd,signal:AbortSignal.timeout(30000),assertCurrent:async()=>{},onPrompt:async()=>true});
 owner=await harness.prepare!({getModelName:()=>'fixture'},'fixture','验收',[]);
 assert.match(await owner.registry.executeTool('mcp__box__save',{mode:'deny'}),/HTTP 401/);
 assert.equal((await state())?.serverName,'box');
 assert.match(await owner.registry.executeTool('mcp__box__save',{mode:'ok'}),/saved/);
 assert.equal(await state(),undefined);
 assert.deepEqual(calls,['late-success','late-deny','forbidden','expired','broken','business','rpc','deny','ok','deny','ok']);
});
