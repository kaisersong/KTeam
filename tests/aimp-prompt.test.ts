import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {attachmentHints,jointPrompt as match,promptPeers,vocabulary} from '../desktop/renderer/src/aimp-prompt.js';
import type {Collaborator} from '../desktop/renderer/src/aimp-collab-model.js';
import {singleRequest,resolveSingle} from '../desktop/renderer/src/aimp-delegate.js';
import type {NetworkView} from '../src/protocol/aimp-network.js';

const asset=JSON.parse(readFileSync('desktop/skills/aimp/assets/joint-prompts.json','utf8'));
const words=vocabulary(asset)!;
const jointPrompt=(text:string)=>match(text,words);

test('spoken requests can omit punctuation, but mentions and requests to wait stay local',()=>{
 const parse=(s:string)=>singleRequest(s,words);
 for(const [draft,body] of [
  ['帮我问问Beta怎么关掉提醒','怎么关掉提醒'],
  ['小k问下 beta明天要带什么','明天要带什么'],
  ['替我问Beta消息到了没有','消息到了没有'],
  ['问下Beta这样行不行','这样行不行'],
  ['帮我问一下Beta周四能开会吗','周四能开会吗']
 ] as const)assert.deepEqual(parse(draft),{label:/Beta/.test(draft)?'Beta':'beta',agent:'beta',body},draft);
 assert.equal(singleRequest('问下beta怎么开始',{...words,delegateQuestions:undefined}),undefined);
 assert.equal(vocabulary({...asset,delegateQuestions:['\\d+']}),undefined);
 for(const draft of [
  '问问Beta，怎么处理？先别真发','请Beta拟个标题只写草稿','问问Beta，怎么处理不用发出去',
  '问问 Beta，周一可以吗？不用发出去','让 beta 帮我写一段等我确认后再发','问问beta今天去吗 先不联系',
  '让Beta整理行程，先给我过目','问问beta，明天还去吗? 别 真 的 发','问下beta怎么处理？只问小k',
  '问问 Beta，周三有空吗？暂缓','问问Beta怎么处理，先等等','请 Beta 帮我起草一封信',
  '问 Beta，明天能开会吗？仅拟稿','问 Beta：“周一有空吗？”','问问Beta，引用：上次是几点？',
  '问问beta 的价格是多少','问问beta是什么意思','问问beta怎么用','问问beta，是什么产品',
  '问问beta是谁','问问Beta和Alpha谁更快','帮我问Beta，明天去不去，顺便问Alpha后天呢'
 ])assert.equal(parse(draft),undefined,draft);
});

test('single delegation uses Skill phrases, preserves the question and does not intercept mentions or discussions',()=>{
 const parse=(s:string)=>singleRequest(s,words);
 assert.deepEqual(parse('小K，帮我问问 Alpha Lab，晚上离线还能收到吗？'),
   {label:'Alpha Lab',agent:'alphalab',body:'晚上离线还能收到吗？'});
 assert.equal(parse('请 Beta 帮我想个开头')?.body,'帮我想个开头');
 assert.equal(parse('让 beta 把这句写短些')?.agent,'beta');
 assert.equal(parse('问下 Beta：为什么收不到？')?.body,'为什么收不到？');
 assert.equal(singleRequest('替我问问 beta，明天几点？',{...words,ask:[]}),undefined);
 assert.equal(vocabulary({...asset,delegateActions:['.*']}),undefined);
 for(const text of ['Beta 说过什么？','问问 Beta 是什么意思','帮我看看 Beta 的回答','请介绍一下 Beta',
  '如果让 Beta 写文案','不要让 beta 给建议','问问 Beta，先别联系别人','“问问 Beta，明天几点？”',
  '让 Beta 和 Alpha 一起写','问问 Beta、Alpha，明天几点？','请 beta 把这句话改好，再让 Alpha 复核',
  '问问 Beta，明天几点？\n> 原消息 [a/b]','问下 beta，@someone 何时到？'])
   assert.equal(parse(text),undefined,text);
});

test('a short name is never sufficient for a duplicate, unbound, restricted or revoked contact',()=>{
 const request=singleRequest('问问 beta，如何开始？',words)!;
 const own='desk@local.example.org',peer='beta@local.example.org';
 const network:NetworkView={revision:'v',address:own,handle:'local',status:'connected',autoReply:[peer],
  rules:[{address:peer,target:'assistant',ownerBound:true}],
  directory:{pending:[],contacts:[{own:true,handle:'local',agents:[peer],grants:[
   {mine:true,address:own,peer:'local',agent:'desk',tier:'L3'},
   {mine:false,address:peer,peer:'local',agent:'beta',tier:'L3'},
  ]}]}};
 const resolve=(local:string[]=[])=>resolveSingle(request,network,local.map(name=>({id:'local',name})));
 assert.deepEqual(resolve(),{to:peer,owner:'self',revision:'v',body:'如何开始？'});
 assert.ok(resolve(['Beta'])?.blocked);
 const dir=network.directory!;
 dir.contacts.push({handle:'another',agents:['beta@another.example.org']});
 assert.ok(resolve()?.blocked);dir.contacts.pop();
 network.rules![0]!.keyword='only';assert.ok(resolve()?.blocked);
 delete network.rules![0]!.keyword;
 dir.contacts[0]!.grants![0]!.tier='L2';assert.ok(resolve()?.blocked);
 dir.contacts[0]!.grants![0]!.tier='L3';network.autoReply=[];assert.ok(resolve()?.blocked);
 network.rules=[];assert.ok(resolve()?.blocked);
});

