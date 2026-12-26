// Run with Playwright Chromium or KTEAM_BROWSER_CHANNEL=chrome.
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {chromium} from '@playwright/test';

const entry=`
 import './desktop/renderer/src/styles.css';
 import './desktop/renderer/src/settings.css';
 import './desktop/renderer/src/interaction.css';
 import './desktop/renderer/src/aimp-network.css';
 import {createRoot} from 'react-dom/client';
 import {PermissionRow} from './desktop/renderer/src/aimp-permission';
 window.actions=[];
 const grant={mine:false,agent:'studio',peer:'example',address:'studio@example.aimp.space',tier:'L1',request:{status:'lowered',tier:'L2'}};
 const change=action=>window.actions.push(action);
 createRoot(document.querySelector('main')).render(<section className="settings-block aimp-panel">
  <PermissionRow grant={{...grant,mine:true,address:'team@workspace.aimp.space',tier:'L2',request:{status:'accepted',tier:'L2'}}} change={change}/>
  <PermissionRow grant={grant} change={change}/>
 </section>);
`;
const bundle=await build({stdin:{contents:entry,loader:'tsx',resolveDir:process.cwd()},jsx:'automatic',bundle:true,
 outfile:'permission.js',write:false});
const browser=await chromium.launch({channel:process.env.KTEAM_BROWSER_CHANNEL});
try{
 for(const [theme,width] of [['dark',800],['light',650],['dark',340]]){
  const page=await browser.newPage({viewport:{width,height:640},deviceScaleFactor:2});
  page.setDefaultTimeout(4000);
  await page.setContent('<!doctype html><html lang="zh-CN" data-app-theme="'+theme+'"><body><main style="padding:10px 16px;background:var(--settings-surface,#fff)"></main></body></html>');
  for(const file of bundle.outputFiles){
   if(file.path.endsWith('.css'))await page.addStyleTag({content:file.text});
   if(file.path.endsWith('.js'))await page.addScriptTag({content:file.text});
  }
  const button=name=>page.getByRole('button',{name});
  const l2=button(/^申请 L2/),l3=button(/^申请 L3/);
  await l2.click();
  const check=async(option,pressed)=>{
   assert.equal(await option.getAttribute('aria-pressed'),String(pressed));
   assert.equal(await option.evaluate(el=>getComputedStyle(el).borderStyle),pressed?'solid':'dashed');
   assert.equal(await option.locator('svg').count(),pressed?1:0);
  };
  await check(l2,true);await check(l3,false);
  assert.ok(await button('提交 L2 申请').isDisabled());
  assert.ok(await page.locator('.aimp-consent').evaluateAll(rows=>rows.every(row=>row.scrollWidth<=row.clientWidth)));
  if(process.env.KTEAM_PREVIEW_DIR)await page.locator('main').screenshot({path:process.env.KTEAM_PREVIEW_DIR+'/permission-'+width+'.png',animations:'disabled'});
  await page.getByLabel('申请用途').fill('核对项目交付');
  await l3.press('Space');
  await check(l2,false);await check(l3,true);
  await button('取消').click();
  await check(l3,false);
  await button('降为 L1').click();
  await button('返回').click();
  assert.deepEqual(await page.evaluate(()=>window.actions),[]);
  await l2.click();
  assert.equal(await page.getByLabel('申请用途').inputValue(),'');
  await page.getByLabel('申请用途').fill('核对项目交付');
  await button('提交 L2 申请').click();
  assert.deepEqual(await page.evaluate(()=>window.actions),[{action:'request',peer:'example',agent:'studio',tier:'L2',reason:'核对项目交付'}]);
  console.log(theme,width,'passed');
  await page.close();
 }
}finally{await browser.close();}
