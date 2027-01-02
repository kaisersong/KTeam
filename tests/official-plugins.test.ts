import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {createHash,generateKeyPairSync,sign} from 'node:crypto';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {OfficialFeed} from '../src/plugins/official/feed.js';
import {releaseAsset,trustedRedirect} from '../src/plugins/official/download.js';
import {readWorkspace} from '../src/plugins/official/workspace.js';
import {officialPlugins} from '../src/plugins/official/catalog.js';
import brief from '../src/plugins/official/brief/manifest.json' with {type:'json'};
import nebula from '../src/plugins/official/nebula/manifest.json' with {type:'json'};
import {canonical} from '../src/protocol/json.js';
import {comparePluginVersions,type OfficialRelease,type OfficialId} from '../src/protocol/official-plugins.js';
import type {TeamChange,TeamProposal} from '../src/protocol/team-plugins.js';
import type {DailySourceKind} from '../src/protocol/assistant-daily-types.js';
import {TeamPlugins} from '../src/service/team-plugins.js';
import {TeamStore} from '../src/service/team-store.js';
import {privateTempDir} from './helpers/private-temp.js';
import {wasmLibrary} from './helpers/team-wasm.js';
import {wasmPluginGuide} from '../desktop/wasm-plugin-guide.js';
import {agendaItems} from '../desktop/renderer/src/plugins/official/agenda-items.js';

const identity=generateKeyPairSync('ed25519');
const sha=(text:string)=>createHash('sha256').update(text).digest('hex');
const receipt=(revision:number,plugins:OfficialRelease[])=>{
 const registry={format:1,revision,plugins};
 return JSON.stringify({registry,signature:sign(null,Buffer.from(canonical(registry)),identity.privateKey).toString('base64')});
};
const stamp={ownerEpoch:2,instanceId:'host'},proof={...stamp,windowId:'desktop'};
const agenda={
 kind:'agenda',empty:'暂无事项',fields:['source','deadline'],filters:[{title:'全部',match:'all'}],
 tabs:[{title:'安排',blocks:[
  {kind:'next',title:'低优先级',limit:10,order:'source'},{kind:'urgent',title:'待回复',limit:1,order:'deadline'},
  {kind:'watches'},{kind:'settings'},{kind:'team',title:'团队'},
  {kind:'history',title:'历史',slots:['evening','midday','morning']}
 ]}]
};
const graph={kind:'graph',empty:'添加来源',actions:['snapshot','sources'],scenes:[
 {mode:'topics',title:'全部主题',kinds:['topic','message','meeting','document','tag']},
 {mode:'people',title:'共同参与',filter:'all'}
]};
const native=(app:typeof brief,workspace:unknown,version='1.1.0')=>({...app,version,contributes:{...app.contributes,
 views:app.contributes.views.map(({id,title,read})=>({id,title,read,workspace}))}});
function review(version:string,provider=wasmLibrary()){
 const template=wasmPluginGuide.example;
 return {...template,id:'delivery.changes',version,name:'版本评审',provider,contributes:{
  menus:[{...template.contributes.menus[0]!,title:'版本评审',id:'review',view:'review',presentation:'dialog',icon:'review'}],
  views:[{...template.contributes.views[0]!,title:'版本评审',id:'review',
   compute:{...template.contributes.views[0]!.compute,defaults:{price:4,units:7}}}]
 }};
}
const entry=(manifest:{id:string;version:string}):OfficialRelease=>({
 id:manifest.id as OfficialId,version:manifest.version,api:1,summary:'插件说明',changes:'新增一个视图',
 sha256:sha(canonical(manifest)),bytes:Buffer.byteLength(canonical(manifest))
});

