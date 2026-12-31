import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {test} from 'node:test';
import {createDesktopAPI} from '../desktop/semantic-api.js';
import {botHeaderCapability,botPluginChange,type BotPluginsView,type BotPluginLayout} from '../src/protocol/bot-plugins.js';
import {BotPlugins} from '../src/service/bot-plugins.js';
import nativeManifest from '../src/plugins/official/brief/manifest.json' with {type:'json'};
import {hostRequest} from '../src/service/client.js';
import {initConfig} from '../src/service/config.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {startHost} from '../src/service/server.js';
import {TeamStore} from '../src/service/team-store.js';
import {realUpstreams} from './helpers/real-upstreams.js';

const models={catalog:async()=>({defaultModelId:'fixture'}),identity:async()=>({model:'fixture',fingerprint:'fixture'})};
const user={requestSource:'user'};
const open=(view:BotPluginsView,key=view.layout.pinned[0]!)=>({
 instanceId:view.instanceId,ownerEpoch:view.ownerEpoch,botId:view.botId,roomId:view.roomId,reference:view.references[key]!
});
const empty={entries:[],pinned:[]};
const create=async(f:Awaited<ReturnType<typeof realUpstreams>>,store:TeamStore)=>{
 const coordinator=new TeamCoordinator(f.upstream,store,1,models);
 const {roomId,botId}=await coordinator.bootstrap(user);
 const member=await coordinator.createMember({name:'项目助理',modelId:'fixture',requestId:randomUUID()},user);
 const target={botId:member.bot.id,roomId:member.roomId};
 const assistantDirect=await coordinator.direct(botId,user);
 const second=await coordinator.newConversation({botId:target.botId,requestId:randomUUID()},user);
 const group=await coordinator.createGroup({title:'协作小组',memberAgentIds:[botId,target.botId],requestId:randomUUID()},user);
 return {assistant:{roomId,botId},assistantDirect:{botId,roomId:assistantDirect.roomId},target,other:{botId:target.botId,roomId:second.roomId},group};
};

