import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {act,createElement,useState} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {privateTempDir} from './helpers/private-temp.js';
import {withClickDom} from './helpers/react-act-dom.js';
import {createDesktopAPI,DESKTOP_METHODS,dispatchDesktop} from '../desktop/semantic-api.js';
import {attachmentDirections,canSelect,collaborationCandidates,collaborationPreview,readyToShare} from '../desktop/renderer/src/aimp-collab-model.js';
import type {CollaborationAction,CollaborationJob,NetworkView} from '../src/protocol/aimp-network.js';

const self='desk@local.aimp.space',first='agent@studio.aimp.space',second='agent@reviewer.aimp.space';
test('route totals distinguish a pair, asymmetric delivery, and all three participants',()=>{
 const sent=(from:'k'|'a'|'b',to:'k'|'a'|'b')=>({from,to,status:'received' as const});
 const pair=[sent('a','b'),sent('b','a')];
 assert.equal(attachmentDirections([...pair,...pair],4),'A ↔ B');
 assert.equal(attachmentDirections([sent('b','k'),sent('k','a')],2),'小K → A，B → 小K');
 assert.equal(attachmentDirections(pair,4),'');
 assert.equal(attachmentDirections([{...pair[0]!,status:'stored'},pair[1]!],2),'');
 assert.equal(attachmentDirections([...pair,sent('k','a'),sent('k','b'),sent('a','k'),sent('b','k')],6),'三方互传');
});

function snapshot():Extract<NetworkView,{status:'connected'}>{
 const addresses=[first,second];
 return {status:'connected',address:self,handle:'local',revision:'rev',autoReply:addresses,
  rules:addresses.map(address=>({address,target:'assistant',ownerBound:true})),
  directory:{pending:[],contacts:addresses.map((address,i)=>{
   const handle=i?'reviewer':'studio';
   return {handle,agents:[address],ownerLink:{id:String(i+1).repeat(32),status:'active',requester:'local'},
    grants:[{peer:handle,address:self,mine:true,tier:'L3',agent:'desk'},{peer:handle,address,mine:false,tier:'L3',agent:'agent'}]};
  })}};
}

test('the semantic desktop action is limited to the signed-in host collaboration route',async()=>{
 const calls:any[]=[];
 const api=createDesktopAPI(async(...args)=>{calls.push(args);return {jobs:[]};});
 assert.ok(DESKTOP_METHODS.includes('aimpCollaboration'));
 await dispatchDesktop(api,'aimpCollaboration',[{action:'list'}]);
 assert.deepEqual(calls,[['/v1/aimp-network/collaboration',{action:'list'}]]);
});

test('collaborators require current links, distinct accounts, both exact L3 grants and unfiltered owner-bound automation',()=>{
 const choices=collaborationCandidates(snapshot());
 assert.deepEqual(choices.map(c=>c.address),[first,second]);
 const a=choices[0]!,b=choices[1]!;
 assert.equal(canSelect([a],{...a,address:'other@studio.aimp.space'}),false);
 assert.equal(canSelect([a],{...b,link:a.link}),false);
 assert.equal(readyToShare(choices,choices,'one\ntwo'),true);
 assert.equal(readyToShare(choices,[a,{...b,link:'replaced'}],'goal'),false);
 assert.equal(readyToShare(choices,[a,a],'goal'),false);
 assert.equal(readyToShare(choices,choices,'  '),false);
 assert.equal(readyToShare(choices,choices,'x'.repeat(2001)),false);
 for(const mutate of [
  (v:ReturnType<typeof snapshot>)=>{v.directory!.contacts[1]!.own=true;},
  (v:ReturnType<typeof snapshot>)=>{v.directory!.contacts[1]!.ownerLink!.status='pending';},
  (v:ReturnType<typeof snapshot>)=>{v.directory!.contacts[1]!.grants![1]!.tier='L2';},
  (v:ReturnType<typeof snapshot>)=>{v.directory!.contacts[1]!.grants![0]!.address='other@local.aimp.space';},
  (v:ReturnType<typeof snapshot>)=>{v.autoReply=[first];},
  (v:ReturnType<typeof snapshot>)=>{v.rules![1]!.keyword='review';},
  (v:ReturnType<typeof snapshot>)=>{delete v.rules![1]!.ownerBound;},
  (v:ReturnType<typeof snapshot>)=>{v.rules![1]!.blocked=true;},
 ]){
  const view=snapshot();mutate(view);
  assert.deepEqual(collaborationCandidates(view),[a]);
 }
});

