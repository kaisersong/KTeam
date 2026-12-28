// Run with Playwright Chromium or KTEAM_BROWSER_CHANNEL=chrome. No live account or service.
import assert from 'node:assert/strict';
import {mkdir} from 'node:fs/promises';
import {join} from 'node:path';
import {build} from 'esbuild';
import {chromium} from '@playwright/test';

const entry=`
 import './desktop/renderer/src/styles.css';
 import './desktop/renderer/src/settings.css';
 import './desktop/renderer/src/interaction.css';
 import {useState,useRef} from 'react';
 import {createRoot} from 'react-dom/client';
 import {Composer} from './desktop/renderer/src/components';
 import {ConversationScroll} from './desktop/renderer/src/conversation-scroll';
 import {useAimpMessages} from './desktop/renderer/src/aimp-conversation';
 function Conversation(){
  const [local,setLocal]=useState('');
  const scroll=useRef(null);
  const [showHistory,setHistory]=useState(false);
  window.setHistory=setHistory;
  const [version,setVersion]=useState(1);
  window.updateTier=tier=>{window.updateGrant(tier);setVersion(v=>v+1);};
  const aimp=useAimpMessages(true,String(version),['letter'],async()=>window.actions.push('read'));
  return <div className="conversation-center">
   <ConversationScroll scrollRef={scroll} hasOlder={false} hasNewer={false} newerCount={0} loadingOlder={false}
    onPosition={()=>{}} onOlder={async()=>{}} onLatest={async()=>{}}>
    {showHistory&&<div style={{height:'120vh'}}/>}
    {aimp.rows([])}
    {aimp.cards(setLocal,!!local)}
   </ConversationScroll>
   <div className="composer-area"><div className="composer-column">
    {aimp.composer('enter')??<><Composer contextKey="assistant" value={local} setValue={setLocal} busy={false}
     onExternal={(address,body,revision)=>{if(aimp.start(address,body,revision))setLocal('');}}
     onSend={()=>window.actions.push('local')}/><small className="composer-hint">Enter 发送 · Shift Enter 换行</small></>}
   </div></div>
  </div>;
 }
 createRoot(document.querySelector('main')).render(<Conversation/>);
`;
const bundle=await build({stdin:{contents:entry,loader:'tsx',resolveDir:process.cwd()},jsx:'automatic',bundle:true,
 loader:{'.svg':'text'},outfile:'aimp-draft.js',write:false});
