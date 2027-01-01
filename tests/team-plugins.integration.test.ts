import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {join} from 'node:path';
import {writeFileSync} from 'node:fs';
import {test} from 'node:test';
import {createDesktopAPI,dispatchDesktop} from '../desktop/semantic-api.js';
import {readSelectedPlugin} from '../desktop/plugin-file.js';
import {teamPluginGuide} from '../desktop/team-plugin-guide.js';
import {wasmPluginGuide} from '../desktop/wasm-plugin-guide.js';
import {botPluginChange,type BotPluginDescription,type BotPluginLayout,type BotPluginsView} from '../src/protocol/bot-plugins.js';
import {teamPluginCapability,teamWasmCapability,type TeamManifest,type TeamPreview} from '../src/protocol/team-plugins.js';
import {officialPluginCapability} from '../src/protocol/official-plugins.js';
import {wasmLibrary} from './helpers/team-wasm.js';
import {hostRequest} from '../src/service/client.js';
import {initConfig} from '../src/service/config.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {startHost} from '../src/service/server.js';
import {TeamStore} from '../src/service/team-store.js';
import {realUpstreams} from './helpers/real-upstreams.js';

type API=ReturnType<typeof createDesktopAPI>;
const example:TeamManifest=teamPluginGuide.example;
const user={requestSource:'user'};
const plan=async(api:API,manifest:TeamManifest)=>review(await api.previewTeamPlugin({action:'install',source:JSON.stringify(manifest)}));
function review(value:TeamPreview|null){
 assert.ok(value?.valid,JSON.stringify(value));
 return value;
}
async function change(api:API,view:BotPluginsView,layout:BotPluginLayout){
 const input=botPluginChange(view,layout,randomUUID());
 const {previewId}=await api.previewBotPluginChange(input);
 return api.applyBotPluginChange({...input,previewId});
}
const open=(view:BotPluginsView,key:string)=>({botId:view.botId,roomId:view.roomId,instanceId:view.instanceId,
 ownerEpoch:view.ownerEpoch,reference:view.references[key]!});