test('ordinary or wrong-thread mail never adopts a collaboration preview',()=>{
 const id='a'.repeat(32),thread='collab_'+id+'_a';
 const message=(data:object)=>'AIMP-COLLAB/1\n'+JSON.stringify({id,slot:'a',...data});
 const proposal={thread,act:'propose',status:'waiting',body:message({kind:'assign',task:'a task'})};
 const result={thread,act:'deliver',body:message({kind:'result',revision:'a change'})};
 const failure={thread,act:'deliver',body:message({kind:'failure',step:'review',code:'timeout',attempt:2})};
 assert.equal(collaborationPreview(proposal)?.text,'a task');
 assert.equal(collaborationPreview(result)?.text,'a change');
 assert.deepEqual(collaborationPreview(failure),{title:'联合任务 · 失败报告',text:'互评阶段模型处理超时，已尝试 2 次。'});
 for(const obj of [{...proposal,thread:'other'},{...proposal,status:undefined},{...result,act:'chat'},
  {...failure,act:'propose'},{...failure,status:'waiting'},{...failure,body:failure.body.replace('timeout','private error')},
  {...result,thread:'collab_'+id+'_b'},{...proposal,body:'AIMP-COLLAB/1\n{'},{...result,body:message({kind:'result',revision:[]})}]){
  assert.equal(collaborationPreview(obj),undefined);
 }
});