const preview=process.env.KTEAM_PREVIEW_DIR;
if(preview)await mkdir(preview,{recursive:true});
const browser=await chromium.launch({channel:process.env.KTEAM_BROWSER_CHANNEL});
try{
 for(const [theme,width] of [['dark',860],['light',720],['dark',360]]){
  const page=await browser.newPage({viewport:{width,height:660},deviceScaleFactor:2,offline:true,reducedMotion:'reduce'});
  const errors=[];
  page.on('pageerror',error=>errors.push(error.message));
  page.on('dialog',async dialog=>{errors.push('Unexpected native dialog');await dialog.dismiss();});
  page.setDefaultTimeout(4000);
  await page.route(/^https:\/\/ui\.invalid\/brand\/bot-v3\/[a-z0-9-]+\.svg$/,route=>
   route.fulfill({path:join('desktop/renderer/public',new URL(route.request().url()).pathname)}));
  await page.setContent('<!doctype html><html lang="zh-CN" data-app-theme="'+theme+'"><head><base href="https://ui.invalid/"></head><body><main class="app-shell"></main></body></html>');
  const address='studio@design-team.aimp.space';
  await page.evaluate(address=>{
   const grant={address,peer:'design-team',agent:'studio',tier:'L1',mine:false};
   const network={revision:'r1',status:'connected',handle:'local',address:'team@local.aimp.space',
    directory:{contacts:[{handle:grant.peer,agents:[address],grants:[grant]}],pending:[]}};
   const inbox={revision:'r1',incoming:[{id:'letter',thread:'original-thread',address,
    at:'2026-12-01T09:30:00Z',body:'新版项目简报已经整理好了。请核对封面与摘要，确认后我再更新第二版。'}],outgoing:[]};
   window.updateGrant=tier=>{grant.tier=tier;delete grant.request;};
   window.actions=[];
   window.kteam={
    aimpNetwork:async()=>{if(window.offline)throw Error('unavailable');return structuredClone(network);},
    aimpConversation:async()=>structuredClone(inbox),
    changeAimpNetwork:async input=>{
     window.actions.push(input);
     grant.request={id:'req',status:'pending',tier:input.change.tier,reason:input.change.reason,expires:Date.now()+3600000};
     return structuredClone(network);
    },
    aimpMessage:async input=>{
     window.actions.push(input);
     await new Promise(resolve=>{window.finish=resolve;});
     network.directory.contacts[0].grants.push({address:network.address,peer:grant.peer,agent:'team',tier:'L1',mine:true,
      request:{id:'inbound',tier:'L2',status:'pending',reason:'同步校对进度',expires:Date.now()+3600000}});
     const last={id:'out',at:'2026-12-01T09:35:00Z',status:'waiting'};
     inbox.outgoing.push({...last,address:input.to,body:input.body,thread:input.thread,act:input.act});
     return {last,canReply:true,revision:'r1'};
    }
   };
  },address);
  for(const file of bundle.outputFiles){
   if(file.path.endsWith('.css'))await page.addStyleTag({content:file.text});
   if(file.path.endsWith('.js'))await page.addScriptTag({content:file.text});
  }
  const area=page.locator('.composer-area'),input=area.locator('textarea');
  const card=page.locator('.message-column .aimp-draft-card');
  const button=name=>card.getByRole('button',{name});
  const actions=()=>page.evaluate(()=>window.actions);
  const shot=async stage=>{
   if(preview)await page.screenshot({path:join(preview,'aimp-'+stage+'-'+width+'.png'),animations:'disabled'});
  };
  await page.locator('#aimp-in-letter').waitFor();
  const base=(await area.boundingBox()).height;
  const layout=async()=>{
   await card.waitFor();
   assert.equal(await page.locator('.composer textarea').count(),1);
   assert.equal(await area.locator('.aimp-consent,.aimp-draft-card,.aimp-recipient').count(),0);
   assert.ok((await area.boundingBox()).height<=base+6,'The composer must stay at the normal one-line height');
   assert.ok(await card.evaluate(el=>el.scrollWidth<=el.clientWidth+1&&!['fixed','sticky'].includes(getComputedStyle(el).position)));
   assert.ok(await area.evaluate(el=>el.scrollWidth<=el.clientWidth+1));
  };

  await input.fill('@studio');
  await page.getByRole('option').click();
  await layout();
  assert.ok((await card.innerText()).includes(address));
  await input.fill('请核对摘要');
  await shot('draft');
  assert.equal(await button('沟通').getAttribute('aria-pressed'),'true');
  const optionWidths=()=>card.locator('.aimp-act-options button').evaluateAll(bs=>bs.map(b=>b.offsetWidth));
  const widths=await optionWidths();
  const atBottom=async()=>{
   await page.waitForFunction(()=>{
    const el=document.querySelector('.message-scroll');
    return el.scrollHeight-el.clientHeight-el.scrollTop<=2&&!document.querySelector('.jump-to-latest');
   });
  };
  const tier=button(/当前权限 L1/);
  await tier.click();
  await button(/申请 L2/).click();
  await button('提交 L2 申请').waitFor();
  await layout();
  await tier.click();
  await button('交付').click();
  await button('提交 L2 申请').waitFor();
  await button(/任务提案/).click();
  assert.equal(await button('任务提案').getAttribute('aria-pressed'),'true');
  const reason=card.getByLabel('申请用途');
  await reason.waitFor();
  await layout();
  await input.press('Enter');
  assert.deepEqual(await actions(),[]);
  assert.equal(await button(/确认发送/).count(),0);
  await button(/执行请求/).click();
  await button('提交 L3 申请').waitFor();
  await reason.fill('需要提交简报更新请求');
  assert.deepEqual(await optionWidths(),widths);
  await shot('permission');
  await page.evaluate(()=>window.setHistory(true));
  await page.waitForFunction(()=>document.querySelector('.message-column').clientHeight>innerHeight);
  await page.locator('.message-scroll').evaluate(el=>{el.scrollTop=0;});
  assert.ok((await card.boundingBox()).y+(await card.boundingBox()).height>(await area.boundingBox()).y);
  await area.getByTitle('定位外发卡片').click();
  assert.ok((await card.boundingBox()).y+(await card.boundingBox()).height<=(await area.boundingBox()).y+1);
  await atBottom();
  await button('提交 L3 申请').click();
  assert.deepEqual((await actions()).map(call=>call.change),[{action:'request',peer:'design-team',agent:'studio',tier:'L3',reason:'需要提交简报更新请求'}]);
  assert.ok(!JSON.stringify(await actions()).includes('请核对摘要'));
  assert.equal(await input.inputValue(),'请核对摘要');
  await button('撤回申请').waitFor();
  await atBottom();
  await input.press('Enter');
  assert.equal(await button('确认发送').count(),0);
  // The remote side can downgrade a grant without changing this client's account revision.
  const updateTier=tier=>page.evaluate(tier=>window.updateTier(tier),tier);
  const granted=card.locator('.aimp-tier').filter({hasText:'L3'});
  await page.locator('.message-scroll').evaluate(el=>{el.scrollTop=0;});
  await page.locator('.jump-to-latest').waitFor();
  await updateTier('L3');
  await granted.waitFor();
  await page.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
  assert.equal(await page.locator('.message-scroll').evaluate(el=>el.scrollTop),0);
  await area.getByTitle('定位外发卡片').click();
  await atBottom();
  await input.press('Enter');
  await button('确认发送').waitFor();
  await page.evaluate(()=>{window.offline=true;window.updateTier('L3');});
  await button('重新核对').waitFor();
  assert.equal(await button('确认发送').count(),0);
  await input.press('Enter');
  assert.equal(await button('确认发送').count(),0);
  await page.evaluate(()=>{window.offline=false;});
  await button('重新核对').click();
  await granted.waitFor();
  assert.equal(await button('确认发送').count(),0);
  assert.equal(await input.inputValue(),'请核对摘要');
  await input.press('Enter');
  await button('确认发送').waitFor();
  await atBottom();
  await updateTier('L1');
  await button('提交 L3 申请').waitFor();
  await atBottom();
  await page.evaluate(()=>window.setHistory(false));
  assert.equal(await button('确认发送').count(),0);
  await updateTier('L3');
  await granted.waitFor();
  assert.equal(await button('确认发送').count(),0);
  assert.equal(await input.inputValue(),'请核对摘要');
  await input.press('Enter');
  await button('确认发送').waitFor();
  assert.equal((await actions()).length,1);
  await button('取消外发').click();
  await card.waitFor({state:'detached'});
  assert.equal(await input.inputValue(),'请核对摘要');

  await input.fill('本地草稿');
  await page.locator('#aimp-in-letter').getByRole('button',{name:'回复'}).click();
  await layout();
  assert.equal(await input.inputValue(),'');
  await input.fill('第一版已核对');
  await button('取消外发').click();
  await card.waitFor({state:'detached'});
  assert.equal(await input.inputValue(),'本地草稿');
  await page.getByRole('button',{name:'恢复草稿'}).click();
  await card.waitFor();
  assert.equal(await input.inputValue(),'第一版已核对');
  await input.press('Enter');
  await button(/继续编辑/).click();
  assert.equal(await input.inputValue(),'第一版已核对');
  await input.press('Enter');
  await button('确认发送').waitFor();
  await input.fill('封面与摘要均已核对，请更新第二版。');
  assert.equal(await button('确认发送').count(),0);
  await input.press('Enter');
  const confirm=button(/确认发送/);
  await confirm.waitFor();
  assert.match(await card.innerText(),/封面与摘要均已核对/);
  assert.equal((await actions()).length,1);
  await shot('confirm');
  await confirm.evaluate(el=>{el.click();el.click();});
  await page.waitForFunction(()=>typeof window.finish==='function');
  const [permission,send]=await actions();
  assert.equal(permission.action,'permission');
  assert.equal(send.action,'send');
  assert.equal(send.to,address);
  assert.equal(send.thread,'original-thread');
  assert.equal(send.body,'封面与摘要均已核对，请更新第二版。');
  await page.evaluate(()=>window.finish());
  await card.waitFor({state:'detached'});
  assert.equal((await actions()).length,2);
  assert.equal(await input.inputValue(),'本地草稿');
  const access=page.locator('.message-column .aimp-access-card');
  await access.getByRole('button',{name:'同意 L2'}).click();
  await access.getByRole('button',{name:'返回'}).click();
  assert.equal(await area.locator('.aimp-consent').count(),0);
  assert.equal((await actions()).length,2);
  assert.deepEqual(errors,[]);
  console.log(theme,width,'passed');
  await page.close();
 }
}finally{await browser.close();}
