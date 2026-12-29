import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {watchAimpUpdates} from '../desktop/aimp-updates.js';
import {setTimeout as wait} from 'node:timers/promises';
import {renameSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {act,createElement} from 'react';
import {withClickDom} from './helpers/react-act-dom.js';
import {privateTempDir} from './helpers/private-temp.js';
import type {AimpConversationView,AimpLetter} from '../src/protocol/aimp-network.js';
import {aimpConversationRefreshMs,aimpMailLabel,mergeAimpConversation} from '../desktop/renderer/src/aimp-feedback.js';
import {aimpTimeline} from '../desktop/renderer/src/aimp-timeline.js';

const address='worker@peer.aimp.space';
const at=(n:number)=>new Date(n*1000).toISOString();
const old:AimpLetter={id:'old',at:at(5),address,act:'propose',thread:'t',body:'first',status:'waiting'};
const recent:AimpLetter={...old,id:'recent',at:at(30),body:'second'};
const delivered:AimpLetter={...old,status:'delivered'};
const snapshot=(...outgoing:AimpLetter[]):AimpConversationView=>({revision:'r',incoming:[],outgoing});

test('refresh visible snapshots for historical and recent receipts, stop for settled or unidentified messages',()=>{
 const now=Date.parse(at(140));
 assert.equal(aimpConversationRefreshMs(snapshot(old),now),15000);
 assert.equal(aimpConversationRefreshMs(snapshot(old,recent),now),3000);
 for(const status of ['held_for_review','unknown'] as const)assert.ok(aimpConversationRefreshMs(snapshot({...old,status}),now));
 assert.equal(aimpConversationRefreshMs(snapshot(delivered,{...old,status:'rejected'},{...old,status:'expired'},
  {...old,status:'unknown',id:'local-'+old.at}),now),0);
 assert.equal(aimpConversationRefreshMs({...snapshot(old),incoming:[{...recent,status:undefined,autoStatus:'running'}]},now),3000);
});

test('a late snapshot cannot undo a confirmed receipt or copy it to other rows',()=>{
 const previous=snapshot(delivered);
 for(const status of ['waiting','held_for_review','unknown'] as const){
  assert.equal(mergeAimpConversation(previous,snapshot({...old,status})).outgoing[0]?.status,'delivered');
  assert.equal(aimpMailLabel(delivered,false,status),'已投递');
 }
 for(const other of [{id:'new'},{address:'other@peer.aimp.space'},{at:at(8)}]){
  const next=snapshot({...old,...other});
  assert.deepEqual(mergeAimpConversation(previous,next),next);
 }
 assert.deepEqual(mergeAimpConversation(previous,snapshot()),snapshot());
 assert.deepEqual(mergeAimpConversation(snapshot(old),snapshot(delivered)),snapshot(delivered));
});

test('delivery of an earlier proposal is not a response to a later one on the same thread',()=>{
 const answer:AimpLetter={id:'answer',at:at(15),address,thread:'t',act:'deliver',body:'result'};
 const view={...snapshot(delivered,recent),incoming:[answer]};
 const labels=aimpTimeline([],view).map(({m,receivedDelivery})=>aimpMailLabel(m,receivedDelivery));
 assert.deepEqual(labels,['已投递 · 同一会话已收到交付','已收到对方交付','等待投递']);
});

async function assistantUI(t:TestContext){
 const output=await build({
  stdin:{resolveDir:join(process.cwd(),'desktop/renderer/src'),loader:'tsx',contents:`
   import {useAimpMessages} from './aimp-conversation';
   import {useAimpMentions} from './use-aimp-mentions';
   import {useState} from 'react';
   export {api} from './api';
   export const controls={ticks,page,testWindow,clipboard};
   export function Editor(){
    const messages=useAimpMessages(true,'editor',[],async()=>{});
    const composer=messages.composer();
    controls.input=composer?.props.children.find(x=>x?.props?.submitLabel)?.props;
    return <>{messages.rows([])}{messages.cards(()=>{},true)}{composer}</>;
   }
   export function Picker(){
    const [settings,toggle]=useState(false),[mail,arrive]=useState('same');
    const messages=useAimpMessages(true,mail,[],async()=>{},settings);
    const [query,edit]=useState(null);
    const menu=useAimpMentions(query===null?undefined:'assistant:0',query??'',messages.mentions);
    return <><button onClick={()=>edit('')}>打开</button><button onClick={()=>edit('PEER')}>筛选</button>
     <button onClick={()=>edit(null)}>关闭</button><button onClick={()=>toggle(!settings)}>设置</button>
     <button onClick={()=>arrive('new')}>来信</button><div>{menu?.hint}</div>
     <div>{menu?.choices.map(x=>x.address).join(',')}</div></>;
   }
   export function Messages(){
    const messages=useAimpMessages(true,'unchanged',[],async()=>{});
    const draft=messages.composer()?.props.children.find(child=>child?.props?.submitLabel)?.props.value;
    return <><button onClick={()=>messages.start('${address}','保留这份草稿','r')}>起草</button>
     <div>{draft}</div>{messages.rows([])}</>;
   }`},
  platform:'node',bundle:true,format:'esm',write:false,packages:'external',jsx:'automatic',
  loader:{'.css':'empty'},define:{window:'testWindow',document:'page',navigator:'testNavigator',FileReader:'TestReader',setInterval:'schedule',clearInterval:'cancel',
   setTimeout:'schedule',clearTimeout:'cancel',requestAnimationFrame:'queueMicrotask'},
  banner:{js:`const testWindow=Object.assign(new EventTarget(),{kteam:{}}),page=Object.assign(new EventTarget(),{visibilityState:'visible',querySelector:()=>null});
   const clipboard=[],testNavigator={clipboard:{writeText:async text=>{clipboard.push(text);}}};
   class TestReader{
    async readAsDataURL(file){this.result='data:;base64,'+Buffer.from(await file.arrayBuffer()).toString('base64');this.onload();}
   }
   const ticks=new Map(),schedule=(fn,ms)=>{ticks.set(ms,fn);return ms;},cancel=ms=>ticks.delete(ms);`},
  plugins:[{name:'omit-avatar-and-composer',setup(b){
   b.onResolve({filter:/^\.\/components$/},()=>({path:'components',namespace:'isolated'}));
   b.onLoad({filter:/.*/,namespace:'isolated'},()=>({contents:'export function Avatar(){} export function Composer(){}'}));
  }}],
 });
 const dir=privateTempDir(join(process.cwd(),'node_modules/.kteam-receipts-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const file=join(dir,'receipts.mjs');
 writeFileSync(file,output.outputFiles[0]!.text);
 return import(pathToFileURL(file).href);
}

test('open @ picker follows the assistant directory, retries once and never replays a message',async t=>{
 const {Picker,api,controls:{ticks,testWindow}}=await assistantUI(t);
 const account={status:'connected',address:'desk@home.aimp.space',handle:'home',revision:'r'};
 const connected={...account,directory:{contacts:[{handle:'peer',agents:[address]}],pending:[]}};
 let reads=0,writes=0,state='reject';
 api.aimpNetwork=async()=>{
  reads++;
  if(state==='reject')throw Error('host_timeout');
  return state==='ready'?connected:{...account,issue:state};
 };
 api.aimpConversation=async()=>({revision:'r',incoming:[],outgoing:[]});
 api.aimpMessage=api.changeAimpNetwork=async()=>{writes++;};
 await withClickDom(async dom=>{
  await dom.mount(createElement(Picker));
  assert.equal(reads,1);
  await dom.click('打开');
  assert.match(dom.markup(),/暂时无法更新联系人/);
  await dom.click('筛选');
  assert.equal(reads,2);
  await act(async()=>{ticks.get(1200)();});
  assert.equal(reads,3);
  assert.equal(ticks.has(1200),false);
  state='ready';
  await act(async()=>{testWindow.dispatchEvent(new Event('online'));});
  assert.ok(dom.markup().includes(address));
  state='offline';
  await act(async()=>{ticks.get(30000)();});
  assert.match(dom.markup(),/最近的联系人/);
  assert.ok(dom.markup().includes(address));
  await dom.click('来信');
  assert.ok(dom.markup().includes(address));
  await dom.click('设置');
  assert.ok(!dom.markup().includes(address));
  state='ready';
  await dom.click('设置');
  assert.ok(dom.markup().includes(address));
  state='unauthorized';
  await act(async()=>{ticks.get(30000)();});
  assert.ok(!dom.markup().includes(address));
  assert.match(dom.markup(),/授权已失效/);
  state='ready';
  await act(async()=>{ticks.get(30000)();});
  assert.ok(dom.markup().includes(address));
  await dom.click('关闭');
  state='reject';
  await dom.click('打开');
  assert.equal(ticks.has(1200),true);
  await dom.click('关闭');
  assert.equal(ticks.has(1200),false);
  const closedReads=reads;
  await act(async()=>{testWindow.dispatchEvent(new Event('online'));});
  assert.equal(reads,closedReads);
 });
 assert.equal(ticks.size,0);
 assert.equal(writes,0);
});

test('active assistant refreshes local receipts without a new inbox id, an external query or a draft reset',async t=>{
 const {Messages,api,controls:{ticks,page}}=await assistantUI(t);
 let notify:(()=>void)|undefined;
 api.onAimpChanged=(fn:()=>void)=>{notify=fn;return ()=>{notify=undefined;};};
 let current=snapshot(old,{...recent,at:new Date().toISOString()}),reads=0,queries=0;
 api.aimpNetwork=async()=>({revision:'r',status:'disconnected'});
 api.aimpConversation=async()=>{reads++;return current;};
 api.aimpMessage=async()=>{queries++;return {last:{...recent,status:'waiting'}};};
 await withClickDom(async dom=>{
  await dom.mount(createElement(Messages));
  await dom.click('起草');
  assert.match(dom.markup(),/保留这份草稿/);
  assert.equal(dom.markup().match(/等待投递/g)?.length,2);
  assert.equal(reads,1);
  page.visibilityState='hidden';
  await act(async()=>{ticks.get(3000)();});
  assert.equal(reads,1);
  current=snapshot(delivered,{...current.outgoing[1]!,status:'delivered'});
  await act(async()=>{notify!();});
  assert.equal(reads,2);
  assert.match(dom.markup(),/保留这份草稿/);
  assert.equal(dom.markup().match(/已投递/g)?.length,2);
  page.visibilityState='visible';
  await act(async()=>{page.dispatchEvent(new Event('visibilitychange'));});
  assert.equal(queries,0);
  assert.equal(reads,2);
  assert.equal(dom.markup().match(/已投递/g)?.length,2);
  assert.match(dom.markup(),/保留这份草稿/);
  assert.equal(ticks.has(3000),false);
  assert.equal(ticks.has(15000),false);
  // An older progress read for the latest peer cannot shadow the local record.
  await dom.click('查看进展');
  assert.equal(queries,1);
  assert.equal(dom.markup().match(/已投递/g)?.length,2);
 });
 assert.equal(ticks.size,0);
 assert.equal(notify,undefined);
});

test('reply controls copy the original text and draft, review file-only messages and invalidate stale attachments',async t=>{
 const {Editor,api,controls}=await assistantUI(t);
 const self='desk@home.aimp.space',body='收件正文\n第二行';
 const grants=[{agent:'desk',mine:true,address:self},{agent:'worker',mine:false,address}].map(g=>({...g,peer:'peer',tier:'L2'}));
 let bilateral=false;
 const incoming={address,body,thread:'one',id:'mail',act:'chat',at:at(5)};
 api.aimpNetwork=async()=>({status:'connected',revision:'r',address:self,handle:'home',
  directory:{bilateral,contacts:[{handle:'peer',agents:[address],grants:structuredClone(grants)}],pending:[]}});
 api.aimpConversation=async()=>({...snapshot(),incoming:[incoming]});
 const writes:any[]=[];
 api.aimpMessage=async (input:any)=>{
  if(input.action==='reviewFiles')return {fileBinding:'a'.repeat(64)};
  writes.push(input);return {attachmentStatus:'sent',last:{status:'waiting'},canReply:true};
 };
 await withClickDom(async dom=>{
  // This fixture has no scrolling parent.
  Object.assign((globalThis as any).window.HTMLElement.prototype,{closest:()=>null});
  await dom.mount(createElement(Editor));
  await dom.click('复制消息');
  await dom.click('回复');
  const trigger=async(name:string,...args:unknown[])=>act(async()=>{controls.input[name](...args);});
  const file=new File(['内容'],'核对.txt');
  await trigger('setValue','我的回复');
  await dom.click('复制草稿');
  await trigger('setValue','');
  const first=controls.input.contextKey;
  await trigger('onAddFiles',[file],first);
  assert.match(dom.markup(),/移除 核对.txt/);
  await trigger('onSend');
  assert.equal(writes.length,0);
  assert.match(dom.markup(),/请查收附件：核对.txt/);
  await dom.click('复制待发送内容');
  assert.deepEqual(controls.clipboard,[body,'我的回复','请查收附件：核对.txt']);
  await dom.click('移除 核对.txt');
  assert.doesNotMatch(dom.markup(),/确认发送/);
  await trigger('onAddFiles',[file],first);
  assert.equal(controls.input.attachmentCount,0);
  await trigger('onPasteFiles',true,undefined,[file]);
  await dom.click('取消外发');
  await dom.click('恢复草稿');
  assert.equal(controls.input.attachmentCount,1);
  grants[0]!.tier='L1';
  const refresh=()=>act(async()=>{controls.ticks.get(8000)();});
  await refresh();
  await trigger('onSend');
  assert.doesNotMatch(dom.markup(),/申请 L3|确认发送/);
  assert.match(dom.markup(),/class="aimp-file-note" role="alert"[^>]*>[^<]*确认 L2 接收权限/);
  assert.equal(controls.input.submitDisabled,true);
  bilateral=true;
  await refresh();
  assert.match(dom.markup(),/确认申请双向 L2/);
  assert.doesNotMatch(dom.markup(),/申请 L3/);
  assert.equal(writes.length,0);
  grants[0]!.tier='L2';
  await refresh();
  assert.equal(controls.input.submitDisabled,false);
  await trigger('onSend');
  assert.equal(controls.input.submitDisabled,true);
  await dom.click('确认发送');
  assert.equal(writes.length,1);
  assert.equal(writes[0].to,address);
  assert.equal(writes[0].body,'请查收附件：核对.txt');
  assert.equal(writes[0].thread,'one');
  assert.deepEqual(writes[0].files.items,[{name:file.name,data:Buffer.from('内容').toString('base64')}]);
  assert.equal(controls.input,undefined);
 });
});

test('desktop observes replacement of the host receipt file and unsubscribes on quit',async t=>{
 const dir=privateTempDir(join(process.cwd(),'node_modules/.kteam-receipts-'));
 const names=['aimp-network.json','peer-inbox.sqlite','aimp-replies.sqlite','aimp-auto-reply.sqlite','aimp-collaboration.sqlite'];
 for(const name of names)writeFileSync(join(dir,name),'initial');
 let calls=0;
 const stop=watchAimpUpdates(dir,()=>{calls++;},25);
 t.after(()=>{stop();rmSync(dir,{recursive:true,force:true});});
 writeFileSync(join(dir,'other'),'unrelated');
 await wait(240);
 assert.equal(calls,0);
 for(const name of names){
  const before:number=calls;
  writeFileSync(join(dir,'temp'),'new metadata');
  renameSync(join(dir,'temp'),join(dir,name));
  for(let i=0;i<150&&calls===before;i++)await wait(20);
  assert.equal(calls,before+1);
 }
 stop();
 writeFileSync(join(dir,names[0]!), 'after quit');
 await wait(240);
 assert.equal(calls,names.length);
});

test('two signed answers stay on their own requests even if order and peer clock disagree',()=>{
 const pending={waitId:'w_'+'1'.repeat(32),state:'pending' as const,deadline:Date.now()+60000};
 const first={...delivered,reply:pending,innerId:'evt_r1_'+'a'.repeat(32)};
 const next={...recent,reply:{...pending,waitId:'w_'+'2'.repeat(32),state:'replied' as const,mail:'b'},innerId:'evt_r1_'+'b'.repeat(32)};
 const answer={id:'b',at:at(3),address,thread:'t',body:'review',act:'deliver' as const,replyTo:next.innerId};
 const orphan={...answer,id:'orphan',replyTo:undefined,at:at(35)};
 const view={...snapshot(first,next),incoming:[answer,orphan,{...answer,id:'extra'}]};
 const rows=aimpTimeline([],view);
 assert.equal(rows.find(r=>r.m.id==='b')?.parent?.id,next.id);
 assert.equal(rows.find(r=>r.m.id==='extra')?.note,'后续回复');
 assert.equal(rows.find(r=>r.m.id==='orphan')?.note,'未关联的回复');
 assert.ok(!rows.some(r=>r.receivedDelivery));
 assert.match(aimpMailLabel(first,false),/已投递.*超时.*后台/);
 assert.equal(aimpMailLabel(next,false),'已回信 · 正在核对投递回执');
 assert.equal(aimpMailLabel({...next,status:'delivered'},false),'已投递 · 已回信');
 assert.equal(aimpMailLabel({...next,status:'unknown'},false),'未确认投递 · 已回信');
 assert.ok(aimpConversationRefreshMs(snapshot(first))>0);
 assert.equal(aimpConversationRefreshMs(snapshot({...next,status:'delivered'})),0);
});
