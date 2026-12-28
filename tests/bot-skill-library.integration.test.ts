import {fixtureLink as symlinkSync} from './helpers/fixture-link.js';
import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join,resolve} from 'node:path';
import {mkdirSync,writeFileSync,readFileSync,unlinkSync,linkSync,existsSync} from 'node:fs';
import {saveAppPreferences} from '../src/service/app-preferences.js';
import {realUpstreams} from './helpers/real-upstreams.js';
import {TeamStore} from '../src/service/team-store.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {BotCapabilities} from '../src/service/bot-capabilities.js';
import {saveBotProfile,profile} from '../src/service/bot-profile.js';
import {skillBindingRoot,parseSkillPins} from '../src/runtime/skill-library.js';
import {createHarness} from '../src/runtime/harness.js';
import {sharedRuntime} from '../src/runtime/native.js';
import {initConfig} from '../src/service/config.js';
import {startHost} from '../src/service/server.js';
import {hostRequest} from '../src/service/client.js';
import {createDesktopAPI,dispatchDesktop} from '../desktop/semantic-api.js';
const models={catalog:async()=>({defaultModelId:'fixture'}),identity:async()=>({model:'fixture',fingerprint:'fixture'})};
function skill(root:string,name:string,body:string){const path=join(root,name,'SKILL.md');mkdirSync(join(root,name),{recursive:true});writeFileSync(path,'---\nname: '+name+'\ndescription: Fictional review method\n---\n'+body);return path;}
async function setup(){const f=await realUpstreams(),previous=process.env.KTEAM_MODEL_CONFIG_DIR,config=join(f.root,'config'),root=join(f.root,'host'),workspace=join(f.root,'workspace');mkdirSync(config);mkdirSync(root,{mode:0o700});mkdirSync(workspace);process.env.KTEAM_MODEL_CONFIG_DIR=config;process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');const store=new TeamStore(root),coordinator=new TeamCoordinator(f.upstream,store,1,models);try{const a=await coordinator.createMember({name:'合成资料员',modelId:'fixture',requestId:'skill-a'},{requestSource:'user'}),b=await coordinator.createMember({name:'合成审阅员',modelId:'fixture',requestId:'skill-b'},{requestSource:'user'});await saveBotProfile(f.upstream,store,{botId:a.bot.id,expectedRevision:0,description:'核对合成资料',instructions:'只使用虚构内容',workspace,participation:'auto',followup:false});const group=await coordinator.createGroup({title:'合成资料组',memberAgentIds:[a.bot.id,b.bot.id],requestId:'skill-team'},{requestSource:'user'}),scope={root,botId:a.bot.id,roomId:group.room.roomId},capabilities=new BotCapabilities(f.upstream,store);return {...f,root,config,workspace,store,coordinator,a,b,scope,capabilities,async end(){store.close();if(previous===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=previous;await f.close();}};}catch(error){store.close();if(previous===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=previous;await f.close();throw error;}}
const pinInput=(f:any,view:any,row:any,action='pin')=>({botId:f.a.bot.id,roomId:f.scope.roomId,name:row.name,expectedRevision:view.profileRevision,expectedRoomRevision:view.roomRevision,version:action==='pin'?row.version:row.pinnedVersion,action});
test('only the enabled, unshadowed bundled AIMP skill supplies version-bound composer prompts',async()=>{
 const f=await setup(),cwd=process.cwd(),previous=process.env.KTEAM_SKILLS_ROOT;
 const read=()=>f.capabilities.view(f.a.bot.id,f.scope.roomId);
 const aimp=(view:any)=>view.skills.find((row:any)=>row.name==='aimp');
 const hidden=async()=>assert.equal(Object.hasOwn(aimp(await read()),'aimpPrompts'),false);
 try{
  delete process.env.KTEAM_SKILLS_ROOT;
  const original=await read(),row=aimp(original);
  assert.equal(row.source,'builtin');
  assert.deepEqual(row.aimpPrompts,JSON.parse(readFileSync('desktop/skills/aimp/assets/joint-prompts.json','utf8')));
  assert.ok(original.skills.every((s:any)=>s.name==='aimp'||!Object.hasOwn(s,'aimpPrompts')));
  const prefs=saveAppPreferences(f.store,{expectedRevision:0,disabledSkills:['aimp']});
  await hidden();
  saveAppPreferences(f.store,{expectedRevision:prefs.revision,disabledSkills:[]});
  const saved=await f.capabilities.save({botId:f.a.bot.id,expectedRevision:original.profileRevision,disabledSkills:['aimp']});
  await hidden();
  await f.capabilities.save({botId:f.a.bot.id,expectedRevision:saved.profile.revision,disabledSkills:[]});

  // Exercise the packaged root in an isolated working directory with no source tree.
  process.chdir(f.workspace);
  const bundle=join(f.workspace,'bundle','skills'),asset=join(bundle,'aimp/assets/joint-prompts.json');
  process.env.KTEAM_SKILLS_ROOT=bundle;
  skill(bundle,'aimp','Fictional packaged skill');
  mkdirSync(join(bundle,'aimp/assets'));
  await hidden();
  for(const invalid of ['{','null','[]',JSON.stringify({text:'a'.repeat(16384)})]){
   writeFileSync(asset,invalid);await hidden();
  }
  const prompts={version:1,labels:['合成联合任务']};
  writeFileSync(asset,JSON.stringify(prompts));
  const packaged=await read();
  assert.deepEqual(aimp(packaged).aimpPrompts,prompts);
  await f.capabilities.pin(pinInput(f,packaged,aimp(packaged)));
  assert.deepEqual(aimp(await read()).aimpPrompts,prompts);
  writeFileSync(asset,JSON.stringify({...prompts,version:2}));
  const changed=await read();
  assert.equal(aimp(changed).versionChanged,true);
  assert.equal(Object.hasOwn(aimp(changed),'aimpPrompts'),false);
  await f.capabilities.pin(pinInput(f,changed,aimp(changed),'unpin'));
  assert.equal(aimp(await read()).aimpPrompts.version,2);

  const local=join(f.workspace,'.kteam/skills');
  skill(local,'aimp','Fictional project override');
  mkdirSync(join(local,'aimp/assets'));
  writeFileSync(join(local,'aimp/assets/joint-prompts.json'),JSON.stringify(prompts));
  const overridden=aimp(await read());
  assert.equal(overridden.source,'project');
  assert.equal(overridden.enabled,true);
  assert.equal(Object.hasOwn(overridden,'aimpPrompts'),false);
 }finally{
  process.chdir(cwd);
  if(previous===undefined)delete process.env.KTEAM_SKILLS_ROOT;else process.env.KTEAM_SKILLS_ROOT=previous;
  await f.end();
 }
});
test('the real library and execution catalog select the same private, global and project sources',async()=>{const f=await setup();try{skill(join(f.config,'skills'),'global-proof','GLOBAL_SCOPE_27');skill(join(f.workspace,'.kteam/skills'),'project-proof','PROJECT_SCOPE_27');skill(join(skillBindingRoot(f.scope),'skills'),'room-proof','PRIVATE_ROOM_27');const foreign=skill(join(skillBindingRoot({...f.scope,roomId:f.a.roomId}),'skills'),'foreign-proof','FOREIGN_ROOM_BODY_52');symlinkSync(join(foreign,'..'),join(f.workspace,'.kteam/skills/foreign-proof'));skill(join(f.config,'skills'),'same-proof','GLOBAL_OLD');skill(join(f.workspace,'.kteam/skills'),'same-proof','PROJECT_SELECTED');const view=await f.capabilities.view(f.a.bot.id,f.scope.roomId);for(const [name,source] of [['room-proof','room'],['global-proof','global'],['project-proof','project'],['same-proof','project']]){const row=view.skills.find((s:any)=>s.name===name);assert.equal(row.source,source);assert.match(row.version,/^[a-f0-9]{64}$/);}assert.ok(!view.skills.some((s:any)=>s.name==='foreign-proof'));const row=view.skills.find((s:any)=>s.name==='same-proof'),preview=await f.capabilities.preview({botId:f.a.bot.id,roomId:f.scope.roomId,name:row.name,expectedVersion:row.version});assert.match(preview.content,/PROJECT_SELECTED/);const h=await createHarness({scope:{...f.scope,bindingRevision:1,fingerprint:'fixture',profileRevision:1},workspace:f.workspace,signal:AbortSignal.timeout(10000),assertCurrent:async()=>{}}),core=await sharedRuntime(),registry=new core.ToolRegistry(h.registryOptions,h.tools);try{assert.match(await registry.executeTool('skill',{name:'room-proof'}),/PRIVATE_ROOM_27/);assert.doesNotMatch(await registry.executeTool('skill',{name:'foreign-proof'}),/FOREIGN_ROOM_BODY_52/);assert.match(await registry.executeTool('skill',{name:'same-proof'}),/PROJECT_SELECTED/);}finally{registry.dispose();}assert.ok(!(await f.capabilities.view(f.b.bot.id,f.scope.roomId)).skills.some((s:any)=>s.name==='room-proof'));assert.ok(!(await f.capabilities.view(f.a.bot.id,f.a.roomId)).skills.some((s:any)=>s.name==='room-proof'));await assert.rejects(f.capabilities.view(f.a.bot.id,f.b.roomId),/skill_room_denied/);}finally{await f.end();}});
test('fixed versions live in the original Bot profile and revoke actual tool execution after resource changes',async()=>{const f=await setup();try{const path=skill(join(skillBindingRoot(f.scope),'skills'),'version-proof','REVIEWED_METHOD'),asset=join(path,'../references/input.txt');mkdirSync(join(path,'../references'));writeFileSync(asset,'REVIEWED_ASSET');let view=await f.capabilities.view(f.a.bot.id,f.scope.roomId),row=view.skills.find((s:any)=>s.name==='version-proof'),saved=await f.capabilities.pin(pinInput(f,view,row));const pins=profile((await f.upstream.listBots()).agents.find((b:any)=>b.id===f.a.bot.id)).skillPins;assert.deepEqual(pins,[{roomId:f.scope.roomId,name:row.name,version:row.version}]);await assert.rejects(f.capabilities.pin(pinInput(f,view,row)),/bot_profile_changed/);const h=await createHarness({scope:{...f.scope,bindingRevision:1,fingerprint:'fixture',profileRevision:saved.profile.revision},skillPins:pins,workspace:f.workspace,signal:AbortSignal.timeout(10000),assertCurrent:async()=>{},onPrompt:async()=>{throw Error('must_not_prompt_after_version_change');}}),core=await sharedRuntime(),registry=new core.ToolRegistry(h.registryOptions,h.tools);try{assert.match(await registry.executeTool('skillFetchAssets',{skillName:row.name,kind:'references',paths:['references/input.txt']}),/REVIEWED_ASSET/);writeFileSync(asset,'UNREVIEWED_ASSET');await assert.rejects(h.assertCurrent(),/skill_version_changed/);const output=await registry.executeTool('write',{file_path:join(f.workspace,'must-not-exist.txt'),content:'must not write'}).catch((error:unknown)=>String(error));assert.doesNotMatch(String(output),/must_not_prompt_after_version_change/);assert.equal(existsSync(join(f.workspace,'must-not-exist.txt')),false);}finally{registry.dispose();}view=await f.capabilities.view(f.a.bot.id,f.scope.roomId);row=view.skills.find((s:any)=>s.name==='version-proof');assert.equal(row.versionChanged,true);await assert.rejects(f.capabilities.preview({botId:f.a.bot.id,roomId:f.scope.roomId,name:row.name,expectedVersion:pins![0]!.version}),/skill_source_changed/);await saveBotProfile(f.upstream,f.store,{botId:f.a.bot.id,expectedRevision:saved.profile.revision,description:'修订职责',instructions:'合成说明',workspace:f.workspace,participation:'mentions',followup:false});view=await f.capabilities.view(f.a.bot.id,f.scope.roomId);assert.equal(view.skills.find((s:any)=>s.name===row.name).pinnedVersion,pins![0]!.version);await f.capabilities.pin(pinInput(f,view,row,'unpin'));assert.equal((await f.capabilities.view(f.a.bot.id,f.scope.roomId)).skills.find((s:any)=>s.name===row.name).pinnedVersion,undefined);}finally{await f.end();}});
test('missing, linked and corrupt skill sources remain explicit and never silently discard a fixed version',async()=>{const f=await setup();try{const path=skill(join(skillBindingRoot(f.scope),'skills'),'missing-proof','REVIEWED'),view=await f.capabilities.view(f.a.bot.id,f.scope.roomId),row=view.skills.find((s:any)=>s.name==='missing-proof');await f.capabilities.pin(pinInput(f,view,row));unlinkSync(path);const missing=await f.capabilities.view(f.a.bot.id,f.scope.roomId),orphan=missing.skills.find((s:any)=>s.name===row.name);assert.equal(orphan.source,'missing');assert.equal(orphan.versionChanged,true);const pins=(await f.upstream.listBots()).agents.find((b:any)=>b.id===f.a.bot.id).kteamProfile.skillPins;await assert.rejects(createHarness({scope:{...f.scope,bindingRevision:1,fingerprint:'fixture',profileRevision:2},skillPins:pins,workspace:f.workspace,signal:AbortSignal.timeout(5000),assertCurrent:async()=>{}}),/skill_version_changed/);await f.capabilities.pin(pinInput(f,missing,orphan,'unpin'));const outside=skill(join(f.workspace,'unrelated'),'linked-proof','PRIVATE_OUTSIDE_BODY'),linked=join(f.config,'skills/linked-proof');mkdirSync(join(f.config,'skills'),{recursive:true});symlinkSync(join(outside,'..'),linked);const linkedView=await f.capabilities.view(f.a.bot.id,f.scope.roomId),bad=linkedView.skills.find((s:any)=>s.name==='linked-proof');assert.equal(bad.sourceError,'skill_source_unavailable');await assert.rejects(f.capabilities.preview({botId:f.a.bot.id,roomId:f.scope.roomId,name:bad.name,expectedVersion:'wrong'}),/skill_source_unavailable/);const oversized=skill(join(f.config,'skills'),'oversized-proof','x'.repeat(256*1024));const hardSource=skill(join(f.workspace,'external'),'hard-proof','LINKED_BODY'),hardTarget=join(f.config,'skills/hard-proof.md');linkSync(hardSource,hardTarget);const bounded=await f.capabilities.view(f.a.bot.id,f.scope.roomId);assert.equal(bounded.skills.find((s:any)=>s.name==='oversized-proof').sourceError,'skill_source_unavailable');assert.ok(!bounded.skills.some((s:any)=>s.name==='hard-proof'));assert.throws(()=>parseSkillPins([{roomId:f.scope.roomId,name:'x',version:'bad'}]),/skill_pins_invalid/);await assert.rejects(createHarness({skillPins:{broken:true} as any,workspace:f.workspace,signal:AbortSignal.timeout(5000),assertCurrent:async()=>{}}),/skill_pins_invalid/);}finally{await f.end();}});
test('real host skill preview and pin routes reject other clients, forged fields, stale Room scope and private path inputs',async()=>{const f=await setup();let host:Awaited<ReturnType<typeof startHost>>|undefined;try{initConfig(f.root,{version:1,brokerUrl:f.upstream.options.brokerUrl,kswarmUrl:f.upstream.options.kswarmUrl});f.store.setState('assistant-proactivity',{enabled:false});host=await startHost({root:f.root,upstream:f.upstream.options});for(const route of ['/v1/bot-skill-preview','/v1/bot-skill-pin'])await assert.rejects(hostRequest(f.root,'kteam-companion',route,{requestSource:'user'}),/app_settings_forbidden/);await assert.rejects(hostRequest(f.root,'kteam-main','/v1/bot-skill-preview',{botId:f.a.bot.id,roomId:f.scope.roomId,name:'x',expectedVersion:'x',path:'/secret'}),/unknown_field/);const api=createDesktopAPI((route,value)=>hostRequest(f.root,'kteam-main',route,value)),view:any=await dispatchDesktop(api,'botCapabilities',[{botId:f.a.bot.id,roomId:f.scope.roomId}]);assert.equal(view.roomId,f.scope.roomId);assert.equal(f.broker.room.archiveRoom({roomId:f.scope.roomId},{sessionId:'archive-skills',requestSource:'user',actor:{kind:'user',userId:'user.local'},issuedAt:new Date().toISOString()}).ok,true);await assert.rejects(hostRequest(f.root,'kteam-main','/v1/bot-capabilities?botId='+f.a.bot.id+'&roomId='+f.scope.roomId),/skill_room_denied/);}finally{await host?.close();await f.end();}});
