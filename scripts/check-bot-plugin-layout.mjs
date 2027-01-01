// Run after npm run build and the Vite desktop build. Use a private profile with live local owners.
import assert from 'node:assert/strict';
import {checkTeamPlugins} from './check-team-plugins.mjs';
import {checkPluginAuthoring} from './check-plugin-authoring.mjs';
import {checkOfficialPlugins} from './check-official-plugins.mjs';
import {readOntologySnapshot} from '../dist/desktop/ontology-snapshot.js';
import {initProofHost,proofHost} from '../dist/tests/helpers/proof-host.js';
import {readSelectedPlugin} from '../dist/desktop/plugin-file.js';
import {join,resolve,sep} from 'node:path';
import {tmpdir} from 'node:os';
import {mkdirSync,mkdtempSync,rmSync,writeFileSync} from 'node:fs';
import {chromium} from '@playwright/test';
import {realUpstreams} from '../dist/tests/helpers/real-upstreams.js';
import {TeamStore} from '../dist/src/service/team-store.js';
import {TeamCoordinator} from '../dist/src/service/coordination.js';
import {hostRequest} from '../dist/src/service/client.js';
import {initConfig} from '../dist/src/service/config.js';
import {startHost} from '../dist/src/service/server.js';
import {createDesktopAPI,dispatchDesktop,DESKTOP_METHODS} from '../dist/desktop/semantic-api.js';