test('official plugins use real Bot and room membership, explicit previews, independent layouts and restart-safe revisions',async()=>{
 const f=await realUpstreams(),{root}=f,upstream=f.upstream.options;
 let host:Awaited<ReturnType<typeof startHost>>|undefined;
 const store=new TeamStore(root);
 try{
  const {assistant,assistantDirect,target,other,group}=await create(f,store);
  store.close();
  initConfig(root,{version:1,brokerUrl:upstream.brokerUrl,kswarmUrl:upstream.kswarmUrl});
  host=await startHost({root,upstream});
  const call=(route:string,value?:unknown)=>hostRequest(root,'kteam-main',route,value);
  let windowId='';
  const api=createDesktopAPI((path,value)=>{
   if(path.endsWith('/header'))windowId=(value as {windowId:string}).windowId;
   return call(path,value);
  }),secondWindow=createDesktopAPI(call);
  const headers=async(input:typeof assistant):Promise<BotPluginsView>=>(await api.listBotHeader(input))!;
  const preview=async(view:BotPluginsView,layout:BotPluginLayout)=>{
   const input=botPluginChange(view,layout,randomUUID()),result=await api.previewBotPluginChange(input);
   return {...input,previewId:result.previewId};
  };
  const main=await call('/v1/handshake'),companion=await hostRequest(root,'kteam-companion','/v1/handshake');
  assert.ok((main.capabilities as string[]).includes(botHeaderCapability));
  assert.ok(!(companion.capabilities as string[]).includes(botHeaderCapability));
  for(const action of ['view','header','preview','apply','open']){
   await assert.rejects(hostRequest(root,'kteam-companion','/v1/app/bot-plugins/'+action,assistant),/app_settings_forbidden/);
  }
  assert.deepEqual((await api.plugins()).plugins,[]);
  await assert.rejects(api.previewPlugin({manifest:nativeManifest}),/unknown_field|plugin_manifest_version/);
  await assert.rejects(api.getBotPlugins({...assistant,requestSource:'user'} as any),/unknown_field/);
  await assert.rejects(api.getBotPlugins({...assistant,roomId:target.roomId}),/bot_plugin_forbidden/);
  await assert.rejects(headers({...target,roomId:group.room.roomId}),/bot_plugin_forbidden/);
  assert.notEqual(assistantDirect.roomId,assistant.roomId);
  const directMenu=await headers(assistantDirect);
  assert.equal((await api.openBotHeader(open(directMenu))).operation,'brief_today');
  const initial=await headers(assistant);
  assert.deepEqual(directMenu.layout,initial.layout);
  assert.notEqual(directMenu.scope,initial.scope);
  await assert.rejects(call('/v1/app/bot-plugins/open',{windowId,...open(initial),roomId:assistantDirect.roomId}),/bot_plugin_changed/);
  assert.deepEqual(initial.layout.entries.map(item=>item.title),['简报','本体星云']);
  assert.equal((await api.openBotHeader(open(initial))).operation,'brief_today');
  const nebulaKey=initial.layout.pinned[1]!;
  assert.equal((await api.openBotHeader(open(initial,nebulaKey))).operation,'knowledge_nebula');
  await assert.rejects(api.openBotHeader({...open(initial),operation:'brief_today'} as any),/unknown_field/);
  await assert.rejects(call('/v1/app/bot-plugins/open',{windowId,...open(initial),...target}),/bot_plugin_changed/);
  await assert.rejects(call('/v1/app/bot-plugins/open',{windowId:randomUUID(),...open(initial)}),/bot_plugin_changed/);
  const secondHeader=await secondWindow.listBotHeader(assistant);
  assert.equal((await secondWindow.openBotHeader(open(secondHeader!))).operation,'brief_today');
  assert.equal((await api.openBotHeader(open(initial))).operation,'brief_today');
  const first=await api.getBotPlugins({botId:target.botId});
  assert.deepEqual(first.layout,empty);
  assert.deepEqual(first.references,{});
  const entry={...initial.layout.entries[1]!,title:'知识关系',icon:'book' as const};
  const layout={entries:[entry],pinned:[entry.key]};
  const proposal=await preview(first,layout);
  await assert.rejects(api.applyBotPluginChange({...proposal,layout:empty}),/bot_plugin_changed/);
  await assert.rejects(api.applyBotPluginChange({...proposal,...assistant}),/bot_plugin_changed/);
  const race=await preview(first,initial.layout);
  const result=await api.applyBotPluginChange(proposal);
  assert.equal(result.revision,1);
  assert.deepEqual(await api.applyBotPluginChange(proposal),result);
  await assert.rejects(api.applyBotPluginChange({...proposal,layout:empty}),/bot_plugin_changed/);
  await assert.rejects(secondWindow.applyBotPluginChange(race),/bot_plugin_changed/);
  const alternate=await headers(other);
  assert.deepEqual(alternate.layout,layout);
  assert.equal((await api.openBotHeader(open(alternate))).operation,'knowledge_nebula');
  await assert.rejects(api.openBotHeader(open(initial)),/bot_plugin_changed/);
  await api.listBotHeader(null);
  await assert.rejects(api.openBotHeader(open(alternate)),/bot_plugin_changed/);
  const returned=await headers(other);
  assert.notEqual(open(returned).reference,open(alternate).reference);
  await assert.rejects(call('/v1/app/bot-plugins/open',{windowId,...open(alternate)}),/bot_plugin_changed/);
  const unpinned=await preview(returned,{entries:[entry],pinned:[]});
  await secondWindow.applyBotPluginChange(unpinned);
  await assert.rejects(api.openBotHeader(open(returned)),/bot_plugin_changed/);
  const overflow=await headers(target);
  assert.deepEqual(overflow.layout.pinned,[]);
  assert.equal((await api.openBotHeader(open(overflow,entry.key))).operation,'knowledge_nebula');
  const defaults=await headers(assistant);
  assert.deepEqual(defaults.layout,initial.layout);
  await api.applyBotPluginChange(await preview(defaults,empty));
  assert.deepEqual((await api.getBotPlugins(assistantDirect)).layout,empty);
  await assert.rejects(call('/v1/app/bot-plugins/open',{windowId,...open(defaults)}),/bot_plugin_changed/);
  const pending=await preview(overflow,empty);
  await host.close();host=undefined;
  host=await startHost({root,upstream});
  await assert.rejects(api.applyBotPluginChange(pending),/bot_plugin_changed/);
  assert.deepEqual((await headers(assistant)).layout,empty);
  const restored=await headers(other);
  assert.deepEqual(restored.layout,{entries:[entry],pinned:[]});
  assert.equal(restored.revision,2);
  await api.applyBotPluginChange(await preview(restored,empty));
  assert.deepEqual((await headers(target)).layout,empty);
 }finally{try{store.close();}catch{}await host?.close();await f.close();}
});

test('an active header fails closed on expiry, deleted conversation and a changed room binding',async()=>{
 const f=await realUpstreams(),store=new TeamStore(f.root);
 try{
  const {assistant,target}=await create(f,store);
  let clock=0;
  const stamp={instanceId:randomUUID(),ownerEpoch:1},windowId=randomUUID();
  const service=new BotPlugins(store,f.upstream,stamp,()=>clock);
  const initial=await service.list({...assistant,...stamp,windowId},true);
  const request=botPluginChange(initial,empty,randomUUID()),preview=await service.preview(request);
  clock+=6*60_000;
  await assert.rejects(service.apply({...request,previewId:preview.previewId}),/bot_plugin_changed/);
  await assert.rejects(service.open({windowId,...open(initial)}),/bot_plugin_expired/);
  const fresh=await service.list({...assistant,...stamp,windowId},true);
  store.setState('deleted-conversation:'+assistant.roomId,true);
  await assert.rejects(service.open({windowId,...open(fresh)}),/bot_plugin_forbidden/);
  store.setState('deleted-conversation:'+assistant.roomId,false);
  assert.equal((await f.kswarmRequest('/agents/'+assistant.botId+'/archive','POST',{})).status,200);
  await assert.rejects(service.open({windowId,...open(fresh)}),/bot_plugin_forbidden/);
  assert.equal((await f.kswarmRequest('/agents/'+assistant.botId+'/restore','POST',{})).status,200);
  const binding=store.state('conversation:'+assistant.roomId);
  store.setState('conversation:'+assistant.roomId,{...binding,members:[{botId:target.botId}]});
  await assert.rejects(service.open({windowId,...open(fresh)}),/bot_plugin_forbidden/);
 }finally{store.close();await f.close();}
});
