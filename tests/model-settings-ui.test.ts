import assert from 'node:assert/strict';
import {test} from 'node:test';
import {rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {act,createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {withClickDom} from './helpers/react-act-dom.js';
import {privateTempDir} from './helpers/private-temp.js';
import {unlimitedCallBudgets} from '../src/protocol/call-budgets.js';

const deepseek={id:'deepseek-chat',providerId:'deepseek',providerLabel:'DeepSeek',label:'日常对话',model:'deepseek-chat',protocol:'openai_legacy',baseUrl:'https://api.deepseek.com/v1',local:false,hasKey:true};
const kimi={id:'kimi-k2',providerId:'kimi',providerLabel:'Kimi Code',label:'Kimi K2',model:'kimi-k2',protocol:'openai_legacy',baseUrl:'https://api.kimi.com/coding/v1',local:false,hasKey:true};
const catalog=(defaultModelId:string,models= [deepseek,kimi])=>({ok:true,revision:'rev-'+defaultModelId,credentialStore:'file',importSources:[],defaultModelId,models,systemOne:{model:'',baseUrl:'',hasKey:false},kim:{enabled:false,baseUrl:'http://127.0.0.1:8765'}});

async function loadUi(t:{after:(fn:()=>void)=>void}){
 const result=await build({
  stdin:{resolveDir:join(process.cwd(),'desktop/renderer/src'),contents:[
   "export {ProviderModelSettings,DefaultModelSummary,currentDefaultModel} from './model-manager';",
   "export {CallBudgetSettings} from './call-budget-settings';",
   "export {api} from './api';",
   "export {DecisionModelSettings,ModelSettingsPanel} from './model-settings';",
   "export {AssistantQuickReply} from './assistant-quick-reply';",
  ].join('\n')},
  platform:'node',bundle:true,format:'esm',write:false,packages:'external',jsx:'automatic',
  loader:{'.css':'empty','.svg':'text'},define:{window:'modelTestWindow'},
  banner:{js:'export const modelTestWindow=Object.assign(new EventTarget(),{kteam:{}});'},
 });
 const directory=privateTempDir(join(process.cwd(),'node_modules/.kteam-model-settings-render-'));
 t.after(()=>rmSync(directory,{force:true,recursive:true}));
 const file=join(directory,'test.mjs');
 writeFileSync(file,result.outputFiles[0]!.text);
 return import(pathToFileURL(file).href);
}

function provideSelectOptions(){
 const create=document.createElement.bind(document);
 document.createElement=((name:string)=>{
  const el=create(name);
  if(name==='select')Object.defineProperty(el,'options',{get:()=>el.childNodes});
  return el;
 }) as typeof document.createElement;
}

async function flush(){await act(async()=>{await Promise.resolve();await Promise.resolve();});}

test('决策配置展示服务状态，卡片直接显示风格候选，重绘不请求模型也不发送',async t=>{
 const ui=await loadUi(t);
 ui.api.modelSettings=async()=>({...catalog(''),systemOne:{enabled:false},kim:{enabled:true,baseUrl:'http://127.0.0.1:12345'}});
 let checks=0;
 ui.api.decisionModels=async()=>({kim:{health:{available:++checks>1,variant:'v4',latencyMs:6}}});
 await withClickDom(async dom=>{
  await dom.mount(createElement(ui.DecisionModelSettings));
  await flush();
  assert.match(dom.markup(),/本机服务未通过 K-IM 检查/);
  assert.match(dom.markup(),/不传原文/);
  await dom.click('重新检测');await flush();
  assert.match(dom.markup(),/K-IM V4.*6 毫秒/);
  const sends:unknown[]=[];
  ui.api.dailyWorkReplyDraft=async()=>assert.fail('render cannot request generation');
  ui.api.sendDailyReply=async(value:unknown)=>{sends.push(value);return {status:'sent',text:'核对后确认'};};
  const props={messageId:'message',reply:{version:'v',key:'key',itemId:'item',recipient:'会话',
   choices:['时间待核实','方便说下议题吗？'],address:{nickname:'林同学',revision:2}}};
  await dom.mount(createElement(ui.AssistantQuickReply,props));
  assert.doesNotMatch(dom.markup(),/按我的风格起草/);
  assert.match(dom.markup(),/时间待核实/);
  const show=(prepared:unknown)=>dom.mount(createElement(ui.AssistantQuickReply,{...props,reply:{...props.reply,prepared}}));
  await show({state:'drafting'});
  assert.match(dom.markup(),/正在起草回复/);
  await show({state:'unknown'});
  assert.match(dom.markup(),/未重试/);
  assert.doesNotMatch(dom.markup(),/起草超时/);
  await show({state:'unknown',timeout:true});
  assert.match(dom.markup(),/起草超时，未重试/);
  await show({state:'continued'});
  assert.match(dom.markup(),/已收起旧建议/);
  assert.doesNotMatch(dom.markup(),/时间待核实|改写|发送|未重试/);
  await show({state:'ready',choices:['需要保留多久？']});
  assert.match(dom.markup(),/个人风格样本不足/);
  assert.doesNotMatch(dom.markup(),/已按你的风格起草/);
  await show({state:'ready',styleApplied:true,choices:['具体要看哪些资料？','需要保留多久？']});
  assert.match(dom.markup(),/已按你的风格起草/);
  assert.match(dom.markup(),/林同学，具体要看哪些资料？/);
  assert.doesNotMatch(dom.markup(),/时间待核实|按我的风格起草|textarea/);
  await dom.click('改写：林同学，具体要看哪些资料？');
  assert.match(dom.markup(),/发送改写后的回复/);
  await dom.click('取消改写');
  assert.deepEqual(sends,[]);
  await dom.click('发送给会话：林同学，需要保留多久？');
  assert.deepEqual(sends,[{messageId:'message',itemId:'item',choice:1,editedText:'林同学，需要保留多久？',addressRevision:2,editedSalutation:undefined}]);
 });
});

test('调用预算显示六项不限、今日用量和限额状态，刷新时保留草稿，重置不直接写入',async t=>{
 const ui=await loadUi(t);
 const limits=unlimitedCallBudgets();
 let revision=0,group=5,writes=0;
 ui.api.callBudgets=async()=>({budgets:{limits,revision,day:'2026-03-01',used:{group,background:0,delegation:0}}});
 ui.api.saveCallBudgets=async()=>{writes++;};
 const focus=()=>act(async()=>{ui.modelTestWindow.dispatchEvent(new Event('focus'));});
 await withClickDom(async dom=>{
  await dom.mount(createElement(ui.CallBudgetSettings));
  const html=dom.markup();
  assert.equal(html.match(/placeholder="不限"/g)?.length,6);
  for(const section of ['后台自动任务','群协作','委派'])for(const name of ['单次上限','每日上限']){
   assert.ok(html.includes('aria-label="'+section+name+'"'));
  }
  assert.doesNotMatch(html,/已达上限/);
  limits.group.daily=5;revision++;
  await focus();
  assert.match(dom.markup(),/已达上限/);
  await dom.click('全部设为不限');
  assert.match(dom.markup(),/下一次调用起生效/);
  group=6;
  await focus();
  assert.match(dom.markup(),/6 次/);
  assert.match(dom.markup(),/下一次调用起生效/);
  assert.equal(writes,0);
 });
});

test('模型设置展示当前默认模型，未设置时提示选择，切换后立即更新',async t=>{
 const ui=await loadUi(t);
 const renderSummary=(data:unknown)=>renderToStaticMarkup(createElement(ui.DefaultModelSummary,{data}));

 await t.test('已设置时显示提供商、模型名和模型 ID',()=>{
  assert.equal(ui.currentDefaultModel(catalog('deepseek-chat'))?.id,'deepseek-chat');
  const html=renderSummary(catalog('deepseek-chat'));
  assert.match(html,/当前默认模型/);
  assert.match(html,/DeepSeek · 日常对话/);
  assert.match(html,/deepseek-chat/);
  assert.doesNotMatch(html,/未设置默认模型/);
 });

 await t.test('未设置或默认项已失效时显示空态并引导选择',()=>{
  const empty=renderSummary(catalog('',[]));
  assert.match(empty,/未设置默认模型/);
  assert.match(empty,/添加模型后，请选择一个作为默认模型/);
  const unset=renderSummary(catalog(''));
  assert.match(unset,/未设置默认模型/);
  assert.match(unset,/请在下方模型列表中选择一个模型，并设为默认/);
  const stale=renderSummary(catalog('missing-model'));
  assert.match(stale,/未设置默认模型/);
  assert.match(stale,/原先的默认模型已不可用/);
  assert.equal(ui.currentDefaultModel(catalog('missing-model')),undefined);
 });

 await t.test('设置页顶部摘要与列表标识随默认模型切换一起更新',async()=>{
  let state=catalog('deepseek-chat');
  const writes:unknown[]=[];
  ui.api.modelSettings=async()=>state;
  ui.api.saveModel=async(input:{id:string;makeDefault:boolean})=>{
   writes.push(input);
   state=catalog(input.makeDefault?input.id:state.defaultModelId);
   return state;
  };
  await withClickDom(async dom=>{
   provideSelectOptions();
   await dom.mount(createElement(ui.ProviderModelSettings,{renderImport:()=>null}));
   await flush();
   const initial=dom.markup();
   assert.match(initial,/当前默认模型/);
   assert.match(initial,/DeepSeek · 日常对话/);
   assert.match(initial,/deepseek-chat/);
   assert.match(initial,/当前默认/);
   assert.doesNotMatch(initial,/设为默认/);
   await dom.click('Kimi Code');
   await flush();
   assert.match(dom.markup(),/Kimi K2/);
   assert.match(dom.markup(),/设为默认/);
   await dom.click('设为默认');
   await flush();
   assert.equal((writes[0] as {id:string;makeDefault:boolean}).id,'kimi-k2');
   assert.equal((writes[0] as {makeDefault:boolean}).makeDefault,true);
   const switched=dom.markup();
   assert.match(switched,/当前默认模型/);
   assert.match(switched,/Kimi Code · Kimi K2/);
   assert.match(switched,/kimi-k2/);
   assert.doesNotMatch(switched,/DeepSeek · 日常对话/);
   assert.match(switched,/默认模型已更新/);
  });
 });

 await t.test('尚未配置默认模型时设置页显示空态',async()=>{
  ui.api.modelSettings=async()=>catalog('',[deepseek]);
  await withClickDom(async dom=>{
   provideSelectOptions();
   await dom.mount(createElement(ui.ProviderModelSettings,{renderImport:()=>null}));
   await flush();
   const html=dom.markup();
   assert.match(html,/未设置默认模型/);
   assert.match(html,/请在下方模型列表中选择一个模型，并设为默认/);
   assert.match(html,/设为默认/);
   assert.doesNotMatch(html,/当前默认<\/span>/);
  });
 });
});

test('模型设置显示本机应用标志，只有点击导入按钮才带当前版本发起一次请求',async t=>{
 const ui=await loadUi(t),state=catalog('deepseek-chat');
 const imports:unknown[]=[];
 ui.api.modelSettings=async()=>state;
 ui.api.importXiaokModels=async(input:unknown)=>{imports.push(input);return state;};
 await withClickDom(async dom=>{
  provideSelectOptions();
  await dom.mount(createElement(ui.ModelSettingsPanel));
  await flush();
  assert.match(dom.markup(),/<img[^>]*data-product="xiaok"[^>]*><\/img>从小K导入/);
  assert.deepEqual(imports,[]);
  await dom.click('从小K导入');
  await flush();
  assert.deepEqual(imports,[{expectedRevision:state.revision}]);
 });
});