test('official discovery pins host, signatures, paths and monotonic versions',()=>{
 const feed=new OfficialFeed(identity.publicKey);
 const m=native(brief,agenda),first=entry(m),original=receipt(1,[first]);
 assert.equal(feed.verify(original,'kteam.brief',m).version,'1.1.0');
 assert.throws(()=>new OfficialFeed().read(original),/official_catalog_invalid/);
 assert.throws(()=>feed.read(original.replace('插件说明','已被替换')),/official_catalog_invalid/);
 assert.throws(()=>feed.read(original.replace('"format":','"format":1,"format":')),/official_catalog_invalid/);
 assert.throws(()=>feed.read(receipt(1,[first,first])),/official_catalog_invalid/);
 assert.throws(()=>feed.verify(original,'kteam.nebula',m),/official_package_invalid/);
 assert.throws(()=>feed.verify(original,'kteam.brief',{...m,name:'其他'}),/official_package_invalid/);
 const other=entry(native(nebula,graph));
 const next=receipt(2,[first,other]);
 feed.checkUpdate(original,next);
 feed.checkUpdate(next,next);
 for(const bad of [original,receipt(2,[first]),receipt(3,[other]),receipt(3,[{...first,version:'1.0.9'},other]),
  receipt(3,[{...first,sha256:other.sha256},other])])assert.throws(()=>feed.checkUpdate(next,bad),/official_catalog_invalid/);
 assert.ok(comparePluginVersions('1.10.0','1.9.9')>0);
 const url=new URL(releaseAsset());
 assert.equal(trustedRedirect(url,releaseAsset(first)).pathname,'/kaisersong/KTeam-Plugins/releases/download/brief-v1.1.0/brief.kteam');
 for(const path of ['http://github.com/kaisersong/KTeam-Plugins/releases/download/brief','https://github.com/other/project',
  'https://user@release-assets.githubusercontent.com/','https://github.com.invalid/','https://127.0.0.1/',
  'https://release-assets.githubusercontent.com:8000/','file:///example'])assert.throws(()=>trustedRedirect(url,path));
 assert.throws(()=>releaseAsset({...first,version:'../escape'}));
});

test('signed workspaces cannot substitute capabilities or inject extra controls',()=>{
 const valid=native(brief,agenda),other=native(nebula,graph);
 assert.deepEqual(readWorkspace('kteam.brief',valid),agenda);
 assert.deepEqual(readWorkspace('kteam.nebula',other),graph);
 for(const invalid of [other,native(brief,graph),{...valid,url:'file:unavailable'},
  {...valid,provider:other.provider},{...valid,actions:other.actions},{...valid,contributes:other.contributes},
  native(brief,{...agenda,fields:['source','secret']}),native(brief,{...agenda,tabs:[...agenda.tabs,...agenda.tabs]}),
  native(brief,{...agenda,filters:[{title:'回复',match:'message'}]})]){
  assert.throws(()=>readWorkspace('kteam.brief',invalid),/invalid_official_plugin/);
 }
 for(const invalid of [{...graph,actions:['snapshot','write']},{...graph,scenes:graph.scenes.slice(1)},{...graph,html:'extra'}])
  assert.throws(()=>readWorkspace('kteam.nebula',native(nebula,invalid)),/invalid_official_plugin/);
});

test('agenda sorts a projection without losing urgent items or changing source order',()=>{
 const source=(kind:DailySourceKind)=>({label:'日常',kind,id:'select',account:'account',revision:'1'});
 const rows=[
  {urgent:true,source:source('enterprise-message')},{urgent:true,deadline:21,source:source('yzj-calendar')},
  {urgent:true,deadline:12,source:source('yzj-message')},{urgent:false,source:source('mail')}
 ];
 const rule={kind:'urgent',order:'deadline',limit:1,title:'优先处理'} as const;
 assert.deepEqual(agendaItems(rows,rule,'message'),[rows[2],rows[0]]);
 assert.deepEqual(agendaItems(rows,rule,'calendar'),[rows[1]]);
 assert.deepEqual(agendaItems(rows,rule,'all'),[rows[2],rows[1],rows[0]]);
 assert.deepEqual(agendaItems(rows,{...rule,kind:'next'},'mail'),[rows[3]]);
 assert.equal(rows[0]?.source.kind,'enterprise-message');
});
// Test-only signing authority, real loopback responses and on-disk store. Production discovery
// is exercised separately by scripts/check-official-plugins.mjs against the published repository.
async function fixture(t:TestContext){
 const root=privateTempDir(join(tmpdir(),'kt-official-'));
 const files=new Map<string,string>();
 const server=createServer((req,res)=>{
  const file=files.get(req.url!.slice(1));
  res.writeHead(file?200:404);res.end(file);
 });
 server.listen(0,'127.0.0.1');await once(server,'listening');
 const address=server.address();
 assert.ok(address&&typeof address!=='string');
 const feed=new OfficialFeed(identity.publicKey,async(item,signal)=>{
  const res=await fetch('http://127.0.0.1:'+address.port+'/'+(item?.id??'catalog'),{signal});
  if(!res.ok)throw new Error('unavailable');
  return Buffer.from(await res.arrayBuffer());
 });
 let store=new TeamStore(root),now=1;
 const start=()=>new TeamPlugins(store,stamp,()=>now,()=>{},feed);
 let host=start();
 t.after(()=>{
  host.wasm.close();store.close();server.close();server.closeAllConnections();rmSync(root,{recursive:true,force:true});
 });
 const list=(refresh=false)=>host.officialList(proof,refresh);
 const publish=async(revision:number,...manifests:{id:string;version:string}[])=>{
  for(const m of manifests)files.set(m.id,canonical(m));
  files.set('catalog',receipt(revision,manifests.map(entry)));
  return list(true);
 };
 const plan=async(id:OfficialId,action:TeamChange='install')=>{
  const {revision:expectedRevision,catalogRevision}=await list();
  return host.officialPlan({...proof,id,action,expectedRevision,catalogRevision});
 };
 const commit=(proposal:TeamProposal)=>host.commit({...proposal,windowId:proof.windowId});
 return {get host(){return host;},list,publish,plan,commit,files,expire:()=>{now+=300001;},
  restart(){host.wasm.close();store.close();store=new TeamStore(root);host=start();},
  apply:async(id:OfficialId,action:TeamChange='install')=>commit((await plan(id,action)).proposal)};
}