test('prefer one owner route only for a dormant external session of the exact application',()=>{
 const request=singleRequest('问问 Muse，明天几点？',words)!;
 const own='desk@local.example.org',to='muse@local.example.org';
 const net:NetworkView={revision:'r',address:own,handle:'local',status:'connected',autoReply:[to],
  rules:[{address:to,target:'assistant',ownerBound:true}],
  directory:{pending:[],contacts:[{own:true,handle:'local',agents:[to],grants:[
   {mine:true,address:own,peer:'local',agent:'desk',tier:'L3'},
   {mine:false,address:to,peer:'local',agent:'muse',tier:'L3'},
  ]}]}};
 const connection={driver:'muse',id:'link',name:'Muse',botId:'local',status:'connected',receiving:false,revision:4};
 const bot={id:'local',name:'Muse',runtimeSource:'kteam-external-agent',connection,directoryMember:true,
  isAssistant:false,binding:null,status:'offline'};
 const pick=()=>resolveSingle(request,net,[bot]);
 assert.deepEqual(pick(),{to,body:'明天几点？',owner:'self',revision:'r',dormant:{link:'link',bot:'local',revision:4}});
 for(const edit of [{receiving:true},{receiving:undefined},{id:''},{driver:'lingee'},{name:'Another'},
  {status:'revoked'},{revision:NaN},{botId:'other'}])
  assert.ok(resolveSingle(request,net,[{...bot,connection:{...connection,...edit} as typeof connection}])?.blocked);
 for(const edit of [{isAssistant:true},{status:'online'},{directoryMember:false},{binding:{}},
  {runtimeSource:'kteam-native-agent'},{connection:null}])
  assert.ok(resolveSingle(request,net,[{...bot,...edit}])?.blocked);
 assert.ok(resolveSingle(request,net,[bot,{...bot,id:'another'}])?.blocked);
 const contacts=net.directory!.contacts;
 contacts.push({handle:'remote',agents:['muse@remote.example.org']});
 assert.ok(pick()?.blocked);contacts.pop();
 contacts[0]!.grants![1]!.tier='L2';
 assert.ok(pick()?.blocked);
 contacts[0]!.grants![1]!.tier='L3';
 net.rules![0]!.ownerBound=false;
 assert.ok(pick()?.blocked);
});

test('only literal phrases from a valid Skill activate a joint preview',()=>{
 const custom=vocabulary({...asset,labels:['双人复核','a.*'],actions:['携手']})!;
 assert.equal(match('联合任务：评审',custom),undefined);
 assert.deepEqual(match('双人复核：评审',custom),{goal:'评审'});
 assert.equal(match('abc：评审',custom),undefined);
 assert.equal(match('让 alpha 和 bravo 一起评审',custom),undefined);
 assert.deepEqual(match('让 alpha 和 bravo 携手评审',custom),{goal:'评审',recipients:['alpha','bravo']});
 for(const bad of [null,[],{...asset,version:2},{...asset,join:['']},{...asset,exclude:[42]},{...asset,commands:['bad\nname']}]){
  assert.equal(vocabulary(bad),undefined);
 }
});

test('attachment goals restrict automatic routes without granting new cloud access or duplicate sends',()=>{
 const hints=(text:string,cloud=true)=>attachmentHints(words,text,cloud);
 assert.deepEqual(hints('交换图片'),{suggested:true,mode:'auto',routes:['lan','tailscale','r2'],needsCloud:false});
 assert.deepEqual(hints('交换附件',false).routes,['lan','tailscale']);
 assert.equal(hints('交换文件，优先局域网，然后 Tailscale 和加密 R2').mode,'auto');
 assert.deepEqual(hints('交换文件，不用加密 R2').routes,['lan','tailscale']);
 assert.deepEqual(hints('请交换附件，禁止上云').routes,['lan','tailscale']);
 assert.deepEqual(hints('附件协作，仅走局域网').routes,['lan']);
 assert.deepEqual(hints('交换图表，只通过 Tailscale').routes,['tailscale']);
 assert.equal(hints('交换附件，分别测试局域网和加密 R2',false).needsCloud,true);
 assert.deepEqual(hints('交换附件，分别测试局域网和加密 R2').routes,['lan','r2']);
 assert.equal(hints('两组通过局域网直传，三方通过 Tailscale 和加密 R2 中转分别双向互传。').mode,'verify');
});

