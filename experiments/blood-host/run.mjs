import {DatabaseSync} from 'node:sqlite';
import {probeProtocol} from './protocol.mjs';
import {realUpstreams} from '../../dist/tests/helpers/real-upstreams.js';
import {initProofHost} from '../../dist/tests/helpers/proof-host.js';
import {TeamStore} from '../../dist/src/service/team-store.js';
import {TeamCoordinator} from '../../dist/src/service/coordination.js';
import {saveBotProfile} from '../../dist/src/service/bot-profile.js';
import {sharedRuntime,modelIdentity} from '../../dist/src/runtime/native.js';
import {createDesktopAPI} from '../../dist/desktop/semantic-api.js';
import {hostRequest} from '../../dist/src/service/client.js';
import {join,resolve} from 'node:path';
import {spawn,execFileSync} from 'node:child_process';
import {writeFileSync,readFileSync,mkdirSync} from 'node:fs';
import {randomBytes} from 'node:crypto';
import {setTimeout as delay} from 'node:timers/promises';
import assert from 'node:assert/strict';
// Run from the repository after the TypeScript, runtime and lab builds.
// Model work is opt-in. It sends the six project exercises to the selected provider.
const desktop=process.argv.includes('--desktop');
const directory=resolve('build/host-lab',desktop?'proof/Contents/Resources/app.asar.unpacked/build':'.');
const runtime=desktop?join(directory,'shared/kteam-runtime.mjs'):resolve('build/shared/kteam-runtime.mjs');
const executable=desktop?resolve(process.env.KTEAM_LAB_APP,'Contents/MacOS/KTeam'):process.execPath;
const load=file=>readFileSync(file,'utf8');
const pkg=JSON.parse(load('package.json'));
const manifest=slug=>JSON.parse(load('src/plugins/official/'+slug+'/manifest.json'));
const brief=manifest('brief'),nebula=manifest('nebula');
const cases=[
 ['根据这个项目清单，只返回产品版本号。'+JSON.stringify({name:pkg.name,version:pkg.version}),pkg.version],
 ['根据下面这段实现，列出两个客户端标识，只用半角逗号分隔。'+load('src/service/config.ts').split('\n').find(l=>l.includes('const CLIENTS')), 'kteam-main,kteam-companion'],
 ['根据下列构建命令，按顺序列出 check 直接执行的三个 npm 子命令名称，逗号分隔。'+pkg.scripts.check,'verify:sources,lint,test'],
 ['根据这段代码，返回 API 和 schema 的版本号，半角逗号分隔。'+load('src/service/api-version.ts'), '1,1'],
 ['请读取附件中两个插件的清单，核对它们共同的菜单位置和各自的图标。只用半角逗号依次输出共同位置、简报图标、本体星云图标。',
   [brief.contributes.menus[0].slot,brief.contributes.menus[0].icon,nebula.contributes.menus[0].icon].join(','),JSON.stringify([brief,nebula],null,2)],
 ['读取附件，按顺序输出构建服务包和运行测试所使用的两个脚本文件名，保留扩展名，不含目录，半角逗号分隔。',
   'build-service-bundles.mjs,run-tests.mjs', JSON.stringify(pkg.scripts,null,2)]
];
const modes=process.argv.slice(2).filter(m=>m!=='--desktop'&&m!=='--live');
assert(modes.length&&modes.every(m=>['baseline','blood','optimized','compact','original'].includes(m)));
const live=process.argv.includes('--live');
const model=live?process.env.KTEAM_LAB_MODEL:undefined;
if(live)assert(model&&process.env.KTEAM_LAB_PROFILE,'explicit model and profile required');
async function prepare(core,config){
 const dir=process.env.KTEAM_MODEL_CONFIG_DIR;
 try{
  process.env.KTEAM_MODEL_CONFIG_DIR=resolve(process.env.KTEAM_LAB_PROFILE);
  const c=await core.loadConfig(),m=c.models[model],provider=c.providers[m.provider];
  assert.equal(new URL(provider.baseUrl).protocol,'https:');
  assert(provider.apiKey);
  config.providers={[m.provider]:provider};
  config.models={lab:m};config.defaultModelId='lab';config.defaultProvider=m.provider;
 }finally{process.env.KTEAM_MODEL_CONFIG_DIR=dir;}
 new core.ProtectedJsonFile(join(dir,'config.json')).save(config);
}
const rss=pid=>Number(execFileSync('ps',['-o','rss=','-p',String(pid)],{encoding:'utf8'}).trim())/1024;
const now=()=>performance.now();
async function wait(read,ms=20000,gap=10){
 const end=now()+ms;
 do{const value=await read();if(value)return value;await delay(gap);}while(now()<end);
 throw Error('timeout');
}
async function run(mode){
 const f=await realUpstreams(),root=join(f.root,'host'),configRoot=join(f.root,'config'),workspace=join(f.root,'workspace');
 let child,closed;
 const close=async()=>{
  if(!child||child.exitCode!==null||child.signalCode!==null)return;
  child.kill('SIGTERM');const t=setTimeout(()=>child.kill('SIGKILL'),10000);
  try{await closed;}finally{clearTimeout(t);}
 };
 const req=(route,input)=>hostRequest(root,'kteam-main',route,input);
 const companion=(route,input)=>hostRequest(root,'kteam-companion',route,input);
 const api=createDesktopAPI(req);
 try{
  for(const p of [root,configRoot,workspace])mkdirSync(p,{mode:0o700});
  process.env.KTEAM_MODEL_CONFIG_DIR=configRoot;
  const core=await sharedRuntime(),config=await core.loadConfig();
  if(live)await prepare(core,config);
  else{
   config.providers.openai={protocol:'openai_legacy',apiKey:'offline',baseUrl:'http://127.0.0.1:1/v1'};
   config.models.lab={provider:'openai',model:'offline'};config.defaultModelId='lab';
   writeFileSync(join(configRoot,'config.json'),JSON.stringify(config),{mode:0o600});
  }
  const ledger=()=>{
   const db=new DatabaseSync(join(root,'team-extensions.sqlite'),{readOnly:true});
   try{return db.prepare("SELECT value_json FROM product_state WHERE key LIKE 'root-work-budget:%' ORDER BY key").all().map(r=>JSON.parse(r.value_json));}
   finally{db.close();}
  };
  initProofHost(root,f.upstream.options);
  const store=new TeamStore(root),members=[];
  try{
   const coordinator=new TeamCoordinator(f.upstream,store,1,{catalog:async()=>({defaultModelId:'lab'}),identity:modelIdentity});
   for(let i=0;i<cases.length;i++){
    const member=await coordinator.createMember({name:'版本核对员'+i,modelId:'lab',requestId:'host-lab-member-'+i},{requestSource:'user'});
    await saveBotProfile(f.upstream,store,{botId:member.bot.id,expectedRevision:0,description:'本地版本核对',instructions:'根据用户给出的项目资料简洁作答。不要执行外部操作。',participation:'auto',workspace,followup:false});
    members.push(member);
   }
   store.setState('assistant-proactivity',{enabled:false});
  }finally{store.close();}
  const launch=async()=>{
   const t=now();
   const env={...process.env,HOME:join(f.root,'home'),KTEAM_DATA_DIR:root,KTEAM_MODEL_CONFIG_DIR:configRoot,
    KTEAM_RUNTIME_ENTRY:runtime,KTEAM_NATIVE_CHILD:join(directory,'native-child.cjs')};
   delete env.KTEAM_LAB_PROFILE;
   if(desktop)env.ELECTRON_RUN_AS_NODE='1';
   child=spawn(executable,[join(directory,mode+'.cjs')],{env,stdio:['ignore','pipe','pipe']});
   let error;
   child.once('error',e=>{error=e;});
   closed=new Promise(r=>child.once('close',r));
   child.stderr.resume();child.stdout.resume();
   const h=await wait(async()=>{
    if(error)throw error;
    if(child.exitCode!==null||child.signalCode!==null)throw Error('early_exit');
    try{return await req('/v1/handshake');}catch(e){if(!['ENOENT','ECONNREFUSED'].includes(e.code))throw e;}
   },20000,3);
   const handshake=now()-t;
   assert.equal(h.access,'read_write');assert.equal(h.product,'KTeam');
   const bots=await api.bots();assert(members.every(m=>bots.bots.some(b=>b.id===m.bot.id)));
   return {epoch:h.ownerEpoch,handshake,ready:now()-t};
  };
  const result={mode,model,desktop,...await launch(),tasks:[]};
  assert.equal((await companion('/v1/handshake')).clientId,'kteam-companion');
  await assert.rejects(companion('/v1/host/stop',{}),/host_stop_forbidden/);
  await delay(1200);
  const sample=async()=>{const samples=[];for(let i=0;i<10;i++){samples.push(rss(child.pid));await delay(200);}return samples;};
  result.idle=await sample();
  if(!live)await probeProtocol(root,members[0].roomId,req);
  if(live){
   for(const [i,[text,answer,attachment]] of cases.entries()){
    const {roomId}=members[i],id='msg_'+randomBytes(16).toString('hex');
    const t=now();
    const upload=attachment&&await api.stageAttachment({roomId,id:'upload_'+randomBytes(16).toString('hex'),name:'project.md',data:Buffer.from(attachment).toString('base64')});
    const sent=upload?await api.sendAttachments({roomId,id,text,uploadIds:[upload.upload.id]}):await api.send({roomId,id,text});
    const replies=await wait(async()=>{
     const items=(await api.messages({roomId})).messages.filter(m=>m.sender.kind==='agent'&&m.workRef);
     return items.length?items:null;
    },120000,250);
    const duration=now()-t;
    const saved=(await f.upstream.messages(roomId,0,100)).messages.filter(m=>m.sender.kind==='agent'&&m.sourceRef?.kind==='aimp_reply');
    assert.deepEqual(saved.map(m=>m.messageId),replies.map(m=>m.messageId));
    const usage=ledger().find(r=>r.rootId==='job-'+sent.messageId);
    if(!usage){console.error('missing_usage',ledger().map(r=>[r.calls,r.inputTokens,r.outputTokens]));throw Error('missing_usage');}
    assert.equal(usage.unknown,0);assert.equal(usage.pending,0);
    assert(usage.inputTokens>0&&usage.outputTokens>0);
    const response=replies[0].text.trim();
    const success=replies.length===1&&(!attachment||usage.tools>0)&&response.replace(/[\s，]/g,v=>v==='，'?',':'')===answer;
    const {calls,tools,inputTokens,outputTokens}=usage;
    result.tasks.push({duration,usage:{calls,tools,inputTokens,outputTokens},response,success});
    console.error(mode,i,success,usage.calls,sent.messageId?'sent':'missing');
   }
   result.after=await sample();
  }
  await close();
  const before=ledger();
  const restart=await launch();assert(restart.epoch>result.epoch);
  for(const {roomId} of members){
    const rows=(await api.messages({roomId})).messages;
    if(live)assert.equal(rows.filter(m=>m.sender.kind==='agent'&&m.workRef).length,1);
    else assert(!rows.some(m=>m.text==='invalid sender'));
  }
  await delay(1000);assert.deepEqual(ledger(),before);
  result.restart=restart;console.log(JSON.stringify(result));
 }finally{await close();await f.close();}
}
for(const mode of modes)await run(mode);
