import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync,rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {privateTempDir} from './helpers/private-temp.js';
import {OntologyHost} from '../src/ontology/host.js';
import {buildTimeline,invalidReferences,timelineContext,type TopicIndex} from '../src/ontology/timeline.js';
import {assistantAnswer} from '../src/ontology/ask.js';

const groupId='team-example', domain='pilot';
const start = Date.parse('2026-11-08T09:00:00+08:00');
const term='蓝桥IM';
const range = {from:'2026-11-01',to:'2026-11-10',groupIds:[groupId],meetings:true};
const first = '蓝桥 IM 计划在下月上线。';
const second = '蓝桥IM 现已面向试点用户开放。';

test('构建跨源时间线，按问题定位，拒绝伪造来源、复用旧扫描及越权的正式授权',async t=>{
  const root=privateTempDir(join(tmpdir(),'kt-timeline-'));
  let member=true,swapped=false,contents=second,deleted=false,answers=0,histories=0;
  let block:(()=>void)|undefined;
  const connector = {async dailyYzj(a:readonly string[]){
    if (a[0]==='whoami') return {openId:swapped?'other':'owner',orgId:'org'};
    if (a[1]==='group') return {list:member?[{groupId,groupType:2}]:[]};
    if (a[1]==='message') {
      histories++;
      return {groupId,groupType:2,more:false,list:[contents,first].map((content,i)=>({
        msgId:'example-'+i,msgType:'text',sendTime:start+(i===0?3600000:-3600000),content,
      }))};
    }
    if (a[0]==='calendar') return {list:deleted?[]:[{id:'planned',title:'蓝桥IM 讨论会',
      meetingStatus:1,doneTime:start+3000000,startDate:start,endDate:start+3600000}]};
    throw Error('unreachable');
  }};
  const make=()=>new OntologyHost(root,connector,{list:async()=>({ok:true,items:[],incomplete:false})},async timeline=>{
    answers++;
    assert.equal(timeline.entries.length,3);
    if (answers===2) member=false;
    if (answers===3) await new Promise<void>(resolve=>{block=resolve;});
    return '见 [H1] [G5]';
  });
  let host=make();
  t.after(()=>{host.close();rmSync(root,{recursive:true,force:true});});
  const admin=(action:string,body:object={})=>host.admin({domain,action,...body}) as Promise<any>;
  await admin('create');
  await admin('create',{domain:'other'});
  const {token}=await admin('grant',{propose:true});
  const scan=await admin('scan',range);
  const params={previewId:scan.previewId,term:'蓝桥 im'};
  assert.equal(scan.candidates.find((c:any)=>c.count===3).sources.length,2);
  const before=histories;
  const timeline=await admin('timeline',params);
  assert.equal(histories,before+1);
  assert.deepEqual(timeline.entries.map((e:any)=>[e.ref,e.stage]),[['G0','计划'],['H1','会议日程'],['G2','开放']]);
  assert.equal(timeline.entries[0].excerpt,first);
  assert.deepEqual(invalidReferences('[G0] [H1] [G2] [G88] [G88]',timeline),['G88']);
  assert.deepEqual(invalidReferences('H100 [G0, h88] [g99]',timeline),['H88','G99']);
  assert.match(timelineContext(timeline),/2026-11-08 09:00 日程/);
  assert.doesNotMatch(JSON.stringify(timeline),/team-example|example-0|sourceId|author|actor/);
  const question='蓝桥IM 的开放范围变了吗？';
  const result=await admin('ask',{question,previewId:params.previewId});
  assert.deepEqual(result.timeline,timeline);
  assert.deepEqual(result.invalidRefs,['G5']);
  assert.deepEqual((await admin('context',{query:term})).items,[]);
  assert.deepEqual((await admin('list')).items,[]);
  assert.throws(()=>host.tool('Ontology '+token,{tool:'timeline',input:params}),/access_denied/);
  await assert.rejects(admin('timeline',{...params,domain:'other'}),/source_changed/);
  await assert.rejects(admin('ask',{...params,question,records:[{}]}),/unknown_field/);
  await assert.rejects(admin('ask',{...params,question:' '}),/invalid_question/);
  await assert.rejects(admin('ask',{...params,question,term:'未提及的主题'}),/topic_missing/);
  for (const change of [()=>{swapped=true;},()=>{member=false;},()=>{contents='已撤回';},()=>{deleted=true;}]) {
    change();
    await assert.rejects(admin('ask',{...params,question}),/source_changed|group_unverified/);
    swapped=false;member=true;contents=second;deleted=false;
  }
  assert.equal(answers,1);
  await assert.rejects(admin('ask',{...params,question}),/group_unverified/);
  member=true;
  const refresh=await admin('scan',range);
  assert.equal(refresh.added,0);
  assert.notEqual(refresh.previewId,params.previewId);
  await assert.rejects(admin('clear',{previewId:params.previewId}),/source_changed/);
  await assert.rejects(admin('timeline',params),/source_changed/);
  const previewId=refresh.previewId;
  const pending=admin('ask',{previewId,question});
  await new Promise<void>(resolve=>setImmediate(resolve));
  assert.ok(block);
  await assert.rejects(admin('ask',{previewId,question}),/scan_busy/);
  await admin('clear',{previewId});
  block();
  await assert.rejects(pending,/source_changed/);
  await assert.rejects(admin('timeline',{term,previewId}),/source_changed/);
  const last=await admin('scan',range);
  host.close();
  host=make();
  await assert.rejects(admin('ask',{question,previewId:last.previewId}),/source_changed/);
  for(const value of [term,first,second,question,params.previewId])
    assert.ok(!readFileSync(join(root,'ontology.sqlite')).includes(value));
});

