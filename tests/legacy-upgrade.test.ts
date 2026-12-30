import {assertPrivateMode} from './helpers/private-temp.js';
import {privateTempDir as mkdtempSync} from './helpers/private-temp.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdirSync,realpathSync,rmSync,writeFileSync,readFileSync,readdirSync,existsSync} from 'node:fs';
import {join,sep} from 'node:path';
import {tmpdir} from 'node:os';
import {createServer,type Server} from 'node:http';
import {initStandalone,readServicePlan,ownServicesReady,ensureManagedServices} from '../src/runtime/managed-services.js';
import {KTeamError} from '../src/errors.js';
import {initConfig,loadConfig,upstreamOptions} from '../src/service/config.js';
import {TeamStore} from '../src/service/team-store.js';
import {projectMessage} from '../src/service/conversation-pages.js';
import {readServiceEndpoints} from '../src/service/service-endpoints.js';

const temp=()=>realpathSync(mkdtempSync(join(tmpdir(),'kteam-upgrade-')));
const write=(file:string,value:unknown)=>writeFileSync(file,typeof value==='string'?value:JSON.stringify(value),{mode:0o600});
const LEGACY_KEY='xiaokActivityConfig';
const token=(c:string)=>c.repeat(43);

/** The exact shape a 0.2 install left on disk (values are fake): services shared on fixed ports, a plan whose
 * working directories live in another app's data dir, connection tokens in services/shared-connection.json,
 * and no KTeam-owned broker/kswarm credential files. */
function legacyInstall(withLegacyKey:boolean){
 const box=temp(),root=join(box,'kteam'),other=join(box,'other-app','services','intent-broker'),otherKswarm=join(box,'other-app','services','kswarm');
 for(const dir of [root,join(root,'services')])mkdirSync(dir,{mode:0o700});
 mkdirSync(other,{recursive:true});mkdirSync(otherKswarm,{recursive:true});write(join(other,'marker'),'other app data');
 const plan={version:1,broker:{cwd:other,env:{PORT:'4318',INTENT_BROKER_DESKTOP_TOKEN:token('b')}},kswarm:{cwd:otherKswarm,env:{KSWARM_PORT:'4400',KSWARM_DESKTOP_MUTATION_TOKEN:token('k')}}};
 const config:Record<string,unknown>={version:1,brokerUrl:'http://127.0.0.1:4318',kswarmUrl:'http://127.0.0.1:4400',managedServiceConfig:join(root,'services','config.json')};
 if(withLegacyKey)config[LEGACY_KEY]=join(box,'never-read.json');
 write(join(root,'config.json'),config);write(join(root,'services','config.json'),plan);
 write(join(root,'services','shared-connection.json'),{kswarm:{url:'http://127.0.0.1:4400',mutationToken:token('m'),brokerUrl:'http://127.0.0.1:4318',roomToken:token('r')}});
 write(join(root,'service-endpoints.json'),{broker:4318,kswarm:4400});write(join(root,'kteam-main.token'),token('c'));
 return {box,root,other};
}