test('downloads are reviewed per window, committed atomically, persisted and never silently downgraded',async t=>{
 const f=await fixture(t);
 const m=native(brief,agenda),n=native(nebula,graph);
 const id='kteam.brief',key=id+'/today';
 const original=officialPlugins.routes.get(key)!.digest;
 const current=()=>f.host.catalog().routes.get(key);
 const initial=await f.publish(1,m,n);
 assert.equal(initial.plugins[0]?.installed?.source,'bundled');
 await assert.rejects(f.host.officialPlan({...proof,action:'install',id,expectedRevision:0,catalogRevision:1,url:'invalid'}),/unknown_field/);
 await assert.rejects(f.host.officialPlan({...proof,action:'install',id:'studio.local',expectedRevision:0,catalogRevision:1}),/team_plugin_changed/);
 await assert.rejects(f.host.officialPlan({...proof,action:'install',id,expectedRevision:-1,catalogRevision:1}),/team_plugin_changed/);
 assert.equal((await f.host.plan({...proof,action:'install',manifest:m})).valid,false);
 const good=f.files.get(id)!;
 f.files.set(id,good+' ');
 await assert.rejects(f.plan(id),/official_package_invalid/);
 f.files.set(id,good);
 const old=await f.plan(id);
 assert.equal(current()?.digest,original);
 assert.throws(()=>f.host.commit({...old.proposal,windowId:'other'}),/team_plugin_changed/);
 assert.throws(()=>f.commit({...old.proposal,digest:'wrong'}),/team_plugin_changed/);
 f.expire();assert.throws(()=>f.commit(old.proposal),/team_plugin_changed/);
 const stale=await f.plan(id);
 const b=native(brief,{...agenda,empty:'新页面'},'1.2.0');
 await f.publish(2,b,n);
 assert.throws(()=>f.commit(stale.proposal),/team_plugin_changed/);
 const next=await f.plan(id),race=await f.plan('kteam.nebula');
 const saved=f.commit(next.proposal);
 assert.deepEqual(f.commit(next.proposal),saved);
 assert.throws(()=>f.commit(race.proposal),/team_plugin_changed/);
 assert.equal(current()?.digest,original);
 assert.deepEqual(current(),{operation:'brief_today',digest:original,workspace:{...agenda,empty:'新页面'}});
 await f.apply('kteam.nebula');
 await assert.rejects(f.publish(1,m,n),/official_catalog_invalid/);
 f.files.clear();
 f.restart();
 assert.equal((await f.list()).catalogRevision,2);
 await assert.rejects(f.list(true),/unavailable/);
 assert.equal((await f.list()).plugins[0]?.installed?.version,'1.2.0');
 await f.apply(id,'rollback');
 assert.equal((await f.list()).plugins[0]?.installed?.source,'bundled');
 await assert.rejects(f.plan(id,'rollback'),/team_plugin_changed/);
 await f.publish(3,b,n);
 await f.apply(id);
 const newer=native(brief,agenda,'1.2.1');
 await f.publish(4,newer,n);
 await f.apply(id);
 await f.apply(id,'rollback');
 assert.equal((await f.list()).plugins[0]?.installed?.version,'1.2.0');
 assert.equal(current()?.digest,original);
 await f.apply(id,'disable');assert.equal(current(),undefined);
 await f.apply(id,'enable');assert.notEqual(current()?.digest,original);
 await f.apply(id,'remove');f.restart();assert.equal(current(),undefined);
 await f.apply(id);assert.notEqual(current()?.digest,original);
 const blocked={...entry(newer),api:2,version:'2.0.0'};
 f.files.set('catalog',receipt(5,[blocked,entry(n)]));
 await f.list(true);
 await assert.rejects(f.plan(id),/client_upgrade_required/);
 assert.equal((await f.list()).plugins[0]?.installed?.version,'1.2.1');
});