test('超预算保留首尾和不同来源并说明遗漏，歧义或取消不回传资料',async()=>{
  const edges=Array.from({length:81},(_,i)=>({
    source: i===4?'meeting' as const:'message' as const,ref:(i===4?'H':'G')+i,
    sourceId:String(i),version:'v',occurredAt:start+i,
  }));
  const index:TopicIndex = new Map([['蓝桥im',{term,edges,conflict:true}],['星河计划',{term:'星河计划',edges,conflict:false}]]);
  const read=async (chosen:typeof edges)=>{
    assert.ok(chosen.length<=64);
    return new Map(chosen.map(e=>[e.sourceId,term+'现已开放，'+'测试'.repeat(105)]));
  };
  const signal=new AbortController().signal;
  const t=await buildTimeline(index,term,'',true,read,signal);
  assert.ok(t.entries.length<64 && t.entries.length>3);
  assert.equal(t.entries.length+t.omitted,edges.length);
  assert.deepEqual(t.entries.slice(0,2).map(e=>e.ref),['G0','H4']);
  assert.equal(t.entries.at(-1)?.ref,'G80');
  assert.match(t.warnings.join(' '),/不同定义.*不完整/);
  await assert.rejects(buildTimeline(index,undefined,'蓝桥 IM 和星河计划',false,read,signal),/topic_missing/);
  await assert.rejects(buildTimeline(index,term,'',false,read,AbortSignal.abort()),{name:'AbortError'});
  await assert.rejects(assistantAnswer(async()=>undefined)(t,'进展',signal),/assistant_unavailable/);
});

test('跨来源主语可带次要修饰语，多个并列实体仍须澄清，只读取选定主题的证据',async()=>{
  const signal=new AbortController().signal;
  const hit=(term:string,n:number,both=true)=>({term,conflict:false,edges:[
    {source:'message' as const,ref:'G'+n,sourceId:'m'+n,occurredAt:start,version:'1'},
    ...(both?[{source:'meeting' as const,ref:'H'+n,sourceId:'h'+n,occurredAt:start,version:'2'}]:[]),
  ]});
  const primary=hit('Harbors',1),other=hit('山岚工程',2),nested=hit('运输布局',3,false);
  const idx:TopicIndex=new Map([['运输布局',nested],['布局',hit('布局',4,false)],
    ['山岚工程',other],['harbors',primary],['harbor',hit('Harbor',5,false)]]);
  let reads=0;
  const ask=(q:string)=>buildTimeline(idx,undefined,q,false,async edges=>{
    reads++;
    assert.deepEqual(edges.map(e=>e.sourceId).sort(),['h1','m1']);
    return new Map(edges.map(e=>[e.sourceId,'Harbors 航线预计下月启用。']));
  },signal);
  for(const q of ['Harbors 的运输布局有哪些风险？','关于「Ｈａｒｂｏｒｓ」，近期提到的运输布局有更新吗？']){
    assert.equal((await ask(q)).term,primary.term);
  }
  for(const q of ['Harbors 和山岚工程','Harbors、运输布局','Harbors vs. 运输布局','Harbors 有消息吗？运输布局呢？',
      'Harbors 在推进时是否影响山岚工程','无匹配','运输布局和 Harbors','Harbors 和 Harbor']){
    await assert.rejects(ask(q),/topic_missing/);
  }
  assert.equal(reads,2);
});

