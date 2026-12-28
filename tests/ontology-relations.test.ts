import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {existsSync,readFileSync,rmSync,statSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {privateTempDir} from './helpers/private-temp.js';
import {KTeamError} from '../src/errors.js';
import {digest} from '../src/ontology/evidence.js';
import {importVerifiedGraph} from '../src/ontology/relation-import.js';
import {day,groupScope,type Connectors} from '../src/ontology/relation-source.js';
import {RelationService} from '../src/ontology/relation-service.js';
import {RelationStore,relationFile} from '../src/ontology/relation-store.js';
import {frequency,retry} from '../src/ontology/relation-pull.js';
import type {NebulaSnapshot} from '../src/ontology/nebula.js';

const noon=Date.parse('2026-11-17T12:00:00+08:00');
function directory(t:TestContext,close?:()=>void){
  const root=privateTempDir(join(tmpdir(),'kt-ontology-relations-'));
  // Windows cannot remove a database still held by the active service.
  t.after(()=>{
    try{close?.();}
    finally{rmSync(root,{force:true,recursive:true});}
  });
  return root;
}

test('已核验迁入保持来源序号、截止点和旧关系，拒绝伪造绑定、半成品和重复覆盖',t=>{
  const root=directory(t);
  const store=new RelationStore(root);
  try{
    const account=digest('fixture'),scope=groupScope(account,'room');
    const graph:NebulaSnapshot={format:'kteam-nebula/1',topics:['交付验收流程'],sources:[['G0',noon-5000],['H2',noon]],
      links:[[0,0,'mentions'],[0,1,'discusses']]};
    const records:Parameters<typeof importVerifiedGraph>[2]=['《交付验收流程》','收到','交付验收流程'].map((text,i)=>{
      const occurredAt=[noon-5000,noon-50,noon][i]!;
      return {kind:i===2?'meeting':'message',scope:i===2?digest([account,'calendar']):scope,
        text,sourceId:digest(['entry',i]),occurredAt,version:digest([text,occurredAt,undefined])};
    });
    const verified:Parameters<typeof importVerifiedGraph>[3]={format:1,from:noon-day,cut:noon,count:3,account,groups:[[scope,noon]],
      rows:records.map((r,i)=>[i+1,r.scope,r.sourceId,r.occurredAt,r.version!])};
    const migrate=()=>importVerifiedGraph(store,account,records,verified,noon);
    assert.throws(()=>importVerifiedGraph(store,digest('wrong'),records,verified,noon),/access_denied/);
    assert.throws(()=>importVerifiedGraph(store,account,{...graph,topics:['替代名称']} as never,verified,noon),/invalid/);
    assert.throws(()=>importVerifiedGraph(store,account,records.map(r=>({...r,text:'替代名称'})),verified,noon),/invalid/);
    assert.throws(()=>importVerifiedGraph(store,account,records.map(r=>({...r,occurredAt:noon})),verified,noon),/invalid/);
    verified.rows[1]![1]=digest('other');
    assert.throws(migrate,/invalid/);
    assert.deepEqual(store.feeds(),[]);
    verified.rows[1]![1]=scope;
    const feed=migrate();
    assert.equal(store.incrementalStart(feed),noon+1);
    assert.equal(store.status(feed).messages,2);
    assert.equal(store.status(feed).meetings,1);
    assert.deepEqual(store.snapshot([feed]),{topics:graph.topics,sources:[['G1',noon-5000,'云之家'],['H3',noon,'云之家']],links:graph.links});
    assert.throws(migrate,/revision_conflict/);
    assert.deepEqual(store.db.prepare('PRAGMA foreign_key_check').all(),[]);
    if(process.platform!=='win32')assert.equal(statSync(join(root,relationFile)).mode&0o777,0o600);
  }finally{store.close();}
});

function cloud(t:TestContext){
  const root=directory(t,()=>service.close());
  const state={now:noon,account:'user-a',groupName:'样例交付群',paused:false,missing:false,broken:false,denied:false,listingFailure:false,
    marker:'msg-1',last:noon-1000,reads:0,lists:0,attempts:0,beforeRead:undefined as (()=>Promise<void>)|undefined};
  const connector:Connectors={
    async dailyYzj(args){
      if(args[0]==='whoami')return {orgId:'org',openId:state.account};
      if(args[1]==='group'){
        state.lists++;
        if(state.listingFailure)return {list:[]};
        // Even a first page containing only direct conversations must not terminate enumeration.
        if(args[args.indexOf('--page')+1]==='1')return {more:true,list:[{groupId:'dm',groupType:1}]};
        return {more:false,list:state.missing?[]:[{groupId:'group-a',groupType:2,groupName:state.groupName,lastMsgId:state.marker,lastMsgSendTime:state.last}]};
      }
      if(args[0]==='calendar'){
        if(args[args.indexOf('--end')+1]!=='2026-11-17')return {more:false,list:[]};
        return {more:false,list:[{id:'event-1',title:'交付验收流程评审会',meetingStatus:1,roomId:'room-a',
          startDate:noon-10000,endDate:noon-3000,doneTime:noon-3000}]};
      }
      state.attempts++;
      if(args[args.indexOf('--group-id')+1]!=='group-a')throw Error('unexpected_dialog');
      if(state.denied)throw new KTeamError('ontology_group_unverified',403);
      await state.beforeRead?.();
      state.reads++;
      const entry=(msgId:string,sendTime:number)=>({msgId,sendTime,content:'《交付验收流程》本周有变更，附内部原文内容。',fromOpenId:'sender-private'});
      return {groupId:'group-a',groupType:2,more:state.broken,list:[entry('msg-1',noon-1000),entry(state.marker,state.last)]};
    },
  };
  const make=()=>new RelationService(root,connector,()=>state.paused,()=>state.now);
  let service=make();
  const run=async()=>{
    const f=(await service.request({operation:'status'})).feeds[0]!;
    await service.request({operation:'refresh',id:f.id,revision:f.revision});
    await service.settle();
    return service.request({});
  };
  const enable=async()=>{
    await service.request({operation:'enable',provider:'yzj',revision:0});
    await service.settle();
    return service.request({});
  };
  return {root,state,run,enable,get service(){return service;},restart(){service.close();service=make();service.start();}};
}

test('仅在启用后回查工作群和会议，重放不变，失败分区不推进，恢复时补齐，重启持久化',async t=>{
  const ctx=cloud(t),{root,state,run,enable,service}=ctx;
  service.start();
  assert.deepEqual(await service.request({}),{feeds:[],version:'empty'});
  await assert.rejects(service.request({operation:'enable',provider:'yzj',revision:0,account:'someone'}),/unknown_field/);
  await assert.rejects(service.request({operation:'enable',provider:'yzj',revision:1}),/conflict/);
  assert.equal(existsSync(join(root,relationFile)),false);
  assert.equal(state.lists,0);
  const original=await enable();
  const first=original.feeds[0]!;
  assert.equal(first.from,noon-12*3600000-179*day);
  assert.equal(first.through,noon);
  assert.equal(first.next,noon+frequency);
  assert.equal(first.groups,1);
  assert.equal(first.meetings,1);
  assert.equal(first.messages,1);
  assert.deepEqual(original.graph!.groupNames,[state.groupName]);
  assert.ok(original.graph!.links.length>=2);
  assert.doesNotMatch(JSON.stringify(original),/group-a|sender-private|内部原文内容|user-a|event-1/);
  assert.equal((await service.request({since:original.version})).graph,undefined);
  assert.equal((await run()).version,original.version);
  assert.equal(state.attempts,1);
  await assert.rejects(enable(),/conflict/);
  state.now+=frequency;state.marker='msg-2';state.last=state.now-1000;
  state.broken=true;
  const partial=await run();
  assert.equal(partial.feeds[0]!.issue,'partial');
  assert.equal(partial.feeds[0]!.next,state.now+retry);
  assert.equal(partial.feeds[0]!.through,noon);
  assert.deepEqual(partial.graph,original.graph);
  state.broken=false;
  const updated=await run();
  assert.equal(updated.feeds[0]!.messages,2);
  assert.equal(updated.feeds[0]!.through,state.now);
  assert.equal(updated.feeds[0]!.issue,undefined);
  assert.notEqual(updated.version,original.version);
  await assert.rejects(service.request({page:1,since:original.version}),/conflict/);
  ctx.restart();
  assert.deepEqual(await ctx.service.request({}),updated);
  assert.doesNotMatch(readFileSync(join(root,relationFile)).toString(),/sender-private|内部原文内容/);
});

test('换账号立即隐藏，权限收回不泄漏，不完整目录不冒充空目录，恢复同一账号可继续',async t=>{
  const {state,enable,run,service}=cloud(t);
  const initial=await enable(),feed=initial.feeds[0]!;
  state.account='user-b';
  const hidden=await service.request({});
  assert.ok(!JSON.stringify(hidden).includes(state.groupName));
  assert.equal(hidden.feeds[0]!.issue,'account');
  assert.equal(hidden.feeds[0]!.messages,0);
  assert.deepEqual(hidden.graph?.links,[]);
  await assert.rejects(service.request({operation:'refresh',id:feed.id,revision:feed.revision}),/account_changed/);
  state.account='user-a';
  state.listingFailure=true;
  const partial=await run();
  assert.equal(partial.feeds[0]!.issue,'partial');
  assert.deepEqual(partial.graph,initial.graph);
  state.listingFailure=false;state.missing=true;
  const missing=await run();
  assert.ok(!JSON.stringify(missing).includes(state.groupName));
  assert.equal(missing.feeds[0]!.blocked,1);
  assert.equal(missing.graph!.sources.some(([id])=>id.startsWith('G')),false);
  state.missing=false;state.now+=6000;
  const recovered=await run();
  assert.deepEqual(recovered.graph,initial.graph);
  state.denied=true;state.now+=6000;state.last=state.now;
  const denied=await run();
  assert.equal(denied.feeds[0]!.blocked,1);
  assert.equal(denied.feeds[0]!.messages,0);
  assert.equal(denied.feeds[0]!.meetings,1);
  assert.ok(!JSON.stringify(denied).includes(state.groupName));
});

test('已同步群只改名时不重拉消息，名称随授权更新，敏感名称和内部 ID 不得展示',async t=>{
  const {state,enable,run}=cloud(t);
  const graph=await enable();
  const attempts=state.attempts;
  state.groupName='更名后的交付小组';
  const renamed=await run();
  assert.notEqual(renamed.version,graph.version);
  assert.deepEqual(renamed.graph!.groupNames,[state.groupName]);
  assert.deepEqual(renamed.graph!.sources,graph.graph!.sources);
  assert.deepEqual(renamed.graph!.links,graph.graph!.links);
  assert.equal(state.attempts,attempts);
  assert.equal((await run()).version,renamed.version);
  for(const name of ['验证码收集群','group-a','']){
    state.groupName=name;
    const redacted=(await run()).graph!;
    assert.equal(redacted.groupNames,undefined);
    assert.equal(redacted.sources.find(([ref])=>ref.startsWith('G'))!.length,3);
  }
});

test('运行中暂停阻止晚到的提交，重复刷新不并发，过期版本无法恢复',async t=>{
  const {state,service,enable}=cloud(t);
  const feed=(await enable()).feeds[0]!;
  const control={id:feed.id,revision:feed.revision};
  function gate(){
    let resolve!:()=>void;
    const promise=new Promise<void>(done=>{resolve=done;});
    return {resolve,promise};
  }
  const started=gate(),unblock=gate();
  state.now+=frequency;state.marker='msg-2';state.last=state.now;
  state.beforeRead=async()=>{started.resolve();await unblock.promise;};
  try{
    await service.request({...control,operation:'refresh'});
    await started.promise;
    await service.request({...control,operation:'refresh'});
    assert.equal(state.attempts,2);
    await service.request({...control,operation:'pause'});
  }finally{unblock.resolve();}
  await service.settle();
  const paused=(await service.request({})).feeds[0]!;
  assert.equal(paused.messages,1);
  assert.equal(paused.enabled,false);
  await assert.rejects(service.request({...control,operation:'enable'}),/revision_conflict/);
  state.paused=true;
  const resume={operation:'enable',id:feed.id,revision:paused.revision};
  await assert.rejects(service.request(resume),/work_paused/);
  state.paused=false;
  await service.request(resume);
  await service.settle();
  assert.equal((await service.request({})).feeds[0]!.messages,2);
});

test('读取期间切换账号不能写入原账号，同一同步窗口可重试',async t=>{
  const {state,service,enable,run}=cloud(t);
  await enable();
  state.now+=frequency;state.marker='msg-2';state.last=state.now;
  state.beforeRead=async()=>{state.account='user-b';};
  const changed=await run();
  assert.equal(changed.feeds[0]!.issue,'account');
  state.account='user-a';state.beforeRead=undefined;
  assert.equal((await service.request({})).feeds[0]!.messages,1);
  assert.equal((await run()).feeds[0]!.messages,2);
});

test('后台重启后到期自动增量更新，无需打开知识本体或手动刷新',async t=>{
  const ctx=cloud(t);
  await ctx.enable();
  ctx.state.now+=frequency+1000;
  ctx.state.marker='msg-2';ctx.state.last=ctx.state.now;
  ctx.restart();
  const end=Date.now()+10000;
  while(ctx.state.attempts<2&&Date.now()<end)await new Promise<void>(resolve=>setTimeout(resolve,100));
  await ctx.service.settle();
  const reply=await ctx.service.request({});
  const feed=reply.feeds[0]!;
  assert.equal(ctx.state.attempts,2);
  assert.equal(feed.messages,2);
  assert.equal(feed.meetings,1);
  assert.equal(feed.through,ctx.state.now);
  assert.equal(feed.next,ctx.state.now+frequency);
  assert.equal(feed.running,false);
});

test('图谱分段读取仅接受同一版本，连续多段保留全局关系下标',async t=>{
  const root=directory(t);
  const store=new RelationStore(root);
  const account=digest(['org','user-a']),scope=groupScope(account,'room');
  const graph:NebulaSnapshot={format:'kteam-nebula/1',
    topics:Array.from({length:3600},(_,i)=>'测试主题'+i),
    sources:[['G0',noon]],links:Array.from({length:3600},(_,i)=>[i,0,'mentions'])};
  try{
    const feed=store.add('yzj',account,noon-day,noon);
    store.apply(feed,[{scope,calendar:false,from:noon-day,through:noon,checked:noon,marker:'',reconcile:true,
      items:[{sourceId:digest('single'),kind:'message',at:noon,version:digest('v1'),sequence:0,removed:false,
        links:new Map(graph.topics.map(label=>[label,'mentions' as const]))}]}]);
  }finally{store.close();}
  // Use the connector's real account encoding when checking the active view.
  const one=new RelationService(root,{dailyYzj:async()=>({orgId:'org',openId:'user-a'})});
  try{
    const first=await one.request({});
    assert.equal(first.more,true);
    assert.equal(first.graph!.links[3599]![0],3599);
    const last=await one.request({page:1,since:first.version});
    assert.equal(last.more,false);
    const names=[...first.graph!.topics,...last.graph!.topics];
    assert.deepEqual(names,graph.topics.slice().sort());
    assert.deepEqual(first.graph!.links.map(([topic])=>names[topic]),names);
    await assert.rejects(one.request({page:1}),/invalid/);
    await assert.rejects(one.request({page:2,since:first.version}),/invalid/);
    one.grant({label:'另一个来源'});
    await assert.rejects(one.request({page:1,since:first.version}),/revision_conflict/);
  }finally{one.close();}
});
