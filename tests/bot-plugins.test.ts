import {test} from 'node:test';
import assert from 'node:assert/strict';
import {API_VERSION,SCHEMA_VERSION} from '../src/service/api-version.js';
import {compileOfficialPlugins,initialBotLayout,officialPlugins,validateBotLayout} from '../src/plugins/official/catalog.js';
import brief from '../src/plugins/official/brief/manifest.json' with {type:'json'};
import {botHeaderCapability,visibleBotMenus,type BotPluginLayout} from '../src/protocol/bot-plugins.js';
import {botPluginAPI} from '../desktop/bot-plugin-api.js';

const source={id:brief.id,contract:'assistant.brief.v1',operation:'brief_today' as const,manifest:brief};

test('the native catalog resolves only reviewed read operations and rejects executable or ambiguous declarations',()=>{
 const compile=(manifest:unknown)=>compileOfficialPlugins([{...source,manifest}]);
 const menu=brief.contributes.menus[0]!;
 assert.deepEqual([...compile(brief).routes.keys()],['kteam.brief/today']);
 assert.throws(()=>compileOfficialPlugins([source,source]),/invalid_official_plugin/);
 for(const entry of [
  {id:'other.package'},{id:'kteam.other'},{manifestVersion:1},{hostApi:2},{script:'not-allowed'},{botId:'bot'},
  {provider:{kind:'host',contract:'knowledge.nebula.v1'}},
  {actions:[{id:'read',operation:'brief_today',effect:'write'}]},
  {actions:[{id:'read',operation:'knowledge_nebula',effect:'read'}]},
 ])assert.throws(()=>compile({...brief,...entry}),/invalid_official_plugin/);
 for(const entries of [
  [menu,menu],[menu,{...menu,id:'other',title:'复制'}],
  ...[{title:'更 多'},{title:'ＳＥＴＴＩＮＧＳ'},{title:'会话详情'},{title:'简\u202e报'},{title:'\u3164'},
   {pinned:true},{icon:'https://invalid.example/icon.svg'},{slot:'message.menu'},{view:'unknown'},{callback:'call'},
   {url:'file:///home'},{operation:'knowledge_nebula'},{presentation:'script'}].map(patch=>[{...menu,...patch}]),
 ])assert.throws(()=>compile({...brief,contributes:{...brief.contributes,menus:entries}}),/invalid_official_plugin/);
 const updated=compile({...brief,version:'1.0.1'});
 assert.notEqual(updated.digest,compile(brief).digest);
});

test('only linked menus can be pinned, no system aliases or user-defined routing can be persisted',()=>{
 const {entries,pinned}=initialBotLayout(true),first=entries[0]!,second=entries[1]!;
 assert.equal(officialPlugins.catalog.length,2);
 assert.deepEqual(validateBotLayout({entries,pinned}),{entries,pinned});
 assert.deepEqual(initialBotLayout(false),{entries:[],pinned:[]});
 for(const patch of [
  {key:'unknown/item'},{title:'更多'},{title:'语 音'},{title:'ＭＯＲＥ'},{title:'x'.repeat(17)},{title:'简\u200b报'},
  {title:second.title},{title:' '},{icon:'file'},{url:'https://example.invalid'},{view:'other'},{operation:'run'},{botId:'other'},
 ])assert.throws(()=>validateBotLayout({entries:[{...first,...patch}],pinned:[]}),/invalid_bot_plugin_layout/);
 for(const layout of [
  {entries,pinned,requestSource:'user'},{entries:[first],pinned},{entries,pinned:[...pinned,first.key]},
  {entries:[first,first],pinned:[]},{entries:[{...first,title:'My Item'},{...second,title:'ＭＹＩＴＥＭ'}],pinned:[]}
 ])assert.throws(()=>validateBotLayout(layout),/invalid_bot_plugin_layout/);
});

test('window width, duplicate icons and the three-pin cap never delete or reorder an association',()=>{
 const entries:BotPluginLayout['entries']=['chart','chart','book','calendar','ticket'].map((icon,i)=>({
  icon:icon as BotPluginLayout['entries'][number]['icon'],key:String(i),title:'入口'+i
 }));
 const layout={entries,pinned:['1','0','4','3','2']};
 assert.deepEqual(visibleBotMenus(layout,0),[]);
 assert.deepEqual(visibleBotMenus(layout,2).map(entry=>entry.key),['1','4']);
 assert.deepEqual(visibleBotMenus(layout,6).map(entry=>entry.key),['1','4','3']);
 assert.deepEqual(layout.pinned,['1','0','4','3','2']);
 assert.equal(layout.entries.length,5);
});

test('desktop refuses a missing capability, wrong principal, read-only host or changed generation before dispatch',async()=>{
 const valid={product:'KTeam',clientId:'kteam-main',access:'read_write',apiVersion:API_VERSION,schemaVersion:SCHEMA_VERSION,
  ownerEpoch:1,instanceId:'instance',capabilities:[botHeaderCapability]};
 for(const patch of [
  {clientId:'kteam-companion'},{apiVersion:-1},{schemaVersion:0},{access:'read_only'},{ownerEpoch:undefined},
  {instanceId:''},{capabilities:[]},{capabilities:'bot_header_v1'},
 ]){
  const api=botPluginAPI(async path=>{assert.equal(path,'/v1/handshake');return {...valid,...patch};});
  await assert.rejects(api.listBotHeader({roomId:'r',botId:'b'}),/client_upgrade_required/);
 }
 const api=botPluginAPI(async path=>{assert.equal(path,'/v1/handshake');return valid;});
 await assert.rejects(api.previewBotPluginChange({...valid,ownerEpoch:2} as any),/bot_plugin_changed/);
 await assert.rejects(api.getBotPlugins({botId:'b',windowId:'forged'} as any),/unknown_field/);
});