test('实体名重叠时尊重词形与实际出现位置，识别不了多个主语就不读取',async()=>{
  const signal=new AbortController().signal;
  const edges=[{source:'meeting' as const,ref:'H0',sourceId:'h0',occurredAt:start,version:'1'}];
  const index:TopicIndex=new Map(['Grand Valley','Valley','Valleys'].map(term=>[term.toLowerCase(),{term,edges,conflict:false}]));
  let reads=0;
  const ask=(q:string)=>buildTimeline(index,undefined,q,false,async()=>{
    reads++;return new Map([['h0',q]]);
  },signal);
  assert.equal((await ask('Grand Valley 的议程')).term,'Grand Valley');
  assert.equal((await ask('Valley 的议程')).term,'Valley');
  assert.equal((await ask('Valleys 的议程')).term,'Valleys');
  await assert.rejects(ask('Grand Valley 和 Valley 的议程'),/topic_missing/);
  assert.equal(reads,3);
});

test('正式口径排在自动证据之前，冲突同时到达知识包和最终答复，回答期间变更版本需重新提问',async t=>{
  const root=privateTempDir(join(tmpdir(),'kt-versions-'));
  const connector={async dailyYzj(a:readonly string[]){
    if (a[0]==='whoami') return {openId:'human',orgId:'org'};
    if (a[1]==='group') return {list:[{groupId,groupType:2}]};
    if (a[1]==='message') return {groupId,groupType:2,more:false,list:[
      {msgId:'note',msgType:'text',sendTime:start,content:'蓝桥IM是指内测计划。'}]};
    if (a[0]==='calendar') return {list:[]};
    throw Error('unexpected read');
  }};
  let replace=false;
  const host=new OntologyHost(root,connector,{list:async()=>({ok:true,items:[],incomplete:false})},async timeline=>{
    const packed=timelineContext(timeline);
    assert.match(packed,/口径冲突/);
    assert.ok(packed.indexOf('[K1]')>=0 && packed.indexOf('[K1]')<packed.indexOf('[G0]'));
    assert.doesNotMatch(packed,/草稿不可见/);
    if (replace) await publish('调整后的业务定义');
    return '请查阅 [K1] [G0]。';
  });
  t.after(()=>{host.close();rmSync(root,{recursive:true,force:true});});
  const admin=(action:string,body:object={})=>host.admin({domain,action,...body}) as Promise<any>;
  async function review(definition:string) {
    const draft=await admin('draft',{term,definition,kind:'Concept'});
    return admin('submit',{id:draft.id,revision:draft.revision});
  }
  async function publish(definition:string) {
    const item=await review(definition);
    return admin('publish',{id:item.id,revision:item.revision,reason:'测试审批'});
  }
  await admin('create');
  const scan=await admin('scan',range);
  assert.match(scan.candidates[0].suggestion,/内测计划/);
  assert.deepEqual((await admin('list')).items,[]);
  const first=await publish('已经发布的产品');
  await review('草稿不可见');
  const pack=await admin('context',{query:term,tokenBudget:2048});
  assert.match(pack.warnings.join(' '),/冲突/);
  assert.equal(pack.items[0].source.approval,first.id);
  assert.equal(pack.items[0].version,1);
  const params={previewId:scan.previewId,question:term+'代表什么？'};
  const reply=await admin('ask',params);
  assert.match(reply.answer,/口径冲突/);
  assert.deepEqual(reply.invalidRefs,[]);
  assert.deepEqual(invalidReferences('[K1] [K2] [G0]',reply.timeline),['K2']);
  replace=true;
  await assert.rejects(admin('ask',params),/source_changed/);
  const history=(await admin('trace',{id:first.concept})).timeline;
  assert.ok(history.some((r:any)=>r.id===first.id && r.status==='superseded'));
  replace=false;
  assert.equal((await admin('ask',params)).timeline.official[0].version,2);
  const home=await host.admin({action:'home'}) as {domain:string};
  assert.equal(home.domain,domain);
  await admin('create',{domain:'second'});
  const other=await admin('draft',{domain:'second',term,kind:'Concept',definition:'跨范围的另一条已发布定义'});
  const reviewed=await admin('submit',{domain:'second',id:other.id,revision:other.revision});
  await admin('publish',{domain:'second',id:other.id,revision:reviewed.revision,reason:'已核对'});
  await assert.rejects(admin('home-scan',{...range,domain:'second'}),/access_denied/);
  const scoped=await admin('scan',range);
  const scopedTimeline=await admin('timeline',{previewId:scoped.previewId,term});
  assert.equal(scopedTimeline.official.length,1);
  assert.doesNotMatch(JSON.stringify(scopedTimeline),/跨范围/);
  const personal=await admin('home-scan',{...range,includeNebula:true});
  const unified=await admin('ask',{...params,previewId:personal.previewId});
  assert.ok(personal.nebula.links.length);
  assert.equal(unified.timeline.official.length,2);
  assert.ok(unified.timeline.official.every((i:{conflict:boolean})=>i.conflict));
  await assert.rejects(admin('ask',{...params,previewId:scoped.previewId}),/source_changed/);
});
