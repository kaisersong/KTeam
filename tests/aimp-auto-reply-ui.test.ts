import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {createElement} from 'react';
import {withClickDom} from './helpers/react-act-dom.js';
import {privateTempDir} from './helpers/private-temp.js';
import type {AimpLetter,NetworkAction,NetworkContact,NetworkView} from '../src/protocol/aimp-network.js';
import {aimpMailLabel,autoReplyRefreshMs,canAutoReply} from '../desktop/renderer/src/aimp-feedback.js';

const self='desk@me.aimp.space',first='alpha@peer.aimp.space',second='beta@peer.aimp.space';
const contact:NetworkContact={handle:'peer',agents:[first,second],grants:[
 {mine:true,peer:'peer',agent:'desk',address:self,tier:'L2'},
 {mine:false,peer:'peer',agent:'alpha',address:first,tier:'L3'},
 {mine:false,peer:'peer',agent:'beta',address:second,tier:'L1'},
]};

test('auto reply requires grants for this pair of addresses in both directions',()=>{
 assert.ok(canAutoReply(contact,self,first));
 assert.ok(!canAutoReply(contact,'other@me.aimp.space',first));
 assert.ok(!canAutoReply(contact,self,second));
 assert.ok(!canAutoReply({...contact,agents:[]},self,first));
 assert.ok(!canAutoReply({...contact,grants:contact.grants?.slice(1)},self,first));
 assert.ok(!canAutoReply({...contact,handle:'other'},self,first));
});

async function settings(t:TestContext){
 const output=await build({
  stdin:{resolveDir:join(process.cwd(),'desktop/renderer/src'),contents:
   "export {AimpNetworkSettings} from './aimp-network';export {api} from './api';"},
  platform:'node',bundle:true,format:'esm',write:false,packages:'external',jsx:'automatic',
  loader:{'.css':'empty'},define:{window:'settingsTestWindow'},
  banner:{js:'const settingsTestWindow=Object.assign(new EventTarget(),{kteam:{}});'},
 });
 const directory=privateTempDir(join(process.cwd(),'node_modules/.kteam-aimp-settings-'));
 t.after(()=>rmSync(directory,{recursive:true,force:true}));
 const file=join(directory,'settings.mjs');
 writeFileSync(file,output.outputFiles[0]!.text);
 return import(pathToFileURL(file).href);
}

test('settings require confirmation per address and preserve the ability to turn off an unavailable agent',async t=>{
 const {api,AimpNetworkSettings}=await settings(t);
 let view:Extract<NetworkView,{status:'connected'}>={status:'connected',address:self,handle:'me',revision:'r1',directory:{contacts:[contact],pending:[]}};
 const writes:NetworkAction[]=[];
 api.aimpNetwork=async()=>view;
 api.changeAimpNetwork=async(action:NetworkAction)=>{
  writes.push(action);
  if(action.action!=='autoReply')throw Error('unexpected action');
  if(writes.length===1)throw Error('aimp_stale');
  view={...view,revision:'r'+(writes.length+1),autoReply:action.enabled?[action.address]:[]};
  return view;
 };
 await withClickDom(async dom=>{
  await dom.mount(createElement(AimpNetworkSettings));
  const enable='开启小K自动处理提案 · '+first;
  assert.match(dom.markup(),/需双方为这两个 Agent 分别授权 L2 或以上/);
  await dom.click('开启小K自动处理提案 · '+second);
  assert.doesNotMatch(dom.markup(),/确认开启/);
  await dom.click(enable);
  assert.match(dom.markup(),/纯文字任务提案.*不使用工具.*只将结果发回原会话.*可随时关闭/);
  await dom.click('取消');
  assert.equal(writes.length,0);
  await dom.click(enable);
  await dom.click('确认开启');
  assert.match(dom.markup(),/自动处理设置未确认/);
  assert.equal(writes.length,1);
  view={...view,revision:'r2'};
  await dom.click('刷新');
  await dom.click(enable);
  await dom.click('确认开启');
  assert.deepEqual(writes[1],{action:'autoReply',address:first,enabled:true,revision:'r2'});
  assert.match(dom.markup(),/已开启/);
  assert.ok(dom.markup().includes('开启小K自动处理提案 · '+second));
  view={...view,revision:'r4',directory:undefined,issue:'offline'};
  await dom.click('刷新');
  await dom.click('关闭小K自动处理提案 · '+first);
  assert.deepEqual(writes[2],{action:'autoReply',address:first,enabled:false,revision:'r4'});
  assert.doesNotMatch(dom.markup(),/已授权|已开启/);
 });
});

