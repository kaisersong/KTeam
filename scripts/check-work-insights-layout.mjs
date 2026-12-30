// Run after npm run build. Only the isolated aggregate store is used, never a real profile.
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {join} from 'node:path';
import {build} from 'esbuild';
import {chromium} from '@playwright/test';
import {WorkInsights} from '../dist/src/service/insights/collector.js';
import {purposes,subjects} from '../dist/src/protocol/work-insights.js';

const entry=`
 import {createRoot} from 'react-dom/client';
 import {WorkInsightsPage} from './desktop/renderer/src/insights/work-insights';
 import './desktop/renderer/src/styles.css';
 import './desktop/renderer/src/settings.css';
 import './desktop/renderer/src/interaction.css';
 createRoot(document.querySelector('main')).render(<WorkInsightsPage onClose={()=>document.body.dataset.closed='yes'}/>);
`;
const bundle=await build({stdin:{contents:entry,loader:'tsx',resolveDir:process.cwd()},jsx:'automatic',bundle:true,
 loader:{'.svg':'text'},outfile:'insights.js',write:false});
const directory={
 agent:[{id:'a',name:'小K助理'},{id:'b',name:'产品开发组'}],
 model:[{id:'x',name:'本地模型',route:'local'},{id:'y',name:'Development-model-extended-context-v2',route:'remote'}],
 peer:[{id:'p',name:'外部伙伴'}],
};
function populate(stats,advance){
 for(let day=0;day<7;day++){
  advance(day?86400000:2);
  for(let i=0;i<15+(day*7)%23;i++){
   const agent=i%3?'a':'b';
   const end=stats.begin({agent,model:i%4?'x':'y',purpose:i%2?purposes[i%purposes.length]:'dialog',retry:i%17===5});
   const input=12000+day*5500+i*90;
   end(i%17===5?undefined:{input,output:395+i,cached:day===3?undefined:Math.floor(input*day/8),written:400});
   if(i%3===0)stats.turn(agent,i%9===0);
   stats.activity(['direct','group','draft','control','phone','point','dictation','screen'][i%8]);
   if(i%8===0)stats.outgoing('p')(i%24===0?'rejected':'accepted');
   if(i%6===0)stats.incoming('p');
  }
  for(let i=0;i<18-day;i++){
   const outcome=i===5?'failed':i===12?'partial':i===15?'unverified':'success';
   stats.result(advance(1),undefined,{at:advance(1),origin:i===1?'proactive':'personal',
    subject:subjects[i%subjects.length],outcome,reason:outcome==='failed'?'tool':undefined});
  }
 }
}
const browser=await chromium.launch({channel:process.env.KTEAM_BROWSER_CHANNEL});
try{
 for(const width of [1230,945,710,465,360]){
  const db=new DatabaseSync(':memory:');
  let now=Date.UTC(2026,8,18,10);
  const stats=new WorkInsights(db,()=>now);
  const advance=n=>now+=n;
  const page=await browser.newPage({viewport:{width,height:850}});
  const errors=[];
  page.on('pageerror',e=>errors.push(String(e)));
  const calls=[];
  const handlers={
   workInsights:range=>{
    const data=stats.read(range,directory);
    return {...data,instanceId:'isolated',ownerEpoch:1,peerNamesUntil:data.peers.length?Date.now()+60_000:undefined};
   },
   changeWorkInsights:input=>{stats.change(input);return {ok:true};},
   lookupWorkInsights:()=>({items:[]}),
  };
  await page.exposeFunction('localAPI',(method,args)=>{
   calls.push(method);
   assert.ok(Object.hasOwn(handlers,method));
   return handlers[method](...args);
  });
  await page.setContent('<!doctype html><html lang="zh-CN" data-app-theme="'+(width%2?'dark':'light')+'"><body><main class="app-shell"></main></body></html>');
  await page.evaluate(()=>{
   window.kteam=new Proxy({},{get:(_,method)=>method==='onAimpChanged'?callback=>{
    window.addEventListener('fixture-update',callback);
    return ()=>window.removeEventListener('fixture-update',callback);
   }:(...args)=>window.localAPI(method,args)});
  });
  for(const file of bundle.outputFiles){
   if(file.path.endsWith('.css'))await page.addStyleTag({content:file.text});
   if(file.path.endsWith('.js'))await page.addScriptTag({content:file.text});
  }
  page.setDefaultTimeout(5000);
  const click=name=>page.getByRole('button',{name,exact:true}).click();
  const confirm=name=>page.getByRole('dialog').getByRole('button',{name,exact:true}).click();
  const snap=async(label='')=>{
   if(process.env.KTEAM_LAYOUT_OUTPUT)await page.screenshot({path:join(process.env.KTEAM_LAYOUT_OUTPUT,'work-'+width+label+'.png')});
  };
  await page.getByRole('heading',{name:'工作回顾',exact:true}).waitFor();
  await click('展开工作回顾');
  await page.getByRole('button',{name:'还原工作回顾'}).press('Escape');
  await page.getByRole('button',{name:'展开工作回顾'}).waitFor();
  await click('开启工作回顾');
  await confirm('取消');
  assert.equal(stats.running,false);
  await click('开启工作回顾');
  await confirm('开启统计');
  await page.locator('.wi-totals').waitFor();
  await page.getByText('这段时间没有完整的用量回报').waitFor();
  stats.activity('dictation');
  await click('刷新');
  const voice=page.locator('.wi-channels>div').filter({hasText:'语音协作'});
  await voice.locator('dl div').filter({hasText:'输入框听写'}).getByText('1',{exact:true}).waitFor();
  assert.equal(await voice.locator('strong').innerText(),'起草与控制 0 轮');
  populate(stats,advance);
  await click('刷新');
  await page.getByText(/小K助理/).waitFor({state:'attached'});
  await page.mouse.move(1,1);
  await snap();
  await click('往来 Agent 与联合交付');
  await page.getByText('外部伙伴').waitFor();
  const totals=await page.locator('.wi-aimp tbody td').allTextContents();
  const actions=calls.length;
  await page.evaluate(()=>window.dispatchEvent(new Event('fixture-update')));
  await page.getByText('全部往来').waitFor();
  assert.equal(await page.getByText('外部伙伴').count(),0);
  assert.deepEqual(await page.locator('.wi-aimp tbody td').allTextContents(),totals);
  assert.equal(calls.length,actions);
  if(width===1230)await page.clock.install();
  await click('刷新');
  await page.getByText('外部伙伴').waitFor();
  assert.equal(await page.locator('.wi-plot path').count(),2);
  const cached=await page.locator('.wi-plot .wi-reused path').getAttribute('d');
  assert.equal(cached.split('M').length,3,'a missing cache report must break the line');
  const overflow=await page.locator('.wi-page, .wi *, .wi-top').evaluateAll(nodes=>
   nodes.filter(n=>n.clientWidth>0&&n.scrollWidth>n.clientWidth+2).map(n=>[n.nodeName,n.className,n.scrollWidth,n.clientWidth]));
  assert.deepEqual(overflow,[],String(width)+': '+JSON.stringify(overflow));
  await page.getByRole('button',{name:/数据分析 · 成功/}).first().click();
  await page.getByText('原工作当前不可查，仅保留统计。').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('dialog').waitFor({state:'detached'});
  await click('小K主动');
  assert.equal(await page.locator('.wi-results tbody tr').count(),1);
  assert.equal(await page.locator('.wi-results .wi-number').count(),0);
  await click('其他协作');
  assert.equal(await page.locator('.wi-results .wi-number').count(),0);
  assert.match(await page.locator('#wi-work').innerText(),/跨设备独立文件检查/);
  await click('全部');
  await page.locator('#wi-trend').evaluate(n=>n.scrollIntoView());
  await page.getByRole('slider').press('Home');
  assert.equal(await page.getByRole('slider').getAttribute('aria-valuenow'),'1');
  await snap('-trend');
  await click('请求');
  assert.equal(await page.locator('.wi-plot path').count(),1);
  await page.locator('#wi-participants').evaluate(n=>n.scrollIntoView());
  await snap('-participants');
  if(width===1230){
   const count=calls.length;
   await page.clock.fastForward(60_001);
   await page.getByText('全部往来').waitFor();
   assert.equal(await page.getByText('外部伙伴').count(),0);
   assert.equal(calls.length,count);
  }
  await click('今天');
  await page.locator('.wi-plot .wi-primary rect').waitFor({state:'attached'});
  await click('管理统计');await click('暂停统计');await confirm('暂停统计');
  await page.getByText(/已暂停，显示暂停前的结果/).waitFor();
  await click('管理统计');await click('从现在继续');await confirm('从现在继续');
  await page.getByText(/区间内含中断/).waitFor();
  stats.inconsistent();
  await click('刷新');
  await page.getByText(/统计已中断/).first().waitFor();
  advance(5*86400000);
  await click('管理统计');await click('从现在继续');await confirm('从现在继续');
  await page.getByText(/部分记录可能缺失/).first().waitFor();
  await click('请求');
  await page.getByText('这段时间的请求统计已中断').waitFor();
  await click('近 7 天');
  await click('请求');
  const slider=page.getByRole('slider');
  await slider.press('End');await slider.press('ArrowLeft');
  const date=await page.locator('.wi-readout time').innerText();
  assert.match(await slider.getAttribute('aria-valuetext'),/请求 — 次，当日统计有中断/);
  assert.match(await page.locator('.wi-readout').innerText(),/含重试 — 次/);
  await click('Token');
  assert.match(await slider.getAttribute('aria-valuetext'),/Token —，缓存命中 —，当日统计有中断/);
  advance(86400000);
  stats.begin({purpose:'dialog',agent:'a',model:'x',retry:false})({input:120,output:80,cached:95});
  await click('刷新');
  await page.locator('[role=slider][aria-valuenow="5"]').waitFor();
  assert.equal(await page.locator('.wi-readout time').innerText(),date);
  await slider.focus();
  await slider.evaluate(n=>n.scrollIntoView({block:'center'}));
  await snap('-gap');
  await slider.press('End');
  assert.match(await slider.getAttribute('aria-valuetext'),/Token 200，缓存命中 95/);
  await click('管理统计');await click('清空统计');await confirm('清空统计');
  await page.getByRole('button',{name:'开启工作回顾'}).waitFor();
  assert.equal(stats.read('all').usage.requests,0);
  assert.equal(calls.filter(x=>x==='lookupWorkInsights').length,1);
  db.exec('UPDATE summary_control SET version=version+1');
  await click('开启工作回顾');
  await confirm('开启统计');
  await page.getByRole('alert').filter({hasText:'请更新 KTeam'}).waitFor();
  await click('重新读取');
  await page.getByRole('alert').filter({hasText:'请更新 KTeam'}).waitFor();
  assert.equal(await page.getByRole('button',{name:'开启工作回顾'}).count(),0);
  db.exec('UPDATE summary_control SET version=version-1');
  await click('重新读取');
  await page.getByRole('button',{name:'开启工作回顾'}).waitFor();
  assert.equal(await page.locator('body').getAttribute('data-closed'),null);
  await page.getByRole('button',{name:'关闭工作回顾'}).press('Escape');
  assert.equal(await page.locator('body').getAttribute('data-closed'),'yes');
  assert.deepEqual(errors,[]);
  console.log('Passed',width);
  await page.close();
  stats.close();
  db.close();
 }
}finally{await browser.close();}
