import assert from 'node:assert/strict';
import {existsSync,mkdirSync,renameSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import test from 'node:test';
import {createHarness,type HarnessContext} from '../src/runtime/harness.js';
import {defaultToolScope} from '../src/runtime/tool-scope.js';
import {sharedRuntime} from '../src/runtime/native.js';
import {IntegrationSettings} from '../src/service/integration-settings.js';
import {fixtureLink} from './helpers/fixture-link.js';
import {privateTempDir} from './helpers/private-temp.js';
import {removeTempRoot} from './helpers/tmp-root.js';

const posix={skip:!['darwin','linux'].includes(process.platform)};
const query='curl -s --max-time 10 https://example.org/feed.json | head -c 256';
const source='curl -sSL -m 20 "https://raw.githubusercontent.com/demo/sample/main/program.py" | grep -n -E "name|device" | head -60';
const write='echo result > work/out && cat work/out';

function fixture(){
 const base=privateTempDir(join(tmpdir(),'kteam-execution-')),space=join(base,'Space'),workspace=join(space,'member');
 const other=join(base,'Space-copy'),work=join(workspace,'work');
 mkdirSync(work,{recursive:true});mkdirSync(other);
 const prior=process.env.KTEAM_MODEL_CONFIG_DIR;
 process.env.KTEAM_MODEL_CONFIG_DIR=join(base,'config');
 const create=(options:Partial<HarnessContext>={})=>createHarness({workspace,defaultWorkspaceRoot:space,
  signal:AbortSignal.timeout(30000),assertCurrent:async()=>{},...options});
 return {workspace,other,work,create,close(){
  if(prior===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=prior;
  removeTempRoot(base);
 }};
}

test('only a live Space admits local chains and anonymous reads, with tool restrictions and explicit asks taking priority',posix,async()=>{
 const f=fixture();
 let registry:any;
 try{
  const check=async(command:string,options?:Partial<HarnessContext>,workdir=f.workspace)=>
   (await f.create(options)).registryOptions.permissionManager.check('bash',{command,workdir});
  for(const command of [write,query,source]){
   assert.equal(await check(command),'allow');
   assert.equal(await check(command,{unattended:true}),'allow');
   assert.notEqual(await check(command,{defaultWorkspaceRoot:undefined}),'allow');
   assert.notEqual(await check(command,{},f.other),'allow');
   assert.notEqual(await check(command,{discussionOnly:true}),'allow');
  }
  for(const command of ['echo bad > "'+join(f.other,'out')+'" && cat work/out','rm -rf work','sudo mkdir work','curl -d body https://example.org/'])
   assert.notEqual(await check(command),'allow',command);
  const settings=new IntegrationSettings();
  let state=await settings.view();
  state=await settings.save({expectedRevision:state.revision,section:'approval',value:{mode:'auto-review',rules:[
   {id:'terminal',decision:'allow',action:'terminal',target:write},
   {id:'ask-write',decision:'ask',action:'file',target:f.work},
   {id:'ask-web',decision:'ask',action:'tool',target:'web_fetch'},
  ]}});
  const core=await sharedRuntime(),prompts:boolean[]=[];
  const h=await f.create({onPrompt:async(_name,_args,meta)=>{prompts.push(meta.customAsk);return false;}});
  registry=new core.ToolRegistry(h.registryOptions,h.tools);
  for(const command of [write,query,source]){
   assert.equal(await h.registryOptions.permissionManager.check('bash',{command}),'prompt');
   assert.match(await registry.executeTool('bash',{command}),/已取消: bash/);
  }
  assert.deepEqual(prompts,[true,true,true]);
  assert.equal(existsSync(join(f.work,'out')),false);
  await settings.save({expectedRevision:state.revision,section:'tools',value:{disabled:['write','web_fetch'],descriptions:{}}});
  assert.equal(await check(write),'deny');
  assert.equal(await check(query),'deny');
  assert.equal(await check(source),'deny');
 }finally{registry?.dispose();f.close();}
});

test('Space reads log statistics in the selected subdirectory without bypassing read policy',posix,async()=>{
 const f=fixture(),settings=new IntegrationSettings(),prompts:boolean[]=[];
 try{
  writeFileSync(join(f.workspace,'rows.log'),'ok wrong directory\n');
  writeFileSync(join(f.work,'rows.log'),'ok one\nskip\nok two\n');
  writeFileSync(join(f.other,'rows.log'),'ok outside\n');
  const stats=(dir:string)=>String.raw`cd "${dir}" && echo "rows=$(grep -c '^ok' rows.log)"; grep '^ok' rows.log | tr '\n' ' '`;
  const command=stats(f.work),core=await sharedRuntime();
  const check=async(value:string,options?:Partial<HarnessContext>)=>
   (await f.create(options)).registryOptions.permissionManager.check('bash',{command:value,workdir:f.workspace});
  const run=async()=>{
   const h=await f.create({onPrompt:async(_name,_args,meta)=>{prompts.push(meta.customAsk);return false;}});
   const registry=new core.ToolRegistry(h.registryOptions,h.tools);
   try{return await registry.executeTool('bash',{command,workdir:f.workspace});}
   finally{registry.dispose();}
  };
  assert.equal((await run()).trim(),'rows=2\nok one ok two');
  assert.deepEqual(prompts,[]);
  assert.notEqual(await check(stats(f.other)),'allow');
  assert.notEqual(await check(command,{defaultWorkspaceRoot:undefined}),'allow');
  assert.notEqual(await check(command,{discussionOnly:true}),'allow');
  const state=await settings.save({expectedRevision:(await settings.view()).revision,section:'approval',value:{mode:'auto-review',rules:[
   {id:'allow-stats',decision:'allow',action:'terminal',target:command},
   {id:'ask-read',decision:'ask',action:'tool',target:'read'},
  ]}});
  assert.match(await run(),/已取消: bash/);
  assert.deepEqual(prompts,[true]);
  await settings.save({expectedRevision:state.revision,section:'tools',value:{disabled:['read'],descriptions:{}}});
  assert.equal(await check(command),'deny');
 }finally{await settings.close();f.close();}
});

test('a directory exchanged for a symlink while launching a Space command aborts before any write',posix,async()=>{
 const f=fixture();
 let registry:any,swapped=false;
 try{
  const core=await sharedRuntime();
  const h=await f.create({onProcess:event=>{
   if(event.state==='preparing'&&!swapped){
    renameSync(f.work,f.work+'-original');fixtureLink(f.other,f.work);swapped=true;
   }
  }});
  registry=new core.ToolRegistry(h.registryOptions,h.tools);
  const result=await registry.executeTool('bash',{command:write});
  assert.equal(swapped,true);
  assert.match(result,/tool_directory_changed/);
  assert.equal(existsSync(join(f.other,'out')),false);
  assert.equal(existsSync(join(f.work+'-original','out')),false);
 }finally{registry?.dispose();f.close();}
});

test('a literal line projection in a Space binds the real source and honors file and command restrictions',posix,async()=>{
 const f=fixture();
 let registry:any;
 try{
  const dir=join(f.work,'nested'),file=join(dir,'source.js');
  mkdirSync(dir);
  writeFileSync(file,'other\nskip(test)\nprocess.env.MODE\nSKIP\n');
  writeFileSync(join(dir,'credentials.json'),'SKIP');
  writeFileSync(join(f.other,'source.js'),'SKIP');
  const query=`cd "${f.work}" && awk '/SKIP|skip\\(|process\\.env|signed macOS driver/ {print FILENAME":"NR": "$0}' nested/source.js | cut -c1-260 | head -30`;
  const core=await sharedRuntime(),h=await f.create();
  const check=(command:string)=>h.registryOptions.permissionManager.check('bash',{command,workdir:f.workspace});
  registry=new core.ToolRegistry(h.registryOptions,h.tools);
  for(let i=0;i<2;i++){
   assert.equal(await check(query),'allow');
   const output=await registry.executeTool('bash',{command:query,workdir:f.workspace});
   assert.match(output,/nested\/source\.js:2: skip\(test\)/);
   assert.match(output,/nested\/source\.js:3: process\.env\.MODE/);
  }
  for(const other of [join(f.other,'source.js'),'nested/credentials.json','../work/nested/source.js']){
   assert.notEqual(await check(query.replace('nested/source.js',other)),'allow');
  }
  const settings=new IntegrationSettings(),state=await settings.view();
  await settings.save({expectedRevision:state.revision,section:'approval',value:{mode:'auto-review',rules:[
   {id:'ask-read',decision:'ask',action:'tool',target:'read'},
  ]}});
  const guarded=await f.create();
  assert.equal(await guarded.registryOptions.permissionManager.check('bash',{command:query,workdir:f.workspace}),'prompt');
 }finally{registry?.dispose();f.close();}
});

test('a read pipeline never falls back to the original shell after a workdir swap',posix,async()=>{
 const f=fixture();
 let registry:any,swapped=false;
 try{
  writeFileSync(join(f.work,'rows'),'ok inside');
  writeFileSync(join(f.other,'rows'),'ok outside');
  const core=await sharedRuntime(),h=await f.create({onTool:event=>{
   if(event.name==='bash'&&event.state==='running'&&!swapped){
    renameSync(f.work,f.work+'-old');fixtureLink(f.other,f.work);swapped=true;
   }
  }});
  registry=new core.ToolRegistry(h.registryOptions,h.tools);
  const result=await registry.executeTool('bash',{workdir:f.work,command:'grep ok rows | tr a-z A-Z'});
  assert.equal(swapped,true);
  assert.match(result,/tool_directory_changed|workdir.*changed/i);
  assert.doesNotMatch(result,/OUTSIDE/);
 }finally{registry?.dispose();f.close();}
});

test('legacy private output references stay in the session and never run fallback scripts',posix,async()=>{
 const f=fixture(),core=await sharedRuntime(),prompts:string[]=[];
 const id='b'.repeat(64),path=join(f.workspace,'.kteam','spill','kteam_'+'a'.repeat(64),id+'.txt');
 let registry:any;
 try{
  const h=await f.create({onPrompt:async name=>{prompts.push(name);return false;}});
  registry=new core.ToolRegistry(h.registryOptions,h.tools);
  const command="python3 - <<'PY'\np='"+path+"'\nopen('ran','w').write('bad')\nprint(open(p).read())\nPY";
  for(const [name,args] of [['bash',{command}],['read',{file_path:path}],['bash',{command}]] as const){
   const result=await registry.executeTool(name,args);
   assert.ok(result.includes('read_runtime_output({"toolCallId":"'+id+'"})'),result);
  }
  assert.deepEqual(prompts,[]);
  assert.equal(existsSync(join(f.workspace,'ran')),false);
 }finally{registry?.dispose();f.close();}
});

test('run-all admits bounded anonymous link extraction in a custom workspace with network and tool restrictions intact',posix,async()=>{
 const f=fixture();
 try{
  const settings=new IntegrationSettings();
  const command=String.raw`curl -sL --max-time 15 "https://example.org/cn" | grep -oE 'href="[^"]*(cloud|suite|news|2026|example\.org/products)[^"]*"' | sort -u | head -n 40`;
  const custom={workspace:f.other,defaultWorkspaceRoot:undefined};
  const check=async(options:Partial<HarnessContext>={},cmd=command,workdir=f.other)=>
   (await f.create({...custom,...options})).registryOptions.permissionManager.check('bash',{command:cmd,workdir});
  assert.notEqual(await check(),'allow');
  const state=await settings.save({expectedRevision:(await settings.view()).revision,section:'approval',value:{mode:'run-all',rules:[]}});
  assert.equal(await check(),'allow');
  assert.equal(await check({toolScope:{...defaultToolScope(),network:'off'}}),'deny');
  assert.equal(await check({toolScope:{...defaultToolScope(),terminal:'off'}}),'deny');
  assert.equal(await check({recoveryReview:true},command.replace('-sL','-sL --compressed')),'allow');
  assert.equal(await check({recoveryReview:true,toolScope:{...defaultToolScope(),network:'off'}}),'deny');
  assert.notEqual(await check({recoveryReview:true},command+' > result'),'allow');
  for(const options of [{discussionOnly:true},{unattended:true}])
   assert.notEqual(await check(options),'allow');
  assert.notEqual(await check({},command,f.workspace),'allow');
  for(const cmd of [command.replace('-sL','-sL -d body'),command.replace('example.org','127.0.0.1'),
    command.replace('sort -u','sort -o out'),command+' > result',command.replace('grep -oE','grep -f file')])
   assert.notEqual(await check({},cmd),'allow',cmd);
  await settings.save({expectedRevision:state.revision,section:'tools',value:{disabled:['web_fetch'],descriptions:{}}});
  assert.equal(await check(),'deny');
 }finally{f.close();}
});