const target=(view:BotPluginsView,key:string,handle='not-open')=>({handle,botId:view.botId,roomId:view.roomId,revision:view.revision,scope:view.scope,key});
async function fixture(){
 const f=await realUpstreams(),{root}=f,upstream=f.upstream.options;
 const old=process.env.KTEAM_MODEL_CONFIG_DIR;
 process.env.KTEAM_MODEL_CONFIG_DIR=join(root,'page-config');
 const store=new TeamStore(root);
 const coordinator=new TeamCoordinator(f.upstream,store,1,{
  catalog:async()=>({defaultModelId:'fixture'}),identity:async()=>({model:'fixture',fingerprint:'fixture'}),
 });
 const {botId,roomId}=await coordinator.bootstrap(user);
 const member=await coordinator.createMember({name:'评审助理',modelId:'fixture',requestId:randomUUID()},user);
 const agent={botId:member.bot.id,roomId:member.roomId};
 store.close();
 const file=join(root,'selected.json');
 const picker=async(kind:'team'|'rows')=>readSelectedPlugin(file,kind);
 initConfig(root,{version:1,brokerUrl:upstream.brokerUrl,kswarmUrl:upstream.kswarmUrl});
 let host=await startHost({root,upstream});
 const call=(route:string,value?:unknown)=>hostRequest(root,'kteam-main',route,value);
 const window=()=>createDesktopAPI(call,{nativeActions:{pickPluginManifest:picker}});
 return {root,window,agent,api:window(),assistant:{botId,roomId},call,select:(data:unknown)=>writeFileSync(file,JSON.stringify(data)),
  restart:async()=>{await host.close();host=await startHost({root,upstream});},
  close:async()=>{
   await host.close();
   if(old===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=old;
   await f.close();
  }};
}

test('independent packages survive owner restart, preserve only compatible links and invalidate grants across versions',async t=>{
 const f=await fixture();
 t.after(f.close);
 const {root,api,agent,assistant}=f,second=f.window();
 const companion=(route:string,value?:unknown)=>hostRequest(root,'kteam-companion',route,value);
 assert.ok(((await f.call('/v1/handshake')).capabilities as string[]).includes(teamPluginCapability));
 assert.ok(!((await companion('/v1/handshake')).capabilities as string[]).includes(teamPluginCapability));
 assert.ok(((await f.call('/v1/handshake')).capabilities as string[]).includes(officialPluginCapability));
 assert.ok(!((await companion('/v1/handshake')).capabilities as string[]).includes(officialPluginCapability));
 for(const sub of ['list','plan','commit','verify','dismiss','data','sources','query','compute','official','official-refresh','official-plan'])
  await assert.rejects(companion('/v1/app/team-plugins/'+sub,{}),/app_settings_forbidden/);
 assert.equal((await api.officialPlugins('local')).catalogRevision,0);
 await assert.rejects(api.officialPlugins('other' as any),/unknown_field/);
 await assert.rejects(api.previewOfficialPlugin({action:'install',id:'kteam.brief',expectedRevision:0,catalogRevision:0,source:'extra'} as any),/unknown_field/);
 await assert.rejects(api.previewOfficialPlugin({action:'install',id:'kteam.brief',expectedRevision:0,catalogRevision:0}),/team_plugin_changed/);
 for(const method of ['pickPluginManifest','readSelectedPlugin','teamPluginHttp'])
  await assert.rejects(dispatchDesktop(api,method,[]),/desktop_method_forbidden/);
 await assert.rejects(dispatchDesktop(api,'previewTeamPluginFile',[{path:'x.json'}]),/unknown_field/);
 await assert.rejects(api.previewTeamPlugin({action:'install',source:'{}',requestSource:'user'} as any),/unknown_field/);
 const before=(await api.listBotHeader(assistant))!;
 const native=open(before,before.layout.pinned[0]!);
 const invalid=await api.previewTeamPlugin({action:'install',source:JSON.stringify({...example,script:'blocked'})});
 assert.ok(invalid.ok&&!invalid.valid&&invalid.issues[0]?.reason.includes('script'));
 f.select(example);
 const file=review(await api.previewTeamPluginFile());
 const race=await plan(second,example);
 assert.equal((await api.teamPlugins()).plugins.length,0);
 await assert.rejects(second.commitTeamPlugin(file.proposal),/team_plugin_changed/);
 await assert.rejects(api.commitTeamPlugin({...file.proposal,digest:'other'}),/team_plugin_changed/);
 const saved=await api.commitTeamPlugin(file.proposal);
 assert.deepEqual(await api.commitTeamPlugin(file.proposal),saved);
 await assert.rejects(second.commitTeamPlugin(race.proposal),/team_plugin_changed/);
 await assert.rejects(api.openBotHeader(native),/bot_plugin_changed/);
 await assert.rejects(plan(api,example),/team_plugin_installed/);
 await assert.rejects(plan(api,{...example,name:'另一个名字'}),/team_plugin_version/);
 assert.equal(JSON.stringify(saved).includes('页面实现'),false);
 const view=await api.getBotPlugins(agent),menu=view.catalog.find((p:BotPluginDescription)=>p.id===example.id)!.menus[1]!;
 assert.equal(view.layout.entries.length,0);
 assert.deepEqual((await api.getBotPlugins(assistant)).layout,before.layout);
 await change(api,view,{entries:[menu],pinned:[menu.key]});
 const header=(await api.listBotHeader(agent))!,proof=open(header,menu.key),pageTarget=target(header,menu.key);
 await assert.rejects(api.verifyTeamPage(pageTarget),/bot_plugin_changed/);
 const page=await api.openBotHeader(proof);
 pageTarget.handle=page.handle;
 assert.ok(page.operation==='team_page'&&page.page.presentation==='panel');
 assert.equal(page.page.view.id,'costs');
 assert.equal(JSON.stringify(page).includes('people'),false);
 await assert.rejects(second.verifyTeamPage(pageTarget),/bot_plugin_changed/);
 await assert.rejects(api.importTeamData({...pageTarget,path:root} as any),/unknown_field/);
 await assert.rejects(api.teamPageSources(pageTarget),/bot_plugin_forbidden/);
 f.select([{days:1.5,item:'演示',step:'准备'}]);
 assert.equal((await api.importTeamData(pageTarget))!.rows[0]!.days,1.5);
 const next=structuredClone(example);
 next.version='1.1.0';next.contributes.views[1]!.sections.unshift({kind:'note',text:'更新成功'});
 const upgrade=await plan(second,next);
 assert.deepEqual(upgrade.retired,[]);
 const upgraded=await second.commitTeamPlugin(upgrade.proposal);
 assert.equal(upgraded.plugins[0]!.previousVersion,'1.0.0');
 await assert.rejects(api.verifyTeamPage(pageTarget),/bot_plugin_changed/);
 const updated=(await api.listBotHeader(agent))!;
 assert.deepEqual(updated.layout,header.layout);
 assert.notEqual(updated.scope,header.scope);
 assert.match(JSON.stringify(await api.openBotHeader(open(updated,menu.key))),/更新成功/);
 const rollback=review(await api.previewTeamPlugin({action:'rollback',id:example.id,expectedRevision:upgraded.revision}));
 await f.restart();
 await assert.rejects(api.commitTeamPlugin(rollback.proposal),/team_plugin_changed/);
 const later=f.window();
 const persisted=(await later.listBotHeader(agent))!;
 assert.deepEqual(persisted.layout,header.layout);
 assert.match(JSON.stringify(await later.openBotHeader(open(persisted,menu.key))),/更新成功/);
 const operate=async(action:'disable'|'enable'|'rollback'|'remove')=>{
  const proposal=review(await later.previewTeamPlugin({action,id:example.id,expectedRevision:(await later.teamPlugins()).revision}));
  return later.commitTeamPlugin(proposal.proposal);
 };
 const back=await operate('rollback');
 assert.equal(back.plugins[0]!.version,example.version);
 assert.deepEqual((await later.getBotPlugins(agent)).layout,header.layout);
 await assert.rejects(operate('rollback'),/team_plugin_changed/);
 const different=structuredClone(next);
 different.contributes.views[1]!.allowImport=false;
 const altered=await plan(later,different);
 assert.deepEqual(altered.retired,[menu.title]);
 await later.commitTeamPlugin(altered.proposal);
 assert.equal((await later.getBotPlugins(agent)).layout.entries.length,0);
 await operate('rollback');
 assert.equal((await later.getBotPlugins(agent)).layout.entries.length,0);
 await change(later,await later.getBotPlugins(agent),header.layout);
 await operate('disable');
 assert.equal((await later.getBotPlugins(agent)).catalog.some((p:BotPluginDescription)=>p.id===example.id),false);
 await operate('enable');
 assert.equal((await later.getBotPlugins(agent)).layout.entries.length,0);
 await change(later,await later.getBotPlugins(agent),header.layout);
 await operate('remove');
 assert.equal((await later.teamPlugins()).plugins.length,0);
 await later.commitTeamPlugin((await plan(later,example)).proposal);
 assert.equal((await later.getBotPlugins(agent)).layout.entries.length,0);
 assert.deepEqual((await later.getBotPlugins(assistant)).layout,before.layout);
});

test('a real, explicitly selected HTTP MCP source gets only the confirmed form fields once and cannot revive stale results',async t=>{
 const f=await fixture(),{api,agent}=f;
 t.after(f.close);
 const calls:Record<string,unknown>[]=[],auth=randomUUID(),headers:string[]=[];
 let mode:'read'|'write'|'extra'|'redirect'|'wait'|'bad'|'hold'='read',redirected=0;
 let signal!:()=>void,release!:()=>void,onHold!:()=>void,onCancel!:()=>void;
 const holding=new Promise<void>(resolve=>{onHold=resolve;}),cancelled=new Promise<void>(resolve=>{onCancel=resolve;});
 const sent=new Promise<void>(resolve=>{signal=resolve;}),pause=new Promise<void>(resolve=>{release=resolve;});
 const service=createServer(async(req,res)=>{
  if(req.url!=='/mcp'){redirected++;res.writeHead(404);res.end();return;}
  if(mode==='redirect'){res.writeHead(307,{location:'/elsewhere'});res.end();return;}
  headers.push(req.headers.authorization??'');
  let raw='';
  for await(const part of req)raw+=part;
  const request=JSON.parse(raw);
  calls.push(request);
  const reply=(result:unknown)=>{
   res.writeHead(200,{'content-type':'application/json; charset=utf-8'});
   res.end(JSON.stringify({jsonrpc:'2.0',id:request.id,result}));
  };
  switch(request.method){
   case 'initialize':return reply({protocolVersion:'2025-11-25',serverInfo:{name:'workload',version:'1.0.0'},capabilities:{tools:{}}});
   case 'notifications/initialized':res.writeHead(202);res.end();return;
   case 'tools/list':return reply({tools:[{name:'team_hours',annotations:{readOnlyHint:mode!=='write',destructiveHint:mode==='write'},
    _meta:{'kteam.app/page':'studio.hours.v1'},inputSchema:{type:'object',properties:{week:{type:'number'}},required:['week'],additionalProperties:false}}]});
   case 'tools/call':{
    if(mode==='hold'){res.once('close',onCancel);onHold();return;}
    if(mode==='wait'){signal();await pause;}
    if(mode==='bad')return reply({isError:true,content:[{type:'text',text:auth}]});
    return reply({content:[{type:'text',text:'not projected'}],structuredContent:{rows:[{
     step:'评审',item:'变更复查',days:2.5,...(mode==='extra'?{extra:'not allowed'}:{})
    }]}});
   }
  }
  res.writeHead(400);res.end();
 });
 await new Promise<void>(resolve=>service.listen(0,'127.0.0.1',resolve));
 t.after(()=>{release();service.closeAllConnections();service.close();});
 const address=service.address();assert.ok(address&&typeof address==='object');
 const server={name:'team-hours',type:'http',enabled:true,url:'http://127.0.0.1:'+address.port+'/mcp',headers:{Authorization:auth}};
 const settings=await api.integrationSettings();
 const configured=await api.saveIntegrationSettings({expectedRevision:settings.revision,section:'mcp',value:server});
 const id=Object.keys(configured.settings.mcp)[0]!;
 const m=structuredClone(example);
 m.id='studio.hours';m.provider={kind:'mcp',contract:'studio.hours.v1'};
 m.actions=[{id:'hours',operation:'team_hours',effect:'read',inputs:[{kind:'number',id:'week',label:'周次',required:true}]}];
 const data=m.contributes.views[1]!;
 delete data.rows;delete data.allowImport;
 data.read='hours';
 const review=await plan(api,m);
 assert.equal(review.candidate.contract,'studio.hours.v1');
 await api.commitTeamPlugin(review.proposal);
 const linked:BotPluginsView=await api.getBotPlugins(agent);
 const menu=linked.catalog.find(item=>item.id===m.id)!.menus[1]!;
 await change(api,linked,{entries:[menu],pinned:[menu.key]});
 const header=(await api.listBotHeader(agent))!,openMenu=open(header,menu.key),at=target(header,menu.key);
 const page=await api.openBotHeader(openMenu);
 at.handle=page.handle;
 assert.equal(page.page.query.action.operation,'team_hours');
 const request=async()=>{
  const options=await api.teamPageSources(at);
  assert.equal(options.sources.length,1);
  assert.equal(options.sources[0].id,id);
  assert.ok(!JSON.stringify(options).includes(auth)&&!JSON.stringify(options).includes('/mcp'));
  return {requestId:options.requestId,expectedRevision:options.revision,sourceId:id,target:at,values:{week:8}};
 };
 const input=await request();
 assert.equal(calls.length,0);
 await assert.rejects(api.queryTeamPage({...input,url:server.url}),/unknown_field/);
 await assert.rejects(api.queryTeamPage({...input,values:{week:8,conversation:'wrong'}}),/team_plugin_fields/);
 await assert.rejects(api.queryTeamPage(input),/team_source_changed/);
 await assert.rejects(api.queryTeamPage({...await request(),sourceId:'other'}),/team_source_changed/);
 assert.equal(calls.length,0);
 const clean=await request();
 const result=await api.queryTeamPage(clean);
 assert.deepEqual(result,{ok:true,rows:[{step:'评审',item:'变更复查',days:2.5}]});
 assert.deepEqual(calls.map(row=>row.method),['initialize','notifications/initialized','tools/list','tools/call']);
 assert.ok(headers.every(value=>value===auth));
 assert.deepEqual(calls[3]!.params,{name:'team_hours',arguments:{week:8}});
 assert.ok(!JSON.stringify(calls).includes(agent.botId)&&!JSON.stringify(calls).includes(agent.roomId));
 await assert.rejects(api.queryTeamPage(clean),/team_source_changed/);
 mode='write';
 await assert.rejects(api.queryTeamPage(await request()),/team_source_contract/);
 assert.equal(calls.filter(row=>row.method==='tools/call').length,1);
 mode='extra';
 await assert.rejects(api.queryTeamPage(await request()),/team_plugin_rows/);
 mode='redirect';
 await assert.rejects(api.queryTeamPage(await request()),/team_source_failed/);
 assert.equal(redirected,0);
 mode='bad';
 const failed=await request();
 await assert.rejects(api.queryTeamPage(failed),{message:'team_source_failed'});
 await assert.rejects(api.queryTeamPage(failed),/team_source_changed/);
 mode='hold';
 const aborted=assert.rejects(api.queryTeamPage(await request()),/team_source_failed|team_source_changed|bot_plugin_changed/);
 await holding;
 const closing=Date.now();
 await api.closeTeamPage(at);
 await Promise.all([cancelled,aborted]);
 assert.ok(Date.now()-closing<6000,'closing the page must abort promptly, before the 12s request timeout');
 await assert.rejects(api.verifyTeamPage(at),/bot_plugin_changed/);
 const again=await api.openBotHeader(openMenu);
 const old={...at};
 at.handle=again.handle;
 assert.notEqual(old.handle,at.handle);
 await api.closeTeamPage(old);
 assert.equal((await api.verifyTeamPage(at)).ok,true);
 const changed=await request();
 const config=await api.integrationSettings();
 const {headers:ignored,...connection}=server;
 await api.saveIntegrationSettings({section:'mcp',id,expectedRevision:config.revision,value:{...connection,name:'new-identity'}});
 await assert.rejects(api.queryTeamPage(changed),/team_source_changed/);
 mode='wait';
 const reply=api.queryTeamPage(await request());
 await sent;
 const other=f.window();
 await change(other,await other.getBotPlugins(agent),{entries:[],pinned:[]});
 release();
 await assert.rejects(reply,/bot_plugin_changed|team_source_changed/);
 assert.equal(calls.filter(row=>row.method==='tools/call').length,5);
});

test('local computation needs a current window and linked Bot, survives restart and can roll back without a server',async t=>{
 const f=await fixture();
 t.after(f.close);
 const {root,api,agent,assistant}=f;
 const header=await f.call('/v1/handshake');
 assert.ok((header.capabilities as string[]).includes(teamWasmCapability));
 const companion=await hostRequest(root,'kteam-companion','/v1/handshake');
 assert.ok(!(companion.capabilities as string[]).includes(teamWasmCapability));
 const template=wasmPluginGuide.example;
 const {id}=template,values={price:4.25,units:7};
 const basic:TeamManifest={...template,provider:{kind:'local'},contributes:{
  menus:template.contributes.menus,views:[{id:'quote',title:'报价测算',sections:[{kind:'note',text:'静态报价页'}]}],
 }};
 const provider={...wasmLibrary(),data:{quote:[{key:'bundled rows only'}]}};
 const plugin:TeamManifest={...template,version:'1.1.0',provider};
 const older=createDesktopAPI(async (route,value)=>{
  const response=await f.call(route,value);
  if(route==='/v1/handshake')return {...response,capabilities:(response.capabilities as string[]).filter(c=>c!==teamWasmCapability)};
  return response;
 });
 await assert.rejects(plan(older,plugin),/client_upgrade_required/);
 await assert.rejects(plan(api,{...plugin,provider:wasmLibrary('imports')}),/team_wasm_invalid/);
 assert.equal((await api.teamPlugins()).plugins.length,0);
 await api.commitTeamPlugin((await plan(api,basic)).proposal);
 const view=await api.getBotPlugins(agent);
 const menu=view.catalog.find((p:BotPluginDescription)=>p.id===id)!.menus[0]!,key=menu.key;
 const layout={entries:[menu],pinned:[key]};
 await change(api,view,layout);
 const activate=async(client:API)=>{
  const header=(await client.listBotHeader(agent))!;
  const surface=await client.openBotHeader(open(header,key));
  assert.ok(surface.operation==='team_page');
  assert.ok(!JSON.stringify(surface).includes('bundled rows only'));
  assert.ok(!JSON.stringify(surface).includes(provider.module));
  return {target:target(header,key,surface.handle),values};
 };
 const old=await activate(api);
 await assert.rejects(api.computeTeamPage(old),/bot_plugin_forbidden/);
 const proposal=await plan(api,plugin);
 assert.equal(proposal.candidate.wasm?.sha256,provider.sha256);
 assert.deepEqual(proposal.retired,[]);
 assert.ok(!JSON.stringify(proposal).includes(provider.module));
 const saved=await api.commitTeamPlugin(proposal.proposal);
 assert.deepEqual(await api.commitTeamPlugin(proposal.proposal),saved);
 assert.equal(saved.plugins[0]?.previousVersion,'1.0.0');
 assert.deepEqual((await api.getBotPlugins(agent)).layout,layout);
 assert.ok(!(await api.getBotPlugins(assistant)).layout.entries.some((e:{key:string})=>e.key===key));
 await assert.rejects(api.computeTeamPage(old),/bot_plugin_changed/);
 const args=await activate(api);
 const response=await dispatchDesktop(api,'computeTeamPage',[args]);
 assert.deepEqual(response,{ok:true,rows:[{name:'金额',amount:29.75}]});
 await assert.rejects(api.computeTeamPage({...args,values:{price:2}}),/team_plugin_fields/);
 await assert.rejects(api.computeTeamPage({...args,values:{price:-1,units:7}}),/team_plugin_fields/);
 await assert.rejects(api.computeTeamPage({...args,values:{price:1,units:1.5}}),/team_plugin_fields/);
 await assert.rejects(api.computeTeamPage({...args,values:{...values,roomId:assistant.roomId}}),/team_plugin_fields/);
 await assert.rejects(api.computeTeamPage({...args,target:{...args.target,...assistant}}),/bot_plugin_changed/);
 await assert.rejects(dispatchDesktop(api,'computeTeamPage',[{...args,module:provider.module}]),/unknown_field/);
 await assert.rejects(f.window().computeTeamPage(args),/bot_plugin_changed/);
 await assert.rejects(api.teamPageSources(args.target),/bot_plugin_forbidden/);
 await api.listBotHeader(assistant);
 await assert.rejects(api.computeTeamPage(args),/bot_plugin_changed/);
 await f.restart();
 const later=f.window();
 assert.deepEqual(await later.computeTeamPage(await activate(later)),response);
 const back=review(await later.previewTeamPlugin({action:'rollback',id,expectedRevision:(await later.teamPlugins()).revision}));
 assert.deepEqual(back.retired,[]);
 await later.commitTeamPlugin(back.proposal);
 assert.deepEqual((await later.getBotPlugins(agent)).layout,layout);
 await assert.rejects(later.computeTeamPage(await activate(later)),/bot_plugin_forbidden/);
 const slow=await plan(later,{...plugin,provider:wasmLibrary('spin')});
 await later.commitTeamPlugin(slow.proposal);
 const active=await activate(later);
 const pair=[later.computeTeamPage(active),later.computeTeamPage(active)];
 const observed=Promise.allSettled(pair);
 await assert.rejects(Promise.race(pair),/team_wasm_busy/);
 await later.closeTeamPage(active.target);
 const rejected=await observed;
 assert.ok(rejected.every(r=>r.status==='rejected'));
 assert.ok(rejected.some(r=>r.status==='rejected'&&/team_plugin_changed|bot_plugin_changed/.test(String(r.reason))));
 await later.commitTeamPlugin((await plan(later,{...plugin,version:'1.2.0'})).proposal);
 assert.deepEqual(await later.computeTeamPage(await activate(later)),response);
});