async function renderer(t:TestContext){
 const buildResult=await build({
  stdin:{resolveDir:join(process.cwd(),'desktop/renderer/src'),contents:
   "export {useDelegation} from './aimp-delegation';export {useJointComposer} from './joint-composer';export {ComposerTools} from './composer-tools';export {AimpCollaboration,CollaborationForm,CollaborationProgress} from './aimp-collaboration';export {api} from './api';export const timers=ticks,desktopWindow=hostWindow,desktopDocument=hostDocument;"},
  bundle:true,platform:'node',packages:'external',jsx:'automatic',format:'esm',write:false,loader:{'.css':'empty'},
  define:{window:'hostWindow',document:'hostDocument',setTimeout:'schedule',clearTimeout:'cancel'},
  banner:{js:`
   const hostWindow=Object.assign(new EventTarget(),{kteam:{}});
   const hostDocument=Object.assign(new EventTarget(),{visibilityState:'visible'});
   const ticks=new Set(),schedule=fn=>{const tick=()=>{ticks.delete(tick);fn();};ticks.add(tick);return tick;},cancel=fn=>ticks.delete(fn);`},
  plugins:[{name:'isolate-modal-frame',setup(b){
   b.onResolve({filter:/^\.\/components$/},()=>({path:'components',namespace:'screen'}));
   b.onLoad({filter:/.*/,namespace:'screen'},()=>({contents:'export function Modal({children}){return children;}'}));
  }}],
 });
 const dir=privateTempDir(join(process.cwd(),'node_modules/.kteam-aimp-joint-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const file=join(dir,'renderer.mjs');
 writeFileSync(file,buildResult.outputFiles[0]!.text);
 const result=await import(pathToFileURL(file).href);
 result.api.botCapabilities=async()=>skillView();
 return result;
}
const vocabulary=JSON.parse(readFileSync('desktop/skills/aimp/assets/joint-prompts.json','utf8'));
function skillView(patch:Record<string,unknown>={}){
 return {supported:true,roomId:'assistant',skills:[{name:'aimp',enabled:true,version:'fixture',aimpPrompts:vocabulary,...patch}]};
}

test('one confirmation shares a multiline goal with exactly the selected pair',async t=>{
 const {CollaborationForm}=await renderer(t);
 const sent:CollaborationAction[]=[];
 const goal='第一行\n第二行';
 await withClickDom(async dom=>{
  await dom.mount(createElement(CollaborationForm,{network:snapshot(),goal,setGoal:()=>{},busy:false,start:(req:CollaborationAction)=>sent.push(req),refresh:()=>{}}));
  await dom.click('选择 '+first);
  await dom.click('确认共享并开始');
  assert.equal(sent.length,0);
  await dom.click('选择 '+second);
  assert.match(dom.markup(),/直接交换初稿、互评并修订/);
  assert.equal(sent.length,0);
  await dom.click('确认共享并开始');
  assert.deepEqual(sent,[{action:'start',goal,revision:'rev',peers:[first,second]}]);
 });
});

test('history exposes each stage, reads fresh summaries and escapes markup',async t=>{
 const {api,timers:ticks,AimpCollaboration,CollaborationProgress}=await renderer(t);
 const job:CollaborationJob={id:'a'.repeat(32),phase:'waiting',goal:'sample',created:1200,until:5000,members:[
  {address:first,task:'one',sent:true,draft:'<script>hidden()</script>',review:'a comment',revision:'revised'},
  {address:second,task:'two',sent:true},
 ]};
 const html=renderToStaticMarkup(createElement(CollaborationProgress,{job,busy:false,cancel:()=>{}}));
 assert.doesNotMatch(html,/<script>/);assert.match(html,/&lt;script&gt;/);
 assert.match(html,/收到的伙伴评语/);assert.match(html,/a comment/);
 const calls:CollaborationAction[]=[];
 api.aimpCollaboration=async(req:CollaborationAction)=>{
  if(req.action!=='list')calls.push(req);
  return {jobs:[{...job}]};
 };
 await withClickDom(async dom=>{
  await dom.mount(createElement(AimpCollaboration));
  await dom.click('AIMP 联合任务');await dom.click('取消联合任务');
  assert.match(dom.markup(),/远端可能仍在工作/);assert.equal(calls.length,0);
  await dom.click('继续等待');
  job.phase='complete';job.summary='final summary';
  await act(async()=>{for(const tick of ticks)tick();});
  assert.match(dom.markup(),/final summary/);
  await dom.click('历史任务');await dom.click('sample');
  assert.match(dom.markup(),/final summary/);assert.doesNotMatch(dom.markup(),/取消联合任务/);
  assert.equal(ticks.size,0);assert.deepEqual(calls,[]);
 });
 assert.equal(ticks.size,0);
});

function activeJob():CollaborationJob{
 return {id:'b'.repeat(32),phase:'waiting',goal:'review',created:100,until:8000,
  members:[{address:first,task:'one',sent:true},{address:second,task:'two',sent:true}]};
}

test('a remote failure refreshes the open job immediately, preserving received text and stopping polling',async t=>{
 const {api,timers,AimpCollaboration}=await renderer(t);
 const job=activeJob(),calls:CollaborationAction[]=[];
 let notify!:()=>void;
 api.onAimpChanged=(listener:()=>void)=>{notify=listener;return ()=>{};};
 api.aimpCollaboration=async(req:CollaborationAction)=>{calls.push(req);return {jobs:[structuredClone(job)]};};
 await withClickDom(async dom=>{
  await dom.mount(createElement(AimpCollaboration));
  await dom.click('AIMP 联合任务');
  assert.match(dom.markup(),/等待双方互评与修订/);
  job.phase='failed';job.error=first+' 在互评阶段模型处理超时，已尝试 2 次。';
  job.members[1]!.revision='已完成的修订稿';
  await act(async()=>notify());
  const html=dom.markup();
  assert.match(html,/协作失败/);assert.ok(html.includes(job.error));
  assert.match(html,/已完成的修订稿/);assert.doesNotMatch(html,/取消联合任务|等待双方互评与修订/);
  assert.equal(timers.size,0);assert.ok(calls.every(c=>c.action==='list'));
 });
});

test('host changes and foreground events coalesce behind a slow read without discarding it or replaying a write',async t=>{
 const {api,timers,desktopWindow,desktopDocument,AimpCollaboration}=await renderer(t);
 const job=activeJob(),calls:CollaborationAction[]=[];
 let notify:(()=>void)|undefined;
 api.onAimpChanged=(listener:()=>void)=>{notify=listener;return ()=>{notify=undefined;};};
 const releases:Array<(phase:CollaborationJob['phase'])=>void>=[];
 let slow=false;
 api.aimpCollaboration=(req:CollaborationAction)=>{
  calls.push(req);
  if(!slow)return Promise.resolve({jobs:[job]});
  return new Promise(resolve=>releases.push(phase=>resolve({jobs:[{...job,phase,summary:phase==='complete'?'resolved':undefined}]})));
 };
 await withClickDom(async dom=>{
  await dom.mount(createElement(AimpCollaboration));
  await dom.click('AIMP 联合任务');
  assert.equal(timers.size,1);
  slow=true;
  const initial=calls.length;
  await act(async()=>{
   for(const tick of timers)tick();
   notify!();notify!();
   desktopWindow.dispatchEvent(new Event('focus'));
   desktopDocument.dispatchEvent(new Event('visibilitychange'));
  });
  assert.equal(calls.length,initial+1);assert.equal(timers.size,0);
  await act(async()=>releases.shift()!('summarizing'));
  assert.match(dom.markup(),/小K正在汇总/);
  assert.equal(calls.length,initial+2);
  await act(async()=>releases.shift()!('complete'));
  assert.match(dom.markup(),/汇总完成/);assert.match(dom.markup(),/resolved/);
  assert.doesNotMatch(dom.markup(),/等待双方互评与修订/);
  assert.equal(timers.size,0);assert.equal(calls.length,initial+2);
 });
 const count=calls.length;
 assert.equal(notify,undefined);
 desktopWindow.dispatchEvent(new Event('focus'));
 desktopDocument.dispatchEvent(new Event('visibilitychange'));
 assert.equal(calls.length,count);
 assert.ok(calls.every(c=>c.action==='list'));
});

test('a visible view refreshes on focus, visibility and host changes, and resumes after a transient read error',async t=>{
 const {api,timers,desktopWindow,desktopDocument,AimpCollaboration}=await renderer(t);
 const job=activeJob(),calls:CollaborationAction[]=[];
 let notify!:()=>void,fail=false;
 api.onAimpChanged=(listener:()=>void)=>{notify=listener;return ()=>{};};
 api.aimpCollaboration=async(req:CollaborationAction)=>{
  calls.push(req);
  if(fail)throw Error('offline');
  return {jobs:[{...job}]};
 };
 await withClickDom(async dom=>{
  await dom.mount(createElement(AimpCollaboration));
  await dom.click('AIMP 联合任务');
  desktopDocument.visibilityState='hidden';
  const before=calls.length;
  await act(async()=>{desktopDocument.dispatchEvent(new Event('visibilitychange'));});
  assert.equal(calls.length,before);
  job.phase='summarizing';
  desktopDocument.visibilityState='visible';
  await act(async()=>{desktopDocument.dispatchEvent(new Event('visibilitychange'));});
  assert.match(dom.markup(),/小K正在汇总/);
  fail=true;
  await act(async()=>{desktopWindow.dispatchEvent(new Event('focus'));});
  assert.match(dom.markup(),/暂时无法读取/);
  assert.equal(timers.size,1);
  fail=false;
  await act(async()=>{for(const tick of timers)tick();});
  assert.doesNotMatch(dom.markup(),/暂时无法读取/);
  job.phase='complete';job.summary='fresh result';
  await act(async()=>notify());
  assert.match(dom.markup(),/fresh result/);
  assert.equal(timers.size,0);
  assert.ok(calls.every(c=>c.action==='list'));
 });
});

test('a read started before confirmed cancellation cannot roll the view back to waiting',async t=>{
 const {api,timers,AimpCollaboration}=await renderer(t);
 const job=activeJob(),writes:CollaborationAction[]=[];
 let release!:()=>void,slow=false;
 api.aimpCollaboration=async(req:CollaborationAction)=>{
  if(req.action!=='list'){writes.push(req);job.phase='cancelled';}
  const response={jobs:[{...job}]};
  if(req.action==='list'&&slow){
   slow=false;
   await new Promise<void>(resolve=>{release=resolve;});
  }
  return response;
 };
 await withClickDom(async dom=>{
  await dom.mount(createElement(AimpCollaboration));await dom.click('AIMP 联合任务');
  slow=true;
  await act(async()=>{for(const tick of timers)tick();});
  await dom.click('取消联合任务');await dom.click('确认取消任务');
  assert.match(dom.markup(),/已取消/);
  await act(async()=>release());
  assert.match(dom.markup(),/已取消/);assert.doesNotMatch(dom.markup(),/等待双方互评与修订/);
  assert.equal(timers.size,0);
  assert.deepEqual(writes,[{action:'cancel',id:job.id}]);
 });
});


test('composer tools keep collaboration and quoting icon-only and open the latest result, creation and history',async t=>{
 const {api,ComposerTools}=await renderer(t);
 const job={...activeJob(),phase:'complete',summary:'latest review'};
 const older={...job,id:'c'.repeat(32),created:1,goal:'older review',phase:'failed',summary:undefined};
 const requests:CollaborationAction[]=[];
 api.aimpCollaboration=async(req:CollaborationAction)=>{requests.push(req);return {jobs:[older,job]};};
 api.aimpNetwork=async()=>snapshot();
 let references=0;
 const onReference=()=>{references++;};
 await withClickDom(async dom=>{
  await dom.mount(createElement(ComposerTools,{assistant:true,externalDraft:false,onReference}));
  const html=dom.markup();
  assert.equal(html.match(/<button /g)?.length,2);
  assert.match(html,/aria-label="AIMP 联合任务"/);
  assert.match(html,/data-hint="联合任务"/);assert.match(html,/data-hint="引用其他会话"/);
  assert.match(html,/<svg[^>]*width="16" height="14"/);assert.match(html,/<svg[^>]*width="13" height="13"/);
  assert.doesNotMatch(html,/lucide-handshake|lucide-quote/);
  assert.doesNotMatch(html,/汇总完成|协作失败|lucide-network|>联合任务|>引用其他会话/);
  await dom.click('引用其他会话');assert.equal(references,1);
  await dom.click('AIMP 联合任务');assert.match(dom.markup(),/latest review/);
  await dom.click('发起任务');assert.match(dom.markup(),/确认共享并开始/);
  await dom.click('历史任务');await dom.click('older review');
  assert.match(dom.markup(),/协作失败/);
  assert.ok(requests.every(req=>req.action==='list'));
 });
});

test('reference remains available in ordinary conversations and is absent from external drafts',async t=>{
 const {api,ComposerTools}=await renderer(t);
 let references=0,reads=0;
 api.aimpCollaboration=async()=>{reads++;return {jobs:[]};};
 const onReference=()=>{references++;};
 await withClickDom(async dom=>{
  await dom.mount(createElement(ComposerTools,{assistant:false,externalDraft:false,onReference}));
  assert.doesNotMatch(dom.markup(),/AIMP 联合任务/);assert.equal(reads,0);
  await dom.click('引用其他会话');assert.equal(references,1);
  await dom.mount(createElement(ComposerTools,{assistant:true,externalDraft:true,onReference}));
  assert.doesNotMatch(dom.markup(),/引用其他会话/);
  await dom.click('AIMP 联合任务');
  assert.match(dom.markup(),/确认共享并开始/);
 });
});

test('normal composer only sends the named question once and lets the user keep a request local',async t=>{
 const {api,useDelegation}=await renderer(t);
 const to='agent@local.aimp.space',writes:any[]=[],alerts:string[]=[];
 const network:NetworkView={revision:'rev',status:'connected',address:self,handle:'local',autoReply:[to],
  rules:[{address:to,ownerBound:true,target:'assistant'}],directory:{pending:[],contacts:[
   {handle:'local',agents:[to],own:true,grants:[
    {peer:'local',address:self,agent:'desk',tier:'L3',mine:true},
    {peer:'local',address:to,agent:'agent',tier:'L3',mine:false},
   ]},
  ]}};
 let value='帮我问问 Agent，哪些地方适合放说明？',current=true,enabled=true,consumed=0,refreshes=0;
 let entry:any;
 const skill={version:'fixture',words:vocabulary,current:async()=>current,reload:()=>{}};
 function Fixture(){
  entry=useDelegation({room:'assistant',value,skill,network,local:[],enabled,busy:false,
   consumed:()=>consumed++,refresh:async()=>{refreshes++;},notice:(s:string)=>alerts.push(s)});
  return entry?.preview??null;
 }
 api.bots=async()=>({bots:[]});
 api.aimpNetwork=async()=>network;
 api.aimpMessage=async(input:any)=>{writes.push(input);return {last:{status:'waiting'}};};
 await withClickDom(async dom=>{
  await dom.mount(createElement(Fixture));
  assert.match(dom.markup(),/委托 agent@local.aimp.space/);
  assert.equal(writes.length,0);
  await dom.click('只问小K');
  assert.equal(entry,undefined);
  value='请 Agent 帮我改一下标题';
  enabled=false;await dom.mount(createElement(Fixture));assert.equal(entry,undefined);
  enabled=true;current=false;await dom.mount(createElement(Fixture));
  await act(async()=>entry.send());assert.equal(writes.length,0);assert.equal(alerts.length,1);
  current=true;
  api.bots=async()=>({bots:[{name:'Agent',id:'new'}]});
  await act(async()=>entry.send());assert.equal(writes.length,0);assert.equal(alerts.length,2);
  api.bots=async()=>{throw Error('offline');};
  await act(async()=>entry.send());assert.equal(writes.length,0);assert.equal(alerts.length,3);
  api.bots=async()=>({bots:[]});
  const namesake=structuredClone(network);
  namesake.directory!.contacts.push({handle:'two',agents:['agent@two.aimp.space']});
  for(const fresh of [namesake,{...network,autoReply:[]},{...network,revision:'other'},undefined]){
   api.aimpNetwork=async()=>{if(!fresh)throw Error('offline');return fresh;};
   await act(async()=>entry.send());
   assert.equal(writes.length,0);assert.equal(consumed,0);
  }
  api.aimpNetwork=async()=>network;
  await act(async()=>{entry.send();entry.send();});
  assert.equal(consumed,1);assert.equal(refreshes,8);
  assert.equal(writes.length,1);const {waitId,...sent}=writes[0];
  assert.match(waitId,/^w_[a-f0-9]{32}$/);
  assert.deepEqual(sent,{action:'send',act:'propose',revision:'rev',expectedOwnerId:'self',to,body:'帮我改一下标题'});
 });
});

test('one local prompt previews the exact pair and goal, then starts once and opens the active job',async t=>{
 const {api,ComposerTools,useJointComposer}=await renderer(t);
 const goal='评审方案\nA. 仅依据这些资料';
 const writes:CollaborationAction[]=[];
 let consumed=0,reads=0;
 let resolve!:(value:{jobs:CollaborationJob[]})=>void;
 const pending=new Promise<{jobs:CollaborationJob[]}>(done=>{resolve=done;});
 const jobs:CollaborationJob[]=[];
 api.aimpNetwork=async()=>{reads++;return snapshot();};
 api.aimpCollaboration=async(input:CollaborationAction)=>{
  if(input.action==='list')return {jobs};
  writes.push(input);return pending;
 };
 let submit!:()=>void;
 function Fixture(){
  const joint=useJointComposer({room:'assistant',bot:'helper',enabled:true,busy:false,hasFiles:false,hasReply:false,
   value:'让 studio 和 reviewer 一起'+goal,consumed:()=>{consumed++;}});
  if(joint)submit=joint.prepare;
  return createElement(ComposerTools,{joint,assistant:true,externalDraft:false,onReference:()=>{}});
 }
 await withClickDom(async dom=>{
  await dom.mount(createElement(Fixture));
  assert.equal(reads,0);assert.match(dom.markup(),/发送后确认/);
  await act(async()=>submit());
  await act(async()=>{submit();submit();});
  assert.equal(reads,1);assert.equal(writes.length,0);
  assert.ok(dom.markup().includes(goal));assert.equal(dom.markup().match(/aria-pressed="true"/g)?.length,2);
  await dom.click('确认共享并开始');await dom.click('确认共享并开始');
  assert.equal(consumed,0);
  assert.deepEqual(writes,[{action:'start',goal,peers:[first,second],revision:'rev'}]);
  jobs.push({...activeJob(),goal});
  await act(async()=>resolve({jobs}));
  assert.equal(consumed,1);assert.match(dom.markup(),/等待双方互评与修订/);
 });
});

test('joint input protects conversations, referenced text, files, replies and oversized goals',async t=>{
 const {api,ComposerTools,useJointComposer}=await renderer(t);
 let reads=0;
 api.aimpNetwork=async()=>{reads++;return snapshot();};
 api.aimpCollaboration=async(input:CollaborationAction)=>{assert.equal(input.action,'list');return {jobs:[]};};
 let entry:any;
 function Fixture(overrides:Record<string,unknown>){
  entry=useJointComposer({room:'assistant',bot:'helper',enabled:true,busy:false,hasFiles:false,hasReply:false,
   value:'联合任务：评审',consumed:()=>assert.fail(),...overrides});
  return createElement(ComposerTools,{joint:entry,assistant:true,externalDraft:false,onReference:()=>{}});
 }
 await withClickDom(async dom=>{
  for(const overrides of [{hasFiles:true},{hasReply:true},{value:'联合任务：评审\n> 原消息 [abc/def]\n> 内容'},{value:'联合任务：'+'字'.repeat(2001)}]){
   await dom.mount(createElement(Fixture,overrides));await act(async()=>entry.prepare());
   assert.doesNotMatch(dom.markup(),/确认共享并开始/);
   assert.match(dom.markup(),/移除附件|2000 字/);
  }
  for(const overrides of [{enabled:false},{value:'联合任务怎么使用？'}]){
   await dom.mount(createElement(Fixture,overrides));assert.equal(entry,undefined);
  }
  await dom.mount(createElement(Fixture));await dom.click('改为普通消息');assert.equal(entry,undefined);
  assert.equal(reads,0);
 });
});

test('unnamed pair stays unselected, stale and uncertain starts preserve the composer draft',async t=>{
 const {api,ComposerTools,useJointComposer}=await renderer(t);
 api.aimpNetwork=async()=>snapshot();
 let consumed=0,writes=0;
 for(const reason of ['aimp_stale','unknown']){
  api.aimpCollaboration=async(input:CollaborationAction)=>{
   if(input.action==='list')return {jobs:[]};
   writes++;throw Error(reason);
  };
  let entry:any;
  function Fixture(){
   entry=useJointComposer({room:'assistant',bot:'helper',enabled:true,busy:false,hasFiles:false,hasReply:false,
    value:'联合任务：帮我评审',consumed:()=>{consumed++;}});
   return createElement(ComposerTools,{joint:entry,assistant:true,externalDraft:false,onReference:()=>{}});
  }
  await withClickDom(async dom=>{
   await dom.mount(createElement(Fixture));
   await act(async()=>entry.prepare());
   const before=writes;
   await dom.click('确认共享并开始');assert.equal(writes,before);
   await dom.click('选择 '+first);await dom.click('选择 '+second);await dom.click('确认共享并开始');
   assert.equal(writes,before+1);assert.equal(consumed,0);assert.equal(entry.prepared,false);
   assert.match(dom.markup(),reason==='aimp_stale'?/请重新核对/:/避免重复发送/);
  });
 }
});

test('the selected skill owns matching and is rechecked before a preview can dispatch',async t=>{
 const {api,ComposerTools,useJointComposer}=await renderer(t);
 let entry:any,view=skillView(),reads=0,writes=0;
 api.botCapabilities=async(input:unknown)=>{
  assert.deepEqual(input,{botId:'helper',roomId:'assistant'});
  reads++;return view;
 };
 api.aimpNetwork=async()=>snapshot();
 api.aimpCollaboration=async(input:CollaborationAction)=>{if(input.action!=='list')writes++;return {jobs:[]};};
 let edit!:(value:string)=>void;
 function Fixture({value:initial}:{value:string}){
  const [value,set]=useState(initial);
  edit=set;
  entry=useJointComposer({room:'assistant',bot:'helper',enabled:true,busy:false,hasFiles:false,hasReply:false,
   value,consumed:()=>assert.fail()});
  return createElement(ComposerTools,{joint:entry,assistant:true,externalDraft:false,onReference:()=>{}});
 }
 const value='/aimp @studio @reviewer 评审';
 for(const patch of [{enabled:false},{versionChanged:true},{sourceError:'missing'},{aimpPrompts:null}]){
  view=skillView(patch);
  await withClickDom(async dom=>{await dom.mount(createElement(Fixture,{value}));assert.equal(entry,undefined);});
 }
 await withClickDom(async dom=>{
  view=skillView({aimpPrompts:{...vocabulary,labels:['双人核稿']}});
  await dom.mount(createElement(Fixture,{value:'联合任务：评审'}));assert.equal(entry,undefined);
  const before=reads;
  await act(async()=>edit('双人核稿：评审'));assert.match(dom.markup(),/发送后确认/);
  await act(async()=>edit(value));assert.equal(reads,before);
  await act(async()=>entry.prepare());assert.equal(dom.markup().match(/aria-pressed="true"/g)?.length,2);
  view=skillView({version:'newer'});
  await dom.click('确认共享并开始');assert.equal(writes,0);
  assert.match(dom.markup(),/技能已变化/);
  view=skillView({enabled:false});
  await dom.click('返回编辑');assert.equal(entry,undefined);assert.equal(writes,0);
 });
});

test('attachment preview does not grant a route from text or disclose a path',async t=>{
 const {api,ComposerTools,useJointComposer}=await renderer(t);
 api.aimpNetwork=async()=>snapshot();
 api.aimpCollaboration=async(input:CollaborationAction)=>{assert.equal(input.action,'list');return {jobs:[]};};
 let entry:any;
 function Fixture(){
  entry=useJointComposer({room:'assistant',bot:'helper',enabled:true,busy:false,hasFiles:true,hasReply:false,
    uploads:[{name:'report.csv',status:'staged',id:'opaque',bytes:100}],
    value:'让 studio 和 reviewer 一起通过加密 R2 分析附件',consumed:()=>assert.fail()});
  return createElement(ComposerTools,{joint:entry,assistant:true,externalDraft:false,onReference:()=>{}});
 }
 await withClickDom(async dom=>{
  await dom.mount(createElement(Fixture));await act(async()=>entry.prepare());
  const html=dom.markup();
  assert.match(html,/report\.csv/);
  assert.match(html,/请先在 AIMP 设置里导入 R2 配置/);
  assert.doesNotMatch(html,/opaque|<input|<select|局域网范围|请选择传输方式|<button[^>]*>导入 R2 配置/);
 });
});

test('the composer picks routes without switches, confirms the scope once and sends one job',async t=>{
 for(const [goal,mode,cloud] of [
  ['交换附件，比较两份报告','auto',false],
  ['交换图片，分别验证局域网、Tailscale、加密 R2','verify',true],
  ['交换文件，不要上云','auto',true]
 ] as const){
  const {api,ComposerTools,useJointComposer}=await renderer(t);
  const writes:CollaborationAction[]=[];
  api.aimpNetwork=async()=>({...snapshot(),attachmentStorage:cloud});
  api.aimpCollaboration=async(input:CollaborationAction)=>{
   if(input.action!=='list')writes.push(input);
   return {jobs:input.action==='start'?[{...activeJob(),goal}]:[]};
  };
  let entry:any;
  function Fixture(){
   entry=useJointComposer({room:'assistant',bot:'helper',enabled:true,busy:false,hasFiles:false,hasReply:false,
     value:'让 studio 和 reviewer 一起'+goal,consumed:()=>{}});
   return createElement(ComposerTools,{joint:entry,assistant:true,externalDraft:false,onReference:()=>{}});
  }
  await withClickDom(async dom=>{
   await dom.mount(createElement(Fixture));
   await act(async()=>entry.prepare());
   const html=dom.markup();
   assert.doesNotMatch(html,/type="checkbox"|<select|局域网范围|请选择传输方式|导入 R2 配置/);
   assert.match(html,mode==='verify'?/按目标逐路验证/:/自动选择/);
   assert.equal(writes.length,0);
   await dom.click('确认共享并开始');
   const routes=mode==='verify'?['lan','tailscale','r2']:['lan','tailscale'];
   assert.deepEqual(writes,[{action:'start',goal,peers:[first,second],revision:'rev',attachments:{routes,mode,lan:'all'}}]);
  });
 }
});

test('unattended attachment details follow newly confirmed receipts without presenting a text review',async t=>{
 const {api,timers,AimpCollaboration}=await renderer(t);
 const job:CollaborationJob={...activeJob(),attachments:{phase:'exchanging',routes:['r2'],lan:'peers',
  expected:12,counts:{r2:12},expectedAnalyses:6,rows:[],analyses:[],acknowledged:2,cloudChecks:0,
  source:'generated',verified:undefined}};
 api.aimpCollaboration=async(input:CollaborationAction)=>{assert.equal(input.action,'list');return {jobs:[structuredClone(job)]};};
 await withClickDom(async dom=>{
  await dom.mount(createElement(AimpCollaboration));
  await dom.click('AIMP 联合任务');
  assert.match(dom.markup(),/收发并校验文件/);
  assert.doesNotMatch(dom.markup(),/等待双方互评|修订稿/);
  job.phase='complete';job.summary='核对完成';
  job.attachments!.phase='completed';
  job.attachments!.verified='a'.repeat(64);
  job.attachments!.cloudChecks=12;
  await act(async()=>{for(const tick of timers)tick();});
  assert.match(dom.markup(),/附件协作完成/);
  assert.match(dom.markup(),/核对完成/);
  assert.match(dom.markup(),/三方回执与分析已核对/);
  assert.equal(timers.size,0);
 });
});

test('the receipt total never hides a missing return route in the results or task list',async t=>{
 const {api,AimpCollaboration}=await renderer(t);
 const job:CollaborationJob={...activeJob(),phase:'complete',attachments:{
  phase:'completed',routes:['tailscale','r2'],lan:'all',expected:22,counts:{tailscale:10,r2:12},
  source:'generated',expectedAnalyses:6,rows:[],analyses:[],acknowledged:18,cloudChecks:12,
  verified:'a'.repeat(64),uncovered:[{route:'tailscale',from:'b',to:'k'}]}};
 api.aimpCollaboration=async()=>({jobs:[structuredClone(job)]});
 await withClickDom(async dom=>{
  await dom.mount(createElement(AimpCollaboration));
  await dom.click('AIMP 联合任务');
  assert.match(dom.markup(),/附件已签收，部分方向未覆盖/);
  assert.doesNotMatch(dom.markup(),/附件协作完成/);
  assert.match(dom.markup(),/未覆盖 Tailscale B → 小K。回执仅统计已协商的传输/);
 });
});

test('An attachment that fails before agreement stops polling and leaves no in-progress route label',async t=>{
 const {api,timers,AimpCollaboration}=await renderer(t);
 const job:CollaborationJob={...activeJob(),attachments:{phase:'preparing',routes:[],lan:'all',
  expected:0,counts:{},expectedAnalyses:6,rows:[],analyses:[],acknowledged:2,cloudChecks:0,
  source:'generated',verified:undefined}};
 api.aimpCollaboration=async(input:CollaborationAction)=>{assert.equal(input.action,'list');return {jobs:[structuredClone(job)]};};
 await withClickDom(async dom=>{
  await dom.mount(createElement(AimpCollaboration));
  await dom.click('AIMP 联合任务');
  assert.match(dom.markup(),/正在准备附件/);
  job.phase='failed';job.error='协作者 A 生成的示例未满足唯一峰值要求。';
  job.attachments!.phase='failed';
  await act(async()=>{for(const tick of timers)tick();});
  assert.match(dom.markup(),/附件协作未完成/);
  assert.match(dom.markup(),/协作者 A 生成的示例/);
  assert.match(dom.markup(),/未开始传输/);
  assert.doesNotMatch(dom.markup(),/自动选路|正在准备附件/);
  assert.equal(timers.size,0);
 });
});