for(const withLegacyKey of [true,false])test(`a 0.2 shared-service install ${withLegacyKey?'with':'without'} the legacy key is archived and replaced by KTeam-owned services`,async()=>{
 const {box,root,other}=legacyInstall(withLegacyKey);
 try{
  const before=Object.fromEntries(['config.json','services/config.json','services/shared-connection.json','service-endpoints.json'].map(f=>[f,readFileSync(join(root,f),'utf8')]));
  const client=readFileSync(join(root,'kteam-main.token'),'utf8');
  await initStandalone(root);
  // New config: KTeam's own credential files and plan, inside KTeam's data dir, on fresh ports.
  const config=loadConfig(root),options=upstreamOptions(config);
  assert.equal(config.brokerTokenFile,join(root,'services','broker.token'));assert.equal(config.kswarmTokenFile,join(root,'services','kswarm.token'));
  assert.equal(config.managedServiceConfig,join(root,'services','config.json'));
  assert.ok((options.brokerToken??'').length>=32&&(options.kswarmToken??'').length>=32,'broker and kswarm credentials exist, so requests no longer fail with *_credential_required');
  assert.notEqual(options.brokerToken,token('b'));assert.notEqual(options.kswarmToken,token('k'));
  if(process.platform!=='win32'){assert.notEqual(config.brokerUrl,'http://127.0.0.1:4318');assert.notEqual(config.kswarmUrl,'http://127.0.0.1:4400');}
  const plan=readServicePlan(config.managedServiceConfig!);
  for(const cwd of [plan.broker.cwd,plan.kswarm.cwd])assert.ok(cwd.startsWith(join(root,'services')+sep),cwd);
  assert.deepEqual(readServiceEndpoints(root),process.platform==='win32'?undefined:{broker:Number(new URL(config.brokerUrl).port),kswarm:Number(new URL(config.kswarmUrl).port)});
  assert.equal(existsSync(join(root,'services','shared-connection.json')),false);
  // The old files are kept byte-for-byte in backups/, private.
  const archives=readdirSync(join(root,'backups')).filter(name=>name.startsWith('legacy-0.2-shared-'));assert.equal(archives.length,1);
  const archive=join(root,'backups',archives[0]!);
  assert.equal(readFileSync(join(archive,'config.json'),'utf8'),before['config.json']);
  assert.equal(readFileSync(join(archive,'services-config.json'),'utf8'),before['services/config.json']);
  assert.equal(readFileSync(join(archive,'services-shared-connection.json'),'utf8'),before['services/shared-connection.json']);
  assert.equal(readFileSync(join(archive,'service-endpoints.json'),'utf8'),before['service-endpoints.json']);
  assertPrivateMode(archive,0o700);
  // Nothing outside KTeam's data dir is touched; the client credential is kept.
  assert.equal(readFileSync(join(other,'marker'),'utf8'),'other app data');assert.deepEqual(readdirSync(other),['marker']);
  assert.equal(readFileSync(join(root,'kteam-main.token'),'utf8'),client);
  // A second start keeps the new setup as is.
  await initStandalone(root);assert.deepEqual(loadConfig(root),config);assert.equal(upstreamOptions(loadConfig(root)).brokerToken,options.brokerToken);
  assert.equal(readdirSync(join(root,'backups')).filter(name=>name.startsWith('legacy-0.2-shared-')).length,1);
 }finally{rmSync(box,{recursive:true,force:true});}
});

test('current standalone and explicitly external configs are never archived',async()=>{
 const box=temp();
 try{
  const owned=join(box,'owned');await initStandalone(owned);const config=readFileSync(join(owned,'config.json'),'utf8');
  await initStandalone(owned);assert.equal(readFileSync(join(owned,'config.json'),'utf8'),config);assert.equal(existsSync(join(owned,'backups')),false);
  const external=join(box,'external');initConfig(external,{version:1,brokerUrl:'http://127.0.0.1:41001',kswarmUrl:'http://127.0.0.1:41002'});
  const externalConfig=readFileSync(join(external,'config.json'),'utf8');await initStandalone(external);
  assert.equal(readFileSync(join(external,'config.json'),'utf8'),externalConfig);assert.equal(existsSync(join(external,'backups')),false);
 }finally{rmSync(box,{recursive:true,force:true});}
});

const PROTOCOL={ok:true,protocols:{room_workspace_v1:{contextVersion:1,resultVersion:1,releaseVersion:1}},capabilities:['external-agent-messages','message-revision-cas','conversation-context','bot-private-messages']};
/** Stand-in for another app's broker+kswarm on the shared ports: protocol-compatible, but it only accepts its own tokens. */
async function foreignServices(accept:{broker:string;kswarm:string}){
 const listen=(handler:Parameters<typeof createServer>[1])=>new Promise<{server:Server;url:string}>(done=>{const server=createServer(handler);server.listen(0,'127.0.0.1',()=>done({server,url:'http://127.0.0.1:'+(server.address() as {port:number}).port}));});
 const broker=await listen((req,res)=>{const ok=req.headers['x-intent-broker-room-token']===accept.broker;res.writeHead(ok?200:401,{'content-type':'application/json'});res.end(JSON.stringify(ok?PROTOCOL:{error:'room_authentication_required'}));});
 const kswarm=await listen((req,res)=>{const path=new URL(req.url??'/','http://x').pathname;
  if(path==='/health'){res.writeHead(200,{'content-type':'application/json'});res.end(JSON.stringify(PROTOCOL));return;}
  const ok=req.headers['x-kswarm-mutation-token']===accept.kswarm;res.writeHead(ok?404:401,{'content-type':'application/json'});res.end(JSON.stringify({ok:false,error:ok?'project_not_found':'mutation_credential_required'}));});
 return {broker,kswarm,close:()=>Promise.all([broker,kswarm].map(({server})=>new Promise(done=>server.close(done))))};
}