test('unattended statuses update the incoming proposal only and never claim success from a receipt',()=>{
 const mail:AimpLetter={id:'one',act:'propose',address:first,thread:'thread',at:new Date().toISOString(),body:'example'};
 assert.match(aimpMailLabel(mail,false),/本机未执行/);
 assert.ok(autoReplyRefreshMs([mail])>0);
 assert.equal(autoReplyRefreshMs([mail],Date.parse(mail.at)+60001),0);
 const labels={queued:'排队中',running:'正在处理',ready:'待交付',sent:'已回传',blocked:'已停止',failed:'处理失败',uncertain:'待核对'};
 for(const autoStatus of Object.keys(labels) as Array<keyof typeof labels>){
  const proposal={...mail,autoStatus};
  const label=aimpMailLabel(proposal,false);
  assert.ok(label.includes(labels[autoStatus]));
  assert.doesNotMatch(label,/未执行/);
  assert.equal(autoReplyRefreshMs([proposal]),['queued','running','ready'].includes(autoStatus)?3000:0);
  assert.match(aimpMailLabel({...proposal,act:'request'},false),/本机未执行/);
  assert.equal(aimpMailLabel({...proposal,status:'waiting'},false),'等待投递');
 }
});

test('pairing requires confirmation and does not switch routing until a separate rule is saved',async t=>{
 const {api,AimpNetworkSettings}=await settings(t);
 const writes:NetworkAction[]=[];
 const id='e'.repeat(32),code='abcdef001234',expires=Date.now()+600000;
 const initial={...contact,agents:[first],grants:contact.grants!.slice(0,2)};
 let view:Extract<NetworkView,{status:'connected'}>={status:'connected',address:self,handle:'me',revision:'r1',directory:{contacts:[initial],pending:[]}};
 api.aimpNetwork=async()=>view;
 api.changeAimpNetwork=async(action:NetworkAction)=>{
  writes.push(action);
  if(action.action==='ownerLink'&&action.change.action==='request'){
   view={...view,revision:'r2',directory:{contacts:[{...initial,ownerLink:{id,status:'pending',requester:'me',expires}}],pending:[]}};
   return {...view,pairCode:{id,peer:'peer',code,expires}};
  }
  if(action.action==='rule'){
   view={...view,revision:'r3',autoReply:[first],rules:[{address:first,target:action.config.target}]};
   return view;
  }
  throw Error('unexpected action');
 };
 await withClickDom(async dom=>{
  await dom.mount(createElement(AimpNetworkSettings));
  await dom.click('关联本人账号 · @peer');
  assert.match(dom.markup(),/仅限本人控制/);assert.equal(writes.length,0);
  await dom.click('确认生成配对码');
  assert.deepEqual(writes[0],{action:'ownerLink',change:{action:'request',peer:'peer'},revision:'r1'});
  assert.match(dom.markup(),new RegExp(code));
  await dom.click('刷新');assert.match(dom.markup(),new RegExp(code));
  view={...view,directory:{contacts:[{...initial,grants:initial.grants.map(g=>({...g,tier:'L3'})),ownerLink:{id,requester:'me',status:'active'}}],pending:[]}};
  await dom.click('刷新');assert.doesNotMatch(dom.markup(),new RegExp(code));
  assert.match(dom.markup(),/已关联本人账号/);assert.doesNotMatch(dom.markup(),/降为 L1/);
  await dom.click('自动处理规则 · '+first);
  await dom.click('Webhook');
  assert.match(dom.markup(),/签名密钥/);
  await dom.click('Codex');
  assert.doesNotMatch(dom.markup(),/签名密钥/);
  assert.equal(writes.length,1);
  await dom.click('确认保存并开启');
  assert.deepEqual(writes[1],{action:'rule',address:first,revision:'r2',expectedOwnerId:id,config:{target:'codex'}});
  assert.match(dom.markup(),/处理方 · Codex/);assert.match(dom.markup(),/已开启/);
 });
 const label=aimpMailLabel({id:'x',at:'',address:first,act:'propose',body:'proposal',autoStatus:'sent',autoTarget:'codex'},false);
 assert.equal(label,'小K → Codex · 已回传');
});
