import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {act,createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {privateTempDir} from './helpers/private-temp.js';
import {withClickDom} from './helpers/react-act-dom.js';
import {createDesktopAPI,DESKTOP_METHODS,dispatchDesktop} from '../desktop/semantic-api.js';
import {canSelect,collaborationCandidates,collaborationPreview,readyToShare} from '../desktop/renderer/src/aimp-collab-model.js';
import type {CollaborationAction,CollaborationJob,NetworkView} from '../src/protocol/aimp-network.js';

const self='desk@local.aimp.space',first='agent@studio.aimp.space',second='agent@reviewer.aimp.space';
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
 assert.equal(collaborationPreview(proposal)?.text,'a task');
 assert.equal(collaborationPreview(result)?.text,'a change');
 for(const obj of [{...proposal,thread:'other'},{...proposal,status:undefined},{...result,act:'chat'},
  {...result,thread:'collab_'+id+'_b'},{...proposal,body:'AIMP-COLLAB/1\n{'},{...result,body:message({kind:'result',revision:[]})}]){
  assert.equal(collaborationPreview(obj),undefined);
 }
});

async function renderer(t:TestContext){
 const buildResult=await build({
  stdin:{resolveDir:join(process.cwd(),'desktop/renderer/src'),contents:
   "export {AimpCollaboration,CollaborationForm,CollaborationProgress} from './aimp-collaboration';export {api} from './api';export const timers=ticks;"},
  bundle:true,platform:'node',packages:'external',jsx:'automatic',format:'esm',write:false,loader:{'.css':'empty'},
  define:{window:'desktopWindow',setInterval:'schedule',clearInterval:'cancel'},
  banner:{js:'const desktopWindow={kteam:{}},ticks=new Set(),schedule=fn=>{ticks.add(fn);return fn;},cancel=fn=>ticks.delete(fn);'},
  plugins:[{name:'isolate-modal-frame',setup(b){
   b.onResolve({filter:/^\.\/components$/},()=>({path:'components',namespace:'screen'}));
   b.onLoad({filter:/.*/,namespace:'screen'},()=>({contents:'export function Modal({children}){return children;}'}));
  }}],
 });
 const dir=privateTempDir(join(process.cwd(),'node_modules/.kteam-aimp-joint-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const file=join(dir,'renderer.mjs');
 writeFileSync(file,buildResult.outputFiles[0]!.text);
 return import(pathToFileURL(file).href);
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

test('history exposes each stage, reads fresh summaries, escapes markup and confirms cancellation',async t=>{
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
  job.phase='waiting';delete job.summary;
  await act(async()=>{for(const tick of ticks)tick();});
  await dom.click('取消联合任务');await dom.click('确认取消任务');
  assert.deepEqual(calls,[{action:'cancel',id:job.id}]);
 });
 assert.equal(ticks.size,0);
});