test('services on KTeam ports count as KTeam-owned only when they accept KTeam credentials (including KSwarm, whose /health is public)',async()=>{
 const other={broker:token('x'),kswarm:token('y')},services=await foreignServices(other);
 try{
  const mine={brokerUrl:services.broker.url,kswarmUrl:services.kswarm.url,brokerToken:token('b'),kswarmToken:token('k')};
  assert.equal(await ownServicesReady(mine),false,'another app\'s services are never treated as KTeam\'s');
  assert.equal(await ownServicesReady({...mine,brokerToken:other.broker}),false,'a public KSwarm /health alone is not proof of ownership');
  assert.equal(await ownServicesReady({...mine,brokerToken:other.broker,kswarmToken:other.kswarm}),true,'services that accept the configured credentials are used');
  // With a managed plan but nothing of KTeam's own to start, KTeam refuses instead of connecting to the foreign services.
  const root=temp();const previous=process.env.KTEAM_SERVICE_OWNER_ENTRY;process.env.KTEAM_SERVICE_OWNER_ENTRY=join(root,'missing.cjs');
  try{await assert.rejects(ensureManagedServices({version:1,brokerUrl:mine.brokerUrl,kswarmUrl:mine.kswarmUrl,managedServiceConfig:join(root,'plan.json')},mine,root),(e:unknown)=>e instanceof KTeamError&&e.code==='managed_services_bundle_missing');}
  finally{if(previous===undefined)delete process.env.KTEAM_SERVICE_OWNER_ENTRY;else process.env.KTEAM_SERVICE_OWNER_ENTRY=previous;rmSync(root,{recursive:true,force:true});}
 }finally{await services.close();}
});

test('upgrading a 0.2 shared config while another app\'s services hold the old ports gives KTeam its own ports, never the occupied ones',async()=>{
 const services=await foreignServices({broker:token('x'),kswarm:token('y')}),{box,root}=legacyInstall(true);
 try{
  const legacy=JSON.parse(readFileSync(join(root,'config.json'),'utf8'));legacy.brokerUrl=services.broker.url;legacy.kswarmUrl=services.kswarm.url;write(join(root,'config.json'),legacy);
  await initStandalone(root);
  const config=loadConfig(root),options=upstreamOptions(config);
  assert.notEqual(config.brokerUrl,services.broker.url);assert.notEqual(config.kswarmUrl,services.kswarm.url);
  assert.equal(await ownServicesReady({...options,brokerUrl:services.broker.url,kswarmUrl:services.kswarm.url}),false,'KTeam\'s new credentials are rejected by the occupying services, so they are never used');
 }finally{await services.close();rmSync(box,{recursive:true,force:true});}
});

test('service credential/port errors read as plain Chinese, not codes',()=>{
 const api=readFileSync('desktop/renderer/src/api.ts','utf8');
 for(const code of ['broker_credential_required','kswarm_credential_required','managed_service_port_foreign']){const text=api.match(new RegExp('[ ,]'+code+":'([^']*)'"))?.[1];assert.ok(text,code+' has a message');assert.match(text!,/KTeam/);assert.doesNotMatch(text!,/[a-z]+_[a-z]+/);}
});

test('retired cards render as text and queued legacy requests stay inert across restart',()=>{
 const root=temp(),roomId='existing-room',messageId='old-message',key='assistant-daily-card:'+messageId;
 const oldCard={card:{unsupported:true}},message={roomId,messageId,sender:{kind:'agent'},text:'原消息',assistantDailyCard:oldCard};
 let store=new TeamStore(root);
 try{
  store.setState(key,oldCard);
  store.enqueueFollowup({id:'old',roomId,originId:messageId,trigger:'codex-dispatch'});
  store.enqueueFollowup({id:'partial',roomId,originId:'partial-request',codexDispatch:{legacy:true}});
  store.close();
  store=new TeamStore(root);
  const projected=projectMessage(message,store);
  assert.equal(projected.text,message.text);
  assert.equal('assistantDailyCard' in projected,false);
  assert.deepEqual(store.state(key),oldCard);
  store.enqueue('current',roomId,'new-message');
  assert.deepEqual(store.jobs(roomId).map(job=>job.id),['current']);
  assert.deepEqual(store.workPage(roomId).jobs.map(job=>job.id),['current']);
  assert.equal(store.claim()?.id,'current');
  assert.equal(store.claim(),null);
  assert.equal(store.job('old').state,'queued');
  assert.deepEqual(store.job('partial').codexDispatch,{legacy:true});
 }finally{store.close();rmSync(root,{recursive:true,force:true});}
});