const browser=await chromium.launch({channel:process.env.KTEAM_BROWSER_CHANNEL,executablePath:process.env.KTEAM_CHROMIUM});
const temp=mkdtempSync(join(tmpdir(),'kteam-menu-check-'));
const output=process.env.KTEAM_PLUGIN_SCREENSHOTS;
const official=process.env.KTEAM_CHECK_OFFICIAL_PLUGINS==='1';
const f=await realUpstreams(),root=join(f.root,'app'),upstream=f.upstream.options;
let host;
const {HOME,USERPROFILE}=process.env;
try{
 process.env.HOME=temp;process.env.USERPROFILE=temp;
 if(official)initProofHost(root,upstream);
 else initConfig(root,{version:1,brokerUrl:upstream.brokerUrl,kswarmUrl:upstream.kswarmUrl});
 const store=new TeamStore(root);
 const user={requestSource:'user'};
 const coordinator=new TeamCoordinator(f.upstream,store,1,{
  catalog:async()=>({defaultModelId:'fixture'}),identity:async()=>({model:'fixture',fingerprint:'fixture'}),
 });
 let assistant,agent;
 try{
  assistant=await coordinator.bootstrap(user);
  agent=await coordinator.createMember({name:'项目助理',modelId:'fixture',requestId:'direct'},user);
  await coordinator.createGroup({title:'协作小组',memberAgentIds:[assistant.botId,agent.bot.id],requestId:'group'},user);
 }finally{store.close();}
 host=official?await proofHost(root,join(temp,'config')):await startHost({root,upstream});
 const calls=[],problems=[];
 let pauseOpen;
 const picked=join(temp,'example.json');
 let selected=false;
 const choose=text=>{writeFileSync(picked,text);selected=true;};
 const api=createDesktopAPI((route,value)=>hostRequest(root,'kteam-main',route,value),{nativeActions:{
  openOntologySnapshot:async()=>{
   if(!selected||!official)return null;
   selected=false;return readOntologySnapshot(picked);
  },
  pickPluginManifest:async kind=>{
   if(!selected)return null;
   selected=false;return readSelectedPlugin(picked,kind);
  },
 }});
 const page=await browser.newPage({viewport:{width:1280,height:850},locale:'zh-CN'});
 page.setDefaultTimeout(5500);
 page.on('pageerror',error=>problems.push(error.message));
 await page.exposeFunction('desktopDispatch',async(method,args)=>{
  calls.push(method);
  if(['send','sendAttachments','startWork','refreshDailyWork','openWebLink'].includes(method))throw Error('unexpected_action');
  const result=await dispatchDesktop(api,method,args);
  if(result?.ok===false)throw Error(result.code??'desktop_request_failed');
  if(method==='openBotHeader'&&pauseOpen)await pauseOpen();
  return result;
 });
 await page.addInitScript(({methods,room})=>{
  localStorage.setItem('kteam.ui.activeRoom.v1',room);
  window.kteam=Object.fromEntries(methods.map(method=>[method,(...args)=>window.desktopDispatch(method,args)]));
 },{methods:DESKTOP_METHODS,room:assistant.roomId});
 const assets=resolve(process.env.KTEAM_PLUGIN_RENDER_ROOT??'build/renderer');
 await page.route('**/*',async route=>{
  const url=new URL(route.request().url());
  const asset=resolve(assets,'.'+decodeURIComponent(url.pathname));
  if(url.origin!=='http://127.0.0.1'||!asset.startsWith(assets+sep))return route.abort();
  return route.fulfill({path:asset});
 });
 const screenshot=async name=>{
  if(output){mkdirSync(output,{recursive:true});await page.screenshot({path:join(output,name+'.png'),animations:'disabled'});}
 };
 const button=name=>page.getByRole('button',{name,exact:true});
 const header=page.locator('.bp-header');
 const pinned=async()=>header.locator(':scope > button').evaluateAll(list=>list.map(item=>item.getAttribute('aria-label')));
 try{
  await page.goto('http://127.0.0.1/index.html');
  await button('简报').waitFor();
  assert.deepEqual(await pinned(),['简报','本体星云','更多插件']);
  if(official){
   await checkOfficialPlugins({page,api,assistant,agent,screenshot,choose});
  }else{
  await screenshot('assistant');
  await checkPluginAuthoring({page,api,screenshot,choose});
  await checkTeamPlugins({page,api,screenshot,choose,assistant,agent});
  await button('简报').waitFor();
  const fit=async(width,name)=>{
   await page.setViewportSize({width,height:800});
   await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>resolve()))));
   const geometry=await page.locator('.conversation-header').evaluate(element=>{
    const rect=selector=>{const {left,right,width}=element.querySelector(selector).getBoundingClientRect();return {left,right,width};};
    return {area:element.clientWidth,title:rect('.conversation-title'),icons:rect('.bp-header'),model:rect('.model-pill'),details:rect('button[aria-label="会话详情"]')};
   });
   await screenshot(name);
   if(geometry.area>=355){
    assert.ok(geometry.title.right<=geometry.icons.left&&geometry.icons.right<=geometry.model.left&&
     geometry.model.width>0&&geometry.model.right<=geometry.details.left&&geometry.details.right<=width,JSON.stringify(geometry));
    assert.equal(await header.locator(':scope > button:visible').count(),geometry.area<500?1:geometry.area<550?2:3);
   }else assert.equal(await header.locator(':scope > button:visible').count(),0);
  };
  await fit(810,'narrow');
  await fit(740,'compact');
  await fit(680,'small');
  await page.emulateMedia({colorScheme:'dark'});
  await fit(1280,'dark');
  await button('更多插件').click();
  await screenshot('dark-menu');
  await page.keyboard.press('Escape');
  await page.emulateMedia({colorScheme:'light'});
  assert.equal(calls.filter(item=>item==='dailyWorkToday'||item==='ontologyMap').length,0);
  const composer=page.locator('.composer textarea').first();
  await composer.fill('待确认草稿');
  const priorOpens=calls.filter(name=>name==='openBotHeader').length;
  const pending=Promise.withResolvers(),release=Promise.withResolvers();
  pauseOpen=()=>{pending.resolve();return release.promise;};
  await button('简报').dblclick();
  await pending.promise;
  await page.locator('.room-item').filter({hasText:'项目助理'}).first().click();
  await page.locator('.conversation-title').filter({hasText:'项目助理'}).waitFor();
  release.resolve();pauseOpen=undefined;
  await page.locator('.room-item').filter({hasText:'小K助理'}).first().click();
  await button('简报').waitFor();
  assert.equal(calls.filter(name=>name==='openBotHeader').length,priorOpens+1);
  assert.equal(calls.filter(name=>name==='dailyWorkToday').length,0);
  await button('简报').click();
  await page.locator('.assistant-team-attention').waitFor();
  await page.locator('.assistant-team-attention').evaluate(async element=>Promise.all(element.closest('.modal-backdrop').getAnimations({subtree:true}).map(animation=>animation.finished)));
  await screenshot('brief');
  await page.keyboard.press('Escape');
  await page.locator('.assistant-team-attention').waitFor({state:'hidden'});
  await button('本体星云').focus();
  await page.keyboard.press('Enter');
  await page.locator('dialog.nebula-dialog[open]').waitFor();
  await screenshot('nebula');
  await page.keyboard.press('Escape');
  await page.locator('dialog.nebula-dialog[open]').waitFor({state:'hidden'});
  assert.equal(await composer.inputValue(),'待确认草稿');
  assert.equal(calls.filter(name=>name==='dailyWorkToday').length,1);
  assert.equal(calls.filter(name=>name==='ontologyMap').length,1);
  await button('更多插件').click();
  await screenshot('more');
  await button('前移 · 本体星云').click();
  await header.locator(':scope > button[aria-label="本体星云"]:first-child').waitFor();
  await button('取消固定 · 简报').click();
  await button('简报').waitFor({state:'hidden'});
  await page.keyboard.press('Escape');
  assert.ok(await button('更多插件').evaluate(element=>element===document.activeElement));
  await button('更多插件').click();
  await button('管理插件').click();
  await button('自定义入口 · 本体星云').click();
  await page.getByLabel('入口名称',{exact:true}).fill('我的知识');
  await button('书本').click();
  await screenshot('settings');
  await button('保存更改').click();
  await page.locator('.bp-footer [role="status"]').waitFor();
  await page.keyboard.press('Escape');
  await button('我的知识').waitFor();
  assert.equal(await composer.inputValue(),'待确认草稿');
  await page.locator('.room-item').filter({hasText:'项目助理'}).first().click();
  await page.locator('.conversation-title').filter({hasText:'项目助理'}).waitFor();
  await header.waitFor({state:'hidden'});
  await page.locator('.conversation-title').click();
  await page.getByRole('button',{name:/插件.*关联插件与顶栏入口/}).click();
  await button('关联 · 简报').click();
  await button('保存更改').click();
  await page.locator('.bp-footer [role="status"]').waitFor();
  await page.keyboard.press('Escape');
  await page.getByRole('dialog',{name:'成员详情'}).waitFor();
  await page.keyboard.press('Escape');
  await button('简报').waitFor();
  assert.deepEqual(await pinned(),['简报','更多插件']);
  await screenshot('direct');
  await page.locator('.room-item').filter({hasText:'协作小组'}).first().click();
  await page.locator('.conversation-title').filter({hasText:'协作小组'}).waitFor();
  assert.equal(await header.count(),0);
  await page.locator('.room-item').filter({hasText:'小K助理'}).first().click();
  await button('我的知识').waitFor();
  assert.deepEqual(await pinned(),['我的知识','更多插件']);
  assert.equal(await composer.inputValue(),'待确认草稿');
  await page.reload();
  await button('我的知识').waitFor();
  await button('设置').click();
  await button('工具管理').click();
  await page.getByRole('tab',{name:'插件',exact:true}).click();
  await page.locator('.bp-list').waitFor();
  await screenshot('global');
  await page.locator('.bp-target select').selectOption(agent.bot.id);
  await button('解除关联 · 简报').waitFor();
  await button('关联 · 本体星云').waitFor();
  await button('返回会话').click();
  await button('我的知识').click();
  await page.locator('dialog.nebula-dialog[open]').waitFor();
  const separate=createDesktopAPI((route,value)=>hostRequest(root,'kteam-main',route,value));
  const view=await separate.getBotPlugins({botId:assistant.botId});
  const input={botId:view.botId,roomId:view.roomId,instanceId:view.instanceId,ownerEpoch:view.ownerEpoch,scope:view.scope,
   expectedRevision:view.revision,requestId:'second-window',layout:{entries:[],pinned:[]}};
  const proposal=await separate.previewBotPluginChange(input);
  await separate.applyBotPluginChange({...input,previewId:proposal.previewId});
  await page.locator('dialog.nebula-dialog[open]').waitFor({state:'hidden'});
  await header.waitFor({state:'hidden'});
  }
  assert.equal(problems.length,0,JSON.stringify(problems));
  assert.ok(!calls.includes('send')&&!calls.includes('sendAttachments'));
  if(!official)console.log('Verified official dialogs, overflow, distinct Bot bindings, draft preservation, group isolation and reload.');
 }catch(error){
  await screenshot('failure');
  console.error({problems,lastMethods:calls.slice(-14),screen:(await page.locator('body').innerText()).slice(0,500)});
  throw error;
 }
}finally{
 await browser.close();
 await host?.close();
 await f.close();
 if(HOME!==undefined)process.env.HOME=HOME;
 if(USERPROFILE!==undefined)process.env.USERPROFILE=USERPROFILE;
 rmSync(temp,{recursive:true,force:true});
}
