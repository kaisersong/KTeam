// Run from the repository root with Playwright Chromium or KTEAM_BROWSER_CHANNEL=chrome.
import assert from 'node:assert/strict';
import {build} from 'esbuild';
import {chromium} from '@playwright/test';

const entry=`
 import './desktop/renderer/src/styles.css';
 import './desktop/renderer/src/settings.css';
 import './desktop/renderer/src/interaction.css';
 import {createRoot} from 'react-dom/client';
 import {Modal} from './desktop/renderer/src/components';
 import {InboxEntry,PeerMailContent} from './desktop/renderer/src/inbox';
 import {AttentionInbox} from './desktop/renderer/src/attention-workbench';
 const text='复核结果已整理，供你确认。\\n1. 含税金额 2260.00 元，税率 13%。\\n2. 不含税金额 2000.00 元，税额 260.00 元。\\n3. 核对结果与含税金额一致。';
 const base={from:'studio@design-team.example.test',act:'deliver',networkText:text,receivedAt:'2026-10-06T08:00:00Z',inbox:{read:false}};
 const mails=[{...base,id:'first'},{...base,id:'long',act:'propose',from:'a'.repeat(80)+'@example.test',networkText:text.repeat(12)+'<script>test</script>'},
  {id:'other',from:'other',act:'chat',preview:'仅有预览',inbox:{read:true}}];
 window.actions=[];
 createRoot(document.querySelector('main')).render(<Modal title="收件箱" className="inbox-dialog" onClose={()=>{}}>
  <AttentionInbox needsLoaded needsError="" onRetry={()=>{}} onOpen={()=>{}}>
   <h3>外部来信 · 3 封</h3>
   {mails.map(mail=><InboxEntry key={mail.id} item={mail} onChange={async action=>window.actions.push(action)}>
    <PeerMailContent mail={mail} onReview={id=>window.actions.push(id)}/>
   </InboxEntry>)}
  </AttentionInbox>
 </Modal>);
`;
const bundle=await build({stdin:{contents:entry,loader:'tsx',resolveDir:process.cwd()},jsx:'automatic',bundle:true,
 loader:{'.svg':'text'},outfile:'inbox.js',write:false});
const browser=await chromium.launch({channel:process.env.KTEAM_BROWSER_CHANNEL});
try{
 for(const width of [980,510,360]){
  const page=await browser.newPage({viewport:{width,height:800}});
  page.setDefaultTimeout(5000);
  await page.setContent('<!doctype html><html lang="zh-CN" data-app-theme="'+(width===980?'light':'dark')+'"><body><main></main></body></html>');
  for(const file of bundle.outputFiles){
   if(file.path.endsWith('.css'))await page.addStyleTag({content:file.text});
   if(file.path.endsWith('.js'))await page.addScriptTag({content:file.text});
  }
  const entries=page.locator('.inbox-entry');
  await entries.nth(2).waitFor();
  await page.evaluate(()=>Promise.all(document.getAnimations().filter(a=>a.effect?.getTiming().iterations!==Infinity).map(a=>a.finished)));
  const first=entries.first(),long=entries.nth(1);
  const body=first.locator('.peer-letter-body'),review=first.getByText('查看并判断');
  const rect=await body.boundingBox(),action=await review.boundingBox(),card=await first.boundingBox();
  assert.ok(rect.width>=card.width-36);
  assert.ok(action.y>=rect.y+rect.height&&action.width<rect.width/2);
  assert.equal((await body.innerText()).split('\n').length,4);
  assert.equal(await entries.nth(2).getByText('查看并判断').count(),0);
  const height=async()=> (await long.locator('.peer-letter-body').boundingBox()).height;
  const collapsed=await height();
  await long.getByText('展开全文').click();
  assert.ok(await height()>collapsed);
  assert.equal(await long.locator('script').count(),0);
  assert.ok(await entries.evaluateAll(rows=>rows.every(row=>row.scrollWidth<=row.clientWidth)));
  await long.getByText('收起').click();
  await review.click();
  assert.deepEqual(await page.evaluate(()=>window.actions),['first']);
  console.log({width,card:card.width,body:rect.width,action:action.width});
  await page.close();
 }
}finally{await browser.close();}
