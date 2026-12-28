import assert from 'node:assert/strict';
import {test, type TestContext} from 'node:test';
import {privateTempDir} from './helpers/private-temp.js';
import {readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {OntologyStore} from '../src/ontology/store.js';
import type {Observation} from '../src/ontology/types.js';

function pilot(t:TestContext) {
  const root = privateTempDir(join(tmpdir(),'kt-ontology-'));
  let at = 100;
  let db = new OntologyStore(root,()=>at);
  t.after(()=>{db.close();rmSync(root,{recursive:true,force:true});});
  const admin = (action:string, input:Record<string,unknown> = {}):any=>db.admin({action,domain:'sales',...input});
  const call = (token:string, tool:string, input:Record<string,unknown>):any=>db.tool(token,{tool,input});
  admin('create');
  return {
    root, admin, call, now(n:number) { at = n; },
    restart() { db.close(); db = new OntologyStore(root,()=>at); },
    observe:(records:Observation[])=>db.observe('sales','account',records),
  };
}
const term = '活跃客户';
const draft = {term, kind:'Concept',definition:'本季度有回款的客户'};
const target = ({id,revision}:{id:string;revision:number})=>({id,revision});
const review = (item:{id:string;revision:number})=>({...target(item),reason:'核对了制度与生效期'});

test('only owner-approved versions enter a pack, with provenance and two independent time axes',t=>{
  const f = pilot(t);
  const {admin,call} = f;
  const {token} = admin('grant',{propose:true});
  const search = (input={})=>admin('search',{query:term,...input}).items;
  const source = {sourceId:'policy',text:'活跃客户是指本季度有回款的客户。'};
  const doc = admin('document',source);
  assert.equal(doc.added,1);
  const input = {...draft,evidence:doc.candidates[0].id};
  const d = admin('draft',input);
  assert.equal(admin('draft',input).id,d.id);
  assert.throws(()=>admin('publish',review(d)),/conflict/);
  const r = admin('submit',target(d));
  assert.throws(()=>admin('submit',target(d)),/conflict/);
  assert.equal(search().length,0);
  f.now(120);
  const first = admin('publish',{...review(r),validFrom:110});
  assert.equal(first.version,1);
  const id = first.concept;
  assert.equal(call(token,'ontology_get_concept',{id}).items[0].definition,draft.definition);
  assert.throws(()=>call(token,'ontology_get_metric',{id}),/not_found/);
  assert.equal(search({asOf:109}).length,0);
  assert.equal(search({asOf:111,recordedAt:115}).length,0);
  assert.equal(search({asOf:111})[0].source.approval,d.id);
  f.now(140);
  const other = admin('submit',target(admin('draft',{...draft,definition:'近半年有回款的客户'})));
  const pack = call(token,'ontology_context_pack',{query:term,budget:2000});
  assert.equal(pack.items[0].conflict,true);
  assert.equal(search({recordedAt:130})[0].conflict,false);
  assert.match(pack.warnings.join(''),/冲突/);
  assert.doesNotMatch(JSON.stringify(pack),/半年/);
  const second = admin('publish',{...review(other),validFrom:150,validUntil:200});
  assert.equal(second.replaces,first.id);
  assert.equal(second.concept,id);
  f.restart();
  assert.equal(search()[0].version,1);
  assert.equal(search({asOf:150})[0].version,2);
  assert.equal(search({asOf:200}).length,0);
  assert.equal(admin('trace',{id}).timeline.length,6);
  assert.equal(admin('trace',{id}).evidence[0].sourceId,'policy');
  assert.equal(admin('document',{...source,text:'活跃客户是指近一年有回款的客户。'}).added,1);
  assert.equal(admin('document',source).added,0);
  assert.equal(admin('document',source).candidates.length,0);
  assert.ok(search()[0].stale);
  assert.equal(search({recordedAt:130})[0].stale,false);
  assert.throws(()=>admin('draft',input),/access_denied/);
  f.now(160);
  assert.throws(()=>admin('deprecate',review(first)),/conflict/);
  admin('deprecate',review(second));
  assert.equal(search().length,0);
  assert.equal(search({asOf:159})[0].version,2);
});

test('metrics require a complete specification, a review and a bounded validity interval',t=>{
  const {admin,call} = pilot(t);
  const incomplete = {...draft,kind:'Metric'};
  assert.throws(()=>admin('submit',target(admin('draft',incomplete))),/metric_incomplete/);
  const metric = {formula:'分组去重计数',timeBasis:'自然季度',grain:'客户',unit:'户',filters:'排除测试账号',owner:'销售运营'};
  for (const field of Object.keys(metric))
    assert.throws(()=>admin('draft',{...incomplete,metric:{...metric,[field]:' '}}),/invalid/);
  const item = admin('draft',{...incomplete,metric});
  const r = admin('submit',target(item));
  assert.throws(()=>admin('publish',review(r)),/time_invalid/);
  assert.throws(()=>admin('publish',{...review(r),validFrom:200,validUntil:100}),/invalid/);
  const certified = admin('publish',{...review(r),validFrom:50,validUntil:200});
  assert.equal(certified.status,'certified');
  const {token} = admin('grant',{propose:false});
  assert.deepEqual(call(token,'ontology_get_metric',{id:certified.concept}).items[0].metric,metric);
  assert.throws(()=>call(token,'ontology_get_concept',{id:certified.concept}),/not_found/);
});

test('a capability cannot choose its tenant or impersonate a steward; revocation survives restart',t=>{
  const f = pilot(t), {call,admin} = f;
  const other = {domain:'legal'};
  admin('create',other);
  const {token,id} = admin('grant',{...other,propose:true});
  const d = admin('draft',draft);
  assert.throws(()=>admin('submit',{...other,...target(d)}),/denied/);
  assert.throws(()=>admin('publish',{...review(d),requestSource:'user'}),/unknown_field/);
  assert.throws(()=>admin('draft',{...draft,status:'certified'}),/unknown_field/);
  assert.throws(()=>call(token,'ontology_publish',review(d)),/denied/);
  assert.throws(()=>call(token,'ontology_search',{query:'',domain:'sales'}),/unknown_field/);
  assert.throws(()=>call(token,'ontology_propose_page',{...draft,steward:true}),/unknown_field/);
  const s = admin('publish',review(admin('submit',target(d))));
  assert.throws(()=>call(token,'ontology_submit_feedback',{id:s.concept,comment:'test'}),/denied/);
  assert.deepEqual(call(token,'ontology_search',{query:''}).items,[]);
  assert.throws(()=>admin('revoke',{id}),/denied/);
  admin('revoke',{...other,id});
  f.restart();
  assert.throws(()=>call(token,'ontology_search',{query:''}),/denied/);
  assert.ok(!readFileSync(join(f.root,'ontology.sqlite')).includes(token));
});

test('cloud observations link across a scan without persisting excerpts or allowing a replay to publish',t=>{
  const f = pilot(t);
  const common = '北斗项目验收标准';
  const rows:Observation[] = [
    {kind:'message',scope:'team',sourceId:'a',occurredAt:90,text:'请确认北斗项目验收标准，暂不对外。'},
    {kind:'meeting',scope:'calendar',sourceId:'b',occurredAt:95,text:'北斗项目验收标准'},
    {kind:'message',scope:'team',sourceId:'c',occurredAt:98,text:'我负责《交割清单》。'},
  ];
  const first = f.observe(rows);
  const link = first.candidates.find(s=>s.term===common);
  assert.ok(link && link.sources.length===2 && link.examples?.length===2);
  const second = f.observe(rows);
  assert.equal(second.added,0);
  assert.equal(second.duplicates,3);
  assert.deepEqual(second.candidates,first.candidates);
  f.restart();
  assert.deepEqual(f.admin('list').candidates,[]);
  assert.deepEqual(f.admin('list').items,[]);
  assert.equal(f.admin('context',{query:''}).items.length,0);
  const contents = readFileSync(join(f.root,'ontology.sqlite'));
  for (const value of [common,'交割清单','暂不对外']) assert.ok(!contents.includes(value));
  assert.throws(()=>f.admin('draft',{...draft,evidence:link.id}),/denied/);
  const item = f.admin('draft',{...draft,term:common,evidence:link.id});
  const trace = f.admin('trace',{id:item.id});
  assert.deepEqual(trace.evidence,[{id:link.id,private:true}]);
});

test('rejected drafts, conflicting source definitions, a bounded context and stale review protection',t=>{
  const {admin}=pilot(t);
  const one = admin('document',{sourceId:'a',text:'活跃客户是指本季度有回款的客户。'});
  admin('document',{sourceId:'b',text:'活跃客户是指本年有回款的客户。'});
  assert.ok(admin('list').candidates[0].conflict);
  const r = admin('submit',target(admin('draft',{...draft,evidence:one.candidates[0].id})));
  const alt = admin('submit',target(admin('draft',{...draft,definition:'此定义暂不采用'})));
  const rejected = admin('reject',review(alt));
  assert.throws(()=>admin('publish',review(rejected)),/conflict/);
  admin('publish',review(r));
  const pack=admin('context',{query:term,budget:512});
  assert.match(pack.warnings.join(''),/冲突/);
  assert.ok(Buffer.byteLength(JSON.stringify(pack))<=512);
  assert.equal(pack.items.length+pack.omitted,1);
  assert.throws(()=>admin('context',{query:'',budget:511}),/budget/);
  const a=admin('submit',target(admin('draft',{...draft,definition:'变更甲'})));
  const b=admin('submit',target(admin('draft',{...draft,definition:'变更乙'})));
  admin('publish',review(a));
  assert.throws(()=>admin('publish',review(b)),/conflict/);
  assert.ok(admin('audit').events.some((e:any)=>e.action==='reject'));
});

test('a reviewed formula change is disclosed even with an identical label and prose; a page cannot downgrade a metric',t=>{
  const {admin,call}=pilot(t);
  const metric = {formula:'去重计数',timeBasis:'自然季度',grain:'客户',unit:'户',filters:'排除测试账号',owner:'销售运营'};
  const input = {...draft,kind:'Metric',metric};
  const r = admin('submit',target(admin('draft',input)));
  const first = admin('publish',{...review(r),validFrom:50,validUntil:200});
  admin('submit',target(admin('draft',{...input,metric:{...metric,filters:'包含测试账号'}})));
  const current = admin('context',{query:term});
  assert.equal(current.items[0].conflict,true);
  assert.doesNotMatch(JSON.stringify(current),/包含测试账号/);
  const {token}=admin('grant',{propose:true});
  const proposed=call(token,'ontology_propose_page',{term,definition:'无口径的提案'});
  assert.throws(()=>admin('submit',{id:proposed.id,revision:1}),/kind_conflict/);
  assert.equal(call(token,'ontology_get_metric',{id:first.concept}).items[0].version,1);
});

test('matching meeting titles never bring a rejected message or contact details back into the preview',t=>{
  const f=pilot(t);
  const title='北斗项目验收标准';
  const message={kind:'message' as const,scope:'team',occurredAt:50};
  const result=f.observe([
    {...message,kind:'meeting',sourceId:'meeting',text:title},
    {...message,sourceId:'sensitive',text:title+' 密码：保密内容'},
    {...message,sourceId:'safe',text:title+' 请找 alice@example.test 13012345678'},
  ]);
  const link=result.candidates.find(s=>s.term===title);
  assert.equal(link?.count,2);
  assert.doesNotMatch(JSON.stringify(result),/保密内容|alice|13012345678/);
});

test('同一中英文实体的不同间距沿用同一版本链和类型限制',t=>{
  const f=pilot(t);
  const first=f.admin('draft',{...draft,term:'星桥 AI'});
  const same=f.admin('draft',{...draft,term:'星桥ＡＩ'});
  assert.equal(first.id,same.id);
  const live=f.admin('publish',review(f.admin('submit',target(first))));
  f.restart();
  const rule=f.admin('draft',{...draft,term:'星桥ai',kind:'Rule'});
  assert.throws(()=>f.admin('submit',target(rule)),/kind_conflict/);
  f.now(250);
  const update=f.admin('draft',{...draft,term:'星桥AI',definition:'限定本年'});
  const v2=f.admin('publish',review(f.admin('submit',target(update))));
  assert.equal(v2.concept,live.concept);
  assert.equal(v2.version,2);
  assert.equal(f.admin('context',{query:'星桥 AI'}).items.length,1);
  assert.equal(f.admin('context',{query:'星桥AI',asOf:120}).items[0].version,1);
});

test('按来源、预算和授权隔离正式定义，裁剪来源可解释且小预算不消除冲突提示',async t=>{
  const {contextPack}=await import('../src/ontology/context.js');
  const {admin,call}=pilot(t);
  const {token}=admin('grant',{propose:false});
  const note=admin('document',{sourceId:'scope',text:'星阶是指内部测试。'});
  assert.equal(note.candidates[0].suggestion,'星阶是指内部测试');
  const item=admin('submit',target(admin('draft',{...draft,definition:'定义'.repeat(400)})));
  admin('publish',review(item));
  admin('submit',target(admin('draft',{...draft,definition:'未采纳的替代方案'})));
  const body={query:'',tokenBudget:512};
  const pack=call(token,'ontology_context_pack',body);
  assert.equal(pack.omitted,1);
  assert.equal(pack.trimmed.budget,1);
  assert.ok(Buffer.byteLength(JSON.stringify(pack))<=512);
  assert.match(pack.warnings.join(''),/冲突/);
  assert.doesNotMatch(JSON.stringify(pack),/星阶|内部测试|未采纳/);
  const official=admin('search',{query:''}).items[0];
  const noSource=contextPack([{...official,source:{approval:'',steward:''}}]);
  assert.equal(noSource.items.length,0);
  assert.equal(noSource.trimmed.noSource,1);
  assert.throws(()=>call(token,'ontology_context_pack',{...body,tokenBudget:511}),/budget/);
  assert.throws(()=>call(token,'ontology_context_pack',{...body,domain:'another'}),/unknown_field/);
  for (const tool of ['ontology_publish','ontology_certify','ontology_delete','ontology_execute','ontology_list_snippets'])
    assert.throws(()=>call(token,tool,{}),/access_denied/);
});
