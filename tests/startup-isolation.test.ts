import {privateTempDir as mkdtempSync} from './helpers/private-temp.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import fs,{mkdirSync,realpathSync,rmSync,existsSync,writeFileSync} from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
import {pathToFileURL} from 'node:url';
import {fsPathArguments} from './helpers/fs-path-arguments.js';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {createHash,randomUUID} from 'node:crypto';
import {initConfig,loadConfig,upstreamOptions} from '../src/service/config.js';
import {ensureSharedServices} from '../src/runtime/services.js';
import {sharedRuntime} from '../src/runtime/native.js';
import {startHost} from '../src/service/server.js';
import {hostRequest} from '../src/service/client.js';
import {ModelSettings} from '../src/service/model-settings.js';
import {createDesktopAPI,dispatchDesktop} from '../desktop/semantic-api.js';

const base={version:1 as const,brokerUrl:'http://127.0.0.1:41001',kswarmUrl:'http://127.0.0.1:41002'};
const temp=(prefix:string)=>realpathSync(mkdtempSync(join(tmpdir(),prefix)));

/** Records every node:fs (and fs.promises) call with its path-like arguments, ESM named imports included. */
function watchFs(){
 const calls:{fn:string;path:string;flag?:string}[]=[],originals=new Map<string,Function>(),promiseOriginals=new Map<string,Function>();
 const recordCall=(fn:string,args:unknown[])=>{
  const flag=args.find((a:any)=>typeof a==='object'&&a&&typeof a.flag==='string') as any;
  for(const path of fsPathArguments(fn,args))calls.push({fn,path,...(flag?{flag:flag.flag}:{})});
 };
 const wrap=(name:string,value:Function)=>Object.assign(function(this:unknown,...args:unknown[]){recordCall(name,args);return value.apply(this,args);},value);
 for(const [name,value] of Object.entries(fs))if(typeof value==='function'&&!/^[A-Z]/.test(name)){originals.set(name,value);(fs as any)[name]=wrap(name,value);}
 const promises=fs.promises as any;
 for(const [name,value] of Object.entries(promises))if(typeof value==='function'){promiseOriginals.set(name,value as Function);promises[name]=wrap('promises.'+name,value as Function);}
 syncBuiltinESMExports();
 return {calls,paths:()=>calls.map(c=>c.path),restore(){for(const [name,value] of originals)(fs as any)[name]=value;for(const [name,value] of promiseOriginals)promises[name]=value;syncBuiltinESMExports();}};
}
const xiaokPaths=<T extends {path:string}>(calls:T[])=>calls.filter(c=>/[/\\]\.xiaok(?:[/\\]|$)/.test(c.path));

test('导入路径监测只记录路径参数，并同时检查改名和复制的两端',async()=>{
 const root=temp('kteam-fs-positions-'),folder=join(root,'.xiaok');
 const src=join(root,'input.txt'),moved=join(folder,'moved.txt'),copy=join(folder,'copy.txt');
 try{
  mkdirSync(folder,{mode:0o700});writeFileSync(src,'x');
  const data=Buffer.from('x'+join(folder,'payload.txt'));
  const fd=fs.openSync(src,'r');
  const probe=watchFs();
  try{
   try{fs.readSync(fd,data,0,1,0);}finally{fs.closeSync(fd);}
   writeFileSync(src,data);
   fs.renameSync(Buffer.from(src),pathToFileURL(moved));
   await fs.promises.copyFile(moved,Buffer.from(copy));
  }finally{probe.restore();}
  const touched=xiaokPaths(probe.calls);
  assert.deepEqual(touched.map(c=>c.fn),['renameSync','promises.copyFile','promises.copyFile']);
  assert.deepEqual(touched.map(c=>c.path),[moved,moved,copy]);
  assert.ok(probe.calls.some(c=>c.fn==='renameSync'&&c.path===src));
  assert.ok(probe.calls.some(c=>c.fn==='writeFileSync'&&c.path===src));
 }finally{rmSync(root,{recursive:true,force:true});}
});

