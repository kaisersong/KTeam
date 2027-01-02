import assert from 'node:assert/strict';

// Explicit opt-in network acceptance on an isolated installation. The production host,
// GitHub releases, signature verifier, renderer and Wasm worker all participate.
export async function checkOfficialPlugins({page,api,assistant,agent,screenshot,choose}){
 const button=name=>page.getByRole('button',{name,exact:true});
 const dialog=name=>page.getByRole('dialog',{name,exact:true});
 const target={botId:assistant.botId,roomId:assistant.roomId};
 const keys=['kteam.brief/today','kteam.nebula/explore','delivery.changes/review'];
 const names=['简报','本体星云','版本评审'];
 const read=()=>api.officialPlugins('local');
 const linked=async count=>{
  assert.deepEqual((await api.getBotPlugins(target)).layout.pinned,keys.slice(0,count));
  assert.deepEqual((await api.getBotPlugins({botId:agent.bot.id,roomId:agent.roomId})).layout.entries,[]);
 };
 const settings=async()=>{
  await button('设置').click();
  await button('工具管理').click();
  await page.getByRole('tab',{name:'插件',exact:true}).click();
  await page.locator('.bp-list').waitFor();
  await button('检查更新').waitFor();
  assert.equal(await page.locator('.op-list [role=alert]').count(),0);
 };
 const visible=async selector=>page.locator(selector).first().waitFor();
 const commit=async (name,verb,shot)=>{
  const modal=dialog(verb+'「'+name+'」');
  const ok=modal.getByRole('button',{name:'确认'+verb,exact:true});
  await ok.waitFor();
  if(shot)await screenshot(shot);
  await ok.click();
  await modal.waitFor({state:'hidden'});
  await page.locator('.op-list [role=status]').filter({hasText:'已'+verb+'「'+name+'」'}).waitFor();
  await page.locator('.bp-list').waitFor();
  await button('检查更新').waitFor();
 };
 const manage=async(name,action,label=action)=>{
  await button('管理 · '+name).click();
  await page.getByRole('article',{name,exact:true}).getByRole('button',{name:label,exact:true}).click();
  await commit(name,action);
 };
 const install=async(name,verb='安装')=>{
  await button(verb+' · '+name).click();
  await commit(name,verb,verb==='更新'?'official-update-'+names.indexOf(name):undefined);
 };
 const associate=async name=>{
  await button('关联 · '+name).click();
  await button('保存更改').click();
  await page.locator('.bp-footer [role="status"]').waitFor();
 };
 const composer=page.locator('.composer textarea').first();
 const draft='保留未发送的草稿';
 const close=async name=>{await page.keyboard.press('Escape');await dialog(name).waitFor({state:'hidden'});};
 page.setDefaultTimeout(21000);
 await page.setViewportSize({width:1400,height:945});
 await composer.fill(draft);
 await settings();
 const first=await read();
 assert.equal(first.plugins.length,3);
 assert.ok(first.plugins.every(item=>item.release?.api===1));
 await screenshot('official-catalog');
 await button('更新 · 简报').click();
 await button('确认更新').waitFor();
 await dialog('更新「简报」').getByRole('button',{name:'取消',exact:true}).click();
 assert.equal((await read()).revision,first.revision);
 for(const name of names.slice(0,2)){
  await install(name,'更新');
  await linked(2);
 }
 await install('版本评审');
 await linked(2);
 await associate('版本评审');
 await linked(3);
 const all=await read();
 assert.ok(all.plugins.every(p=>p.installed.source==='verified'&&p.installed.version===p.release.version));
 await page.emulateMedia({colorScheme:'dark'});
 await page.locator('[data-app-theme="dark"]').first().waitFor();
 await page.locator('.op-list').scrollIntoViewIfNeeded();
 await button('管理 · 简报').click();
 await screenshot('official-installed-dark');
 await page.setViewportSize({width:930,height:760});
 assert.equal(await page.locator('.op-row').evaluateAll(rows=>rows.filter(r=>r.scrollWidth>r.clientWidth+1).length),0);
 await screenshot('official-narrow');
 await page.setViewportSize({width:1400,height:945});
 await page.emulateMedia({colorScheme:'light'});
 await button('返回会话').click();
 assert.equal(await composer.inputValue(),draft);
 await button('版本评审').waitFor();
 await button('简报').click();
 await visible('.op-agenda-tabs');
 await button('日程').click();
 assert.equal(await button('日程').getAttribute('aria-pressed'),'true');
 await screenshot('official-agenda');
 await button('盯办与团队').click();
 await page.locator('.op-agenda h3').filter({hasText:'团队事项'}).waitFor();
 await button('往期简报').click();
 await page.getByLabel('简报时段',{exact:true}).selectOption('evening');
 await button('简报安排').click();
 await visible('.op-agenda .assistant-daily-choices');
 await screenshot('official-brief');
 await close('简报');
 await button('本体星云').click();
 await button('打开本机快照').waitFor();
 choose(JSON.stringify({format:'kteam-nebula/1',topics:['工作计划','界面设计','评审记录','交付准备','任务协同'],
  sources:[['G1',200],['H1',300],['G2',400],['H3',500],['H2',600]],
  links:[[0,0,'mentions'],[0,1,'discusses'],[1,1,'discusses'],[2,2,'mentions'],[3,3,'discusses'],[4,4,'mentions']]}));
 await button('打开本机快照').click();
 await button('会议脉络').click();
 assert.equal(await button('会议脉络').getAttribute('aria-pressed'),'true');
 assert.equal(await page.locator('.on-filters button[title="显示群消息"]').count(),1);
 await button('放大').click();
 await page.waitForFunction(()=>document.querySelector('.on-toolbar output')?.textContent!=='100%');
 await button('复位视角').click();
 await button('知识主题').click();
 await screenshot('official-graph');
 await button('关闭星云').click();
 await button('版本评审').click();
 const review=dialog('版本评审');
 await visible('.tp-metric strong');
 assert.equal(await review.locator('.tp-origin span[title="delivery.changes"]').textContent(),
  '官方插件 · 版本评审 '+all.plugins.find(p=>p.id==='delivery.changes').installed.version);
 await review.getByLabel('文件范围',{exact:true}).selectOption('仅看净减少');
 await button('分析变更').click();
 await visible('.tp-metric:not([inert]) strong');
 await page.waitForFunction(()=>!document.querySelector('[inert] .tp-metric')&&
  +document.querySelectorAll('.tp-metric strong')[1]?.textContent < +document.querySelectorAll('.tp-metric strong')[2]?.textContent);
 await screenshot('official-review');
 await close('版本评审');
 await settings();
 for(const name of names.slice(0,2)){
  const previous=all.plugins.find(p=>p.name===name).installed.previousVersion;
  assert.ok(previous);
  await manage(name,'回退','回退到 '+previous);
  await linked(3);
  assert.equal((await read()).plugins.find(p=>p.name===name).installed.version,previous);
 }
 await button('返回会话').click();
 await button('简报').click();
 await visible('section[aria-label="简报"] .assistant-daily-choices');
 assert.equal(await page.locator('.op-agenda').count(),0);
 await close('简报');
 await settings();
 for(const name of names.slice(0,2))await install(name,'更新');
 for(const name of names.toReversed())await manage(name,'移除');
 await linked(0);
 assert.ok((await read()).plugins.every(p=>!p.installed));
 await screenshot('official-clean');
 for(const name of names){
  await install(name);
  await associate(name);
 }
 await linked(3);
 await button('返回会话').click();
 assert.equal(await composer.inputValue(),draft);
 console.log('Verified signed downloads, install, upgrade, rollback, removal, reinstallation, Bot opt-in, draft preservation and three interactive views.');
}