test('a local package cannot impersonate or take over an official module, even on migration and rollback',async t=>{
 const f=await fixture(t),id='delivery.changes',key=id+'/review';
 const pageSource=()=>{
  const route=f.host.catalog().routes.get(key);
  assert.ok(route?.operation==='team_page');
  return route.page.official;
 };
 const claimed=await f.host.plan({...proof,action:'install',manifest:{...review('1.0.0'),official:'verified'}});
 assert.equal(claimed.valid,false);
 const local=await f.host.plan({...proof,action:'install',manifest:review('1.0.0')});
 assert.ok(local.valid);f.commit(local.proposal);
 assert.equal(pageSource(),undefined);
 const link=f.host.catalog().routes.get(key)?.digest;
 assert.ok(link);
 await f.publish(1,review('1.1.0'));
 assert.equal((await f.list()).plugins[2]?.installed?.source,'local');
 const plan=await f.plan(id);
 assert.equal(plan.current?.official,undefined);
 assert.equal(plan.candidate.official,'verified');
 assert.deepEqual(plan.retired,[]);
 f.commit(plan.proposal);
 f.restart();
 assert.equal(pageSource(),'verified');
 assert.equal(f.host.catalog().routes.get(key)?.digest,link);
 assert.equal((await f.list()).plugins[2]?.installed?.source,'verified');
 await assert.rejects(f.host.plan({...proof,action:'install',manifest:review('2.0.0')}),/official_plugin_managed/);
 await assert.rejects(f.host.plan({...proof,action:'remove',id,expectedRevision:2}),/official_plugin_managed/);
 await f.publish(2,review('1.2.0',wasmLibrary('imports')));
 await assert.rejects(f.plan(id),/team_wasm_invalid/);
 assert.equal((await f.list()).plugins[2]?.installed?.version,'1.1.0');
 await f.apply(id,'rollback');
 assert.equal((await f.list()).plugins[2]?.installed?.source,'local');
 assert.equal(pageSource(),undefined);
 assert.equal(f.host.catalog().routes.get(key)?.digest,link);
 await f.publish(3,review('1.3.0'));
 await f.apply(id);
 await f.apply(id,'remove');
 assert.equal(f.host.catalog().routes.has(key),false);
 const same=await f.host.plan({...proof,action:'install',manifest:review('1.3.0')});
 assert.ok(same.valid);f.commit(same.proposal);
 assert.equal(pageSource(),undefined);
 assert.equal((await f.list()).plugins[2]?.installed?.source,'local');
 await f.apply(id);
 assert.equal(pageSource(),'verified');
 assert.equal((await f.list()).plugins[2]?.installed?.source,'verified');
 assert.equal((await f.list()).plugins[2]?.installed?.previousVersion,undefined);
 await f.apply(id,'remove');
 const conflicting=await f.host.plan({...proof,action:'install',manifest:{...review('1.3.0'),name:'同号本地包'}});
 assert.ok(conflicting.valid);f.commit(conflicting.proposal);
 await assert.rejects(f.plan(id),/official_plugin_conflict/);
 assert.equal((await f.list()).plugins[2]?.installed?.source,'local');
});
