import assert from 'node:assert/strict';
import {test,type TestContext} from 'node:test';
import {rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {privateTempDir} from './helpers/private-temp.js';
import {KTeamError} from '../src/errors.js';
import {digest} from '../src/ontology/evidence.js';
import {OntologyHost} from '../src/ontology/host.js';
import {collaborationReader,messageTargets,personName} from '../src/ontology/relation-people.js';
import {RelationService} from '../src/ontology/relation-service.js';
import {RelationStore} from '../src/ontology/relation-store.js';
import {retryCloudRead,type Connectors} from '../src/ontology/relation-source.js';
import {collaborationScene,indexGraph,neighbors,searchGraph} from '../desktop/renderer/src/ontology-nebula-model.js';
import {collaborationCaption,matchesPeer,rankedPeers} from '../desktop/renderer/src/ontology-network.js';
import {knowledgeOrder,reviewCoverage,summarizeRelations} from '../desktop/renderer/src/ontology-summary.js';

const now=Date.parse('2026-10-12T12:00:00+08:00');
const user={orgId:'org-test',openId:'owner-test',name:'测试用户'},peer='peer-test';
const room={groupId:'room-test',groupName:'示例协作群',groupType:2,lastMsgId:'e1',lastMsgSendTime:now-500};
const account=digest([user.orgId,user.openId]);
const term='服务验收';
const content='服务验收是指对已交付的事项逐一核对。';

test('只采纳连到本人且有明确指向的回复与提及，排除广播、自指和自由文本',()=>{
  const pick=(fields:Record<string,unknown>)=>messageTargets({msgId:'e1',fromOpenId:peer,...fields},user.openId);
  assert.deepEqual(pick({content:'@测试用户',replyOpenId:user.openId}),[]);
  assert.deepEqual(pick({replyMsgId:'e1',replyOpenId:user.openId}),[]);
  assert.deepEqual(pick({replyMsgId:'other',replyOpenId:'someone-else'}),[]);
  assert.deepEqual(pick({replyMsgId:'other',replyOpenId:user.openId,param:{replyOpenId:'someone-else'}}),[]);
  assert.deepEqual(messageTargets({fromOpenId:peer,replyMsgId:'ref',replyOpenId:user.openId},
    user.openId,new Map([['ref','someone-else']])),[]);
  assert.deepEqual(pick({notifyToAll:true,param:{atOpenIds:[user.openId]}}),[]);
  assert.deepEqual(pick({fromOpenId:user.openId,mentionOpenIds:[user.openId,peer,peer,'-invalid']}),
    [{id:peer,role:'mention_out'}]);
  assert.deepEqual(pick({extFields:{notifyToOpenIds:[user.openId]}}),[{id:peer,role:'mention_in'}]);
  assert.deepEqual(pick({param:{replyMsgId:'other',replyOpenId:user.openId},atOpenIds:[user.openId]}),
    [{id:peer,role:'reply_in'}]);
  for(const name of ['','测试<人员>','a@b.invalid','\u200B隐藏字段','13800000000',peer])assert.equal(personName(name,peer),undefined);
});

test('仅限临时失败的读取可以自动重试，授权失效、写操作或取消后都不重试',async()=>{
  let attempts=0;
  const reader=retryCloudRead({async dailyYzj(args){
    attempts++;
    if(attempts===2)return {ok:true};
    throw new KTeamError('daily_source_unavailable',args[2]==='get'?403:503);
  }});
  const history=['im','message','list'];
  assert.deepEqual(await reader.dailyYzj(history),{ok:true});
  await assert.rejects(reader.dailyYzj(['im','message','send']),/unavailable/);
  await assert.rejects(reader.dailyYzj(['contact','user','get']),/unavailable/);
  await assert.rejects(reader.dailyYzj(history,AbortSignal.abort()),{name:'AbortError'});
  assert.equal(attempts,4);
});

test('共享日程必须列有本人或由本人组织，名单不完整时拒绝投影',async()=>{
  const profile={id:user.openId,account,name:user.name};
  const state={count:1,list:[{openid:peer,personName:'示例同事'}]};
  const reader=collaborationReader({dailyYzj:async()=>state},profile,new AbortController().signal);
  assert.deepEqual(await reader.calendar('event',{}),[]);
  assert.deepEqual(await reader.calendar('event',{openid:user.openId}),[
    {key:digest([account,peer]),name:'示例同事',role:'calendar'},
  ]);
  state.count++;
  await assert.rejects(reader.calendar('event',{openid:user.openId}),/unavailable/);
  state.list.push({openid:user.openId,personName:user.name});
  assert.equal((await reader.calendar('event',{openid:peer,personName:'示例同事'})).length,1);
});

function fixture(t:TestContext){
  const root=privateTempDir(join(tmpdir(),'kt-network-'));
  const state={profile:{...user},absent:false,participantFailure:false,missing:false,rename:'协作甲',body:content,
    search:false,changed:false,hidden:false,seen:[] as string[],afterMessage:undefined as undefined|(()=>void)};
  const connector:Connectors={async dailyYzj(args){
    const op=args.slice(0,3).join(' ');
    state.seen.push(op);
    if(args[0]==='whoami')return state.profile;
    if(op==='im group recent'||op==='im group search')return {more:false,list:state.missing?[]:[room]};
    if(op==='contact user get'){
      assert.deepEqual(args.filter((_,i)=>args[i-1]==='--open-id'),[peer]);
      return {list:[{openId:peer,name:state.rename},{openId:'injected',name:'无关账号'}]};
    }
    if(op==='calendar event list'){
      const inRange=args[args.indexOf('--end')+1]==='2026-10-12';
      return {more:false,list:inRange?[{id:'event',title:'服务验收评审会',roomId:'test',meetingStatus:1,
        startDate:now-10000,endDate:now-5000,doneTime:now-5000,openid:user.openId}]:[]};
    }
    if(op==='calendar event participants'){
      if(state.participantFailure)throw new KTeamError('daily_source_unavailable',403);
      return {list:state.absent?[]:[{openid:'peer-2',personName:'协作甲'},{openid:'peer-2',personName:'协作甲'}]};
    }
    assert.equal(args[args.indexOf('--group-id')+1],room.groupId);
    if(state.hidden)throw new KTeamError('ontology_group_unverified',403);
    if(op==='im message search')return {list:[{...room,ids:['e1']}]};
    assert.equal(op,'im message list');
    const mode=args[args.indexOf('--type')+1];
    if(state.search&&mode!=='old')return {...room,more:true,list:[{msgId:'ahead',sendTime:now+100}]};
    if(state.search)assert.equal(args[args.indexOf('--msg-id')+1],'ahead');
    state.afterMessage?.();
    const msg={msgId:'e1',sendTime:now-500,fromOpenId:peer,replyMsgId:'other',replyOpenId:user.openId,
      content:state.changed?'内容有变化':state.body};
    return {...room,more:false,list:[msg,msg,{msgId:'e2',sendTime:now-700,fromOpenId:user.openId,content:'收到',atOpenIds:[peer]},
      {msgId:'e3',sendTime:now-300,fromOpenId:'someone-else',content:'@测试用户 无明确收件人'}]};
  }};
  const service=new RelationService(root,connector,()=>false,()=>now);
  const open=()=>new OntologyHost(root,connector,{list:async()=>({ok:true,items:[],incomplete:false})});
  let host=open();
  t.after(()=>{host.close();service.close();rmSync(root,{recursive:true,force:true});});
  const run=async()=>{
    const feed=(await service.request({operation:'status'})).feeds[0];
    await service.request(feed?{operation:'refresh',id:feed.id,revision:feed.revision}:{operation:'enable',revision:0,provider:'yzj'});
    await service.settle();
    return service.request({});
  };
  return {state,service,run,root,restart(){host.close();host=open();},
    admin:(action:string,args={})=>host.admin({action,...args}) as Promise<any>};
}

test('协作图以账号实名为中心，独立统计同名协作人，空内容互动也能回到来源',async t=>{
  const {state,run,service}=fixture(t);
  const result=await run(),network=result.graph!.network!;
  assert.equal(network.owner,user.name);
  assert.deepEqual(network.names,['协作甲','协作甲']);
  assert.deepEqual(network.ties.map(r=>r[2]).sort(),['calendar','mention_out','reply_in']);
  assert.equal(result.feeds[0]!.messages,3);
  assert.doesNotMatch(JSON.stringify(result),/owner-test|peer-test|room-test|无关账号|无明确收件人|逐一核对/);
  const {graph,rows}=summarizeRelations(result.graph!);
  const [first]=rows.sort(knowledgeOrder);
  assert.equal(first?.term,term);
  assert.equal(first?.definitions,1);
  assert.equal(first?.proof[0]!.label,room.groupName);
  const {stars}=indexGraph(graph);
  const owner=searchGraph(stars,user.name)[0]!,peers=rankedPeers(stars);
  assert.equal(owner.person?.owner,true);
  assert.equal(neighbors(owner).direct.length,2);
  assert.equal(searchGraph(stars,'协作甲').length,2);
  assert.equal(peers.filter(p=>matchesPeer(p,'exchange')).length,1);
  assert.equal(peers.filter(p=>matchesPeer(p,'calendar')).length,1);
  assert.match(collaborationCaption(peers[0]!),/同名协作人 .*2 条群内互动/);
  assert.match(collaborationCaption(peers[1]!),/1 个共同日程/);
  assert.equal(peers[0]?.person?.received,1);
  assert.equal(peers[0]?.person?.sent,1);
  assert.equal(neighbors(peers[0]!).direct.filter(n=>n.kind==='message').length,2);
  const scene=collaborationScene(owner,peers);
  assert.equal(scene.center,owner);
  assert.equal(scene.lines.length,2);
  assert.ok(scene.points.some(p=>p.star===owner&&!p.x&&!p.y&&!p.z));
  assert.equal((await run()).version,result.version);
  state.absent=true;
  const removed=await run();
  assert.notEqual(removed.version,result.version);
  assert.equal(removed.graph!.network!.names.length,1);
  state.absent=false;
  assert.equal((await run()).graph!.network!.names.length,2);
  state.participantFailure=true;
  const denied=await run();
  assert.equal(denied.feeds[0]?.issue,'partial');
  assert.equal(denied.graph!.network!.ties.length,2);
  state.participantFailure=false;
  state.missing=true;
  assert.equal((await run()).graph!.network!.ties.length,1);
  state.missing=false;state.rename='协作乙';
  const restored=await run();
  assert.deepEqual(restored.graph!.network!.names,['协作乙','协作甲']);
  state.profile.name='测试新名称';
  const renamed=await service.request({since:restored.version});
  assert.equal(renamed.graph?.network?.owner,'测试新名称');
  state.profile.openId='another';
  assert.equal((await service.request({})).graph?.network,undefined);
  state.profile.openId=user.openId;
  assert.equal((await service.request({})).graph?.network?.owner,'测试新名称');
});

test('按来源排序自动核对，伪造选择、切换账号、撤回和退出群后不能沿用之前的核对结果',async t=>{
  const {state,run,service,admin,restart}=fixture(t);
  const {version:since,feeds}=await run(),{domain}=await admin('home'),input={term,domain,since};
  const review=(extra={})=>admin('review-topic',{...input,...extra});
  await assert.rejects(review({groupIds:['room-test']}),/unknown_field/);
  await assert.rejects(review({since:'old'}),/revision_conflict/);
  await assert.rejects(review({term:'无关内容'}),/no_readable_source/);
  await assert.rejects(review({domain:'nonexistent'}),/domain_missing/);
  state.search=true;
  state.afterMessage=()=>{state.profile.openId='unknown';};
  await assert.rejects(review(),/source_changed/);
  state.profile.openId=user.openId;state.afterMessage=undefined;
  state.changed=true;
  await assert.rejects(review(),/source_changed/);
  state.changed=false;
  const result=await review();
  assert.ok(state.seen.includes('im message search'));
  assert.equal(result.candidates.length,1);
  assert.equal(result.candidates[0].term,term);
  const checked=result.summary.messages+result.summary.meetings;
  assert.ok(reviewCoverage(checked,result.summary).includes('全部 '+checked+' 条原文'));
  assert.ok(reviewCoverage(12,result.summary).includes('12 条关联记录中自动核对 '+checked+' 条原文'));
  assert.equal((await admin('home')).counts.all,0);
  const {previewId}=result;
  const timeline=()=>admin('timeline',{domain,term,previewId});
  assert.ok((await timeline()).entries.length);
  const draft={domain,evidence:result.candidates[0].id,term,kind:'Concept',definition:'核对交付项的过程。'};
  state.hidden=true;
  await assert.rejects(admin('draft',draft),/group_unverified/);
  state.hidden=false;
  const saved=await admin('draft',draft);
  assert.equal((await admin('draft',draft)).id,saved.id);
  await admin('clear',{domain,previewId});
  await assert.rejects(timeline(),/source_changed/);
  await assert.rejects(admin('draft',draft),/source_changed/);
  restart();
  const submit=()=>admin('submit',{domain,id:saved.id,revision:saved.revision});
  state.missing=true;
  await assert.rejects(submit(),/source_changed/);
  state.missing=false;
  const pending=await submit();
  const publish=()=>admin('publish',{domain,id:saved.id,revision:pending.revision,reason:'已核验'});
  state.changed=true;
  await assert.rejects(publish(),/source_changed/);
  state.changed=false;
  const feed=feeds[0]!;
  await service.request({operation:'pause',id:feed.id,revision:feed.revision});
  await assert.rejects(publish(),/source_changed/);
  await assert.rejects(review(),/no_readable_source/);
});

test('分页在同一账号版本内拼接大量关系，名称或访问权变化时不返回过期的下一页',async t=>{
  const {root,state,service}=fixture(t);
  const store=new RelationStore(root);
  const feed=store.add('yzj',account,now-10000,now);
  const scope=digest([account,'calendar']);
  try{
    store.apply(feed,[{scope,calendar:true,from:now-10000,through:now,checked:now,marker:'',reconcile:true,
      items:Array.from({length:8},(_,n)=>({sourceId:'meeting-'+n,sequence:0,version:'same',at:now-n,kind:'meeting',removed:false,
        links:new Map(),people:Array.from({length:1801},(_,i)=>({key:digest(i),name:'示例成员 '+i,role:'calendar'}))}))}]);
    const first=await service.request({});
    assert.equal(first.more,true);
    const read=()=>service.request({page:1,since:first.version});
    const second=await read();
    assert.equal(second.more,false);
    assert.equal(first.graph!.network!.names.length+second.graph!.network!.names.length,1801);
    assert.equal(first.graph!.network!.ties.length+second.graph!.network!.ties.length,8*1801);
    state.profile.name='改名';
    await assert.rejects(read(),/revision_conflict/);
    state.profile.name=user.name;
    store.hide(feed,[scope],now);
    await assert.rejects(read(),/revision_conflict/);
    assert.equal((await service.request({})).graph?.network,undefined);
  }finally{store.close();}
});
