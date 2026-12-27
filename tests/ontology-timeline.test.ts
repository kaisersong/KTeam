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