async function fixture(){
 const root=temp('kteam-isolation-'),home=temp('kteam-xiaok-home-'),xiaok=join(home,'.xiaok'),before={HOME:process.env.HOME,USERPROFILE:process.env.USERPROFILE,KTEAM_MODEL_CONFIG_DIR:process.env.KTEAM_MODEL_CONFIG_DIR};
 process.env.HOME=home;process.env.USERPROFILE=home;process.env.KTEAM_MODEL_CONFIG_DIR=join(root,'runtime');
 mkdirSync(xiaok,{mode:0o700});const file=join(xiaok,'config.json'),owner=createHash('sha256').update(file).digest('hex');
 const items=[{path:['providers','old','apiKey'],secret:'SYNTHETIC_PROVIDER_KEY',id:randomUUID()}];
 const core=await sharedRuntime();
 const vault=new core.CredentialStore(xiaok,{get(){throw Error('fixture must not use a keychain');},put(){throw Error('fixture must not use a keychain');}});for(const item of items)vault.put(item.id,JSON.stringify({owner,path:item.path,value:item.secret}));
 const raw={schemaVersion:2,defaultProvider:'old',defaultModelId:'old-model',providers:{old:{type:'custom',protocol:'openai_legacy',baseUrl:'http://127.0.0.1:12345/v1'}},models:{'old-model':{provider:'old',model:'fixture',label:'小K模型'}},$xiaokCredentials:{version:1,entries:items.map(item=>({path:item.path,ref:'xiaok-secret:v1:'+item.id}))}};
 writeFileSync(file,JSON.stringify(raw),{mode:0o600});
 return {root,home,xiaok,restore(){for(const [k,v] of Object.entries(before))if(v===undefined)delete process.env[k];else process.env[k]=v;rmSync(root,{recursive:true,force:true});rmSync(home,{recursive:true,force:true});}};
}

/** Everything a normal app start does before the user clicks anything: config, connection options, services, host, UI routes. */
async function startApp(root:string){
 if(!existsSync(join(root,'config.json')))initConfig(root,base);
 const config=loadConfig(root),options=upstreamOptions(config);await ensureSharedServices(config,root);
 const host=await startHost({root,upstream:{brokerUrl:options.brokerUrl,kswarmUrl:options.kswarmUrl}});
 const api=createDesktopAPI((route,value)=>hostRequest(root,'kteam-main',route,value));
 const view=await dispatchDesktop(api,'modelSettings',[]) as any;
 // Settings pages the UI opens on start.
 await dispatchDesktop(api,'appPreferences',[]);await dispatchDesktop(api,'integrationSettings',[]);await dispatchDesktop(api,'decisionModels',[]);
 return {host,api,view};
}

test('a full app start touches no .xiaok path',async t=>{
 const f=await fixture();
 t.after(f.restore);
 const probe=watchFs();let app:Awaited<ReturnType<typeof startApp>>|undefined;
 try{
  app=await startApp(f.root);
  assert.equal(app.view.ok,true);assert.equal(Object.hasOwn(app.view,'importAvailable'),false,'no availability probe');
  await new ModelSettings().view();
  await app.host.close();app=undefined;
 }finally{probe.restore();if(app)await app.host.close();}
 // Positive control: the recorder saw KTeam's own reads, including the model config the settings page loads.
  assert.ok(probe.paths().includes(join(f.root,'config.json')),'KTeam config.json read observed');
  assert.ok(probe.paths().some(p=>p.startsWith(join(f.root,'runtime'))),'KTeam model config access observed');
  assert.ok(probe.calls.length>20,'recorder is live');
  assert.deepEqual(xiaokPaths(probe.calls),[],'a .xiaok path was touched during startup');
  assert.ok(!probe.paths().some(p=>p.startsWith(f.home+'/.xiaok')||p===f.xiaok));

});