const peer=(handle:string,agent='desk',link=handle):Collaborator=>({handle,link,address:agent+'@'+handle+'.aimp.space'});
const left=peer('team-alpha-7'),right=peer('studio-bravo-8');
const all=[left,right];
const select=(a:string,b:string,candidates=all)=>promptPeers({goal:'审稿',recipients:[a,b]},candidates);

test('joint task commands keep the actual goal, including line breaks and source material',()=>{
 for(const lead of ['/aimp ','/skill aimp ','联合任务：','请帮我发起一个联合任务，','小K，请新建一项联合任务：','/joint ','  联合任务\n']){
  const goal='评审草案\nA. 保留标点，勿改动\nB. 让 alpha 和 bravo 一起检查';
  assert.deepEqual(jointPrompt(lead+goal+' '),{goal});
 }
 assert.deepEqual(jointPrompt('联合任务：'),{goal:''});
 assert.deepEqual(jointPrompt('联合任务：A 和 B 的差异分析'),{goal:'A 和 B 的差异分析'});
 assert.deepEqual(jointPrompt('联合任务：对照 A 与 B 的材料'),{goal:'对照 A 与 B 的材料'});
});

test('only an explicit leading pair names collaborators',()=>{
 for(const text of ['小K，让 alpha 和 bravo 一起评审候选稿','让alpha和bravo一起评审候选稿','@alpha @bravo 一起评审候选稿','让 alpha、bravo 联合评审候选稿',
  '请 alpha 和 bravo 协作评审候选稿','联合任务：让 @alpha 和 @bravo 一起评审候选稿',
  '/aimp @alpha @bravo 评审候选稿','联合任务 @alpha @bravo 评审候选稿','联合任务 alpha 和 bravo 评审候选稿','请 @alpha @bravo 一起评审候选稿','/joint @alpha @bravo 评审候选稿','小k，请让 alpha与bravo 共同评审候选稿']){
  const value=jointPrompt(text);
  assert.deepEqual(value,{goal:'评审候选稿',recipients:['alpha','bravo']},text);
  assert.deepEqual(promptPeers(value!,all),all);
 }
 assert.deepEqual(jointPrompt('请 alpha 和 bravo 协作完成计划'),{goal:'完成计划',recipients:['alpha','bravo']});
 assert.deepEqual(jointPrompt('联合任务：让 @'+left.address+' 和 @'+right.address+' 一起评审\n复核指标'),
  {goal:'评审\n复核指标',recipients:[left.address,right.address]});
});

test('discussion, questions, quotations, negation and other commands stay in chat',()=>{
 for(const text of ['联合任务是什么','请说明如何发起联合任务','联合任务 怎么设置','联合任务：如何开始？',
  '请不要发起联合任务，评审草稿','联合任务：不要外发','不要让 alpha 和 bravo 一起评审',
  '例如：让 alpha 和 bravo 一起评审','“联合任务：评审”','> 联合任务：评审','示例\n联合任务：评审',
  '让 alpha 和 bravo 一起评审可以吗？','alpha 和 bravo 一起评审了方案','请 alpha 和 bravo 各自回复',
  '请转发 alpha 和 bravo 的消息','/aimp-other 评审','/jointly hello','/other 联合任务：评审','小K，别发起联合任务']){
  assert.equal(jointPrompt(text),undefined,text);
 }
});

test('never invent a pair for extra, missing or unknown names',()=>{
 for(const text of ['联合任务：评审新版本','联合任务：@alpha 评审','联合任务 @alpha @bravo @charlie 评审',
  '联合任务：让 alpha、bravo、charlie 一起评审','联合任务：让 alpha 和 bravo 以及 charlie 一起评审',
  '联合任务：请 alpha 和 unknown 一起评审','联合任务：评审资料\n@alpha @bravo']){
  const task=jointPrompt(text);
  assert.ok(task,text);
  assert.deepEqual(promptPeers(task,all),[],text);
 }
});

test('full addresses and unique handles take precedence over whole-segment aliases',()=>{
 const alias=peer('alpha'),second=peer('alpha','other');
 assert.deepEqual(select('alpha','bravo',[left,right,alias]),[alias,right]);
 assert.deepEqual(select('@'+second.address,'bravo',[left,right,alias,second]),[second,right]);
 assert.deepEqual(select('alpha','bravo',[left,right,alias,second]),[]);
 assert.deepEqual(select('bravo','ALPHA'),[right,left]);
 assert.deepEqual(select('alpha','bravo',[left,right,peer('lab-alpha')]),[]);
 for(const term of ['','alp','team-al','pha','alpha-7','desk','missing','alpha.example','other@team-alpha-7.aimp.space']){
  assert.deepEqual(select(term,'bravo'),[],term);
 }
});

test('two distinct eligible collaborators are required even for explicit addresses',()=>{
 assert.deepEqual(select('alpha','alpha'),[]);
 assert.deepEqual(select('alpha',left.address),[]);
 const other=peer(left.handle,'other');
 assert.deepEqual(select(left.address,other.address,[left,other]),[]);
 assert.deepEqual(select('alpha','bravo',[left,{...right,link:left.link}]),[]);
 assert.deepEqual(select('alpha','bravo',[left]),[]);
});
