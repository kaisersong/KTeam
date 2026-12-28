import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {rmSync} from 'node:fs';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {privateTempDir} from './helpers/private-temp.js';
import {verifyTransition,verifyLink,approvalAllows} from '../src/ontology/lifecycle.js';
import {createHash} from 'node:crypto';
import {noDeliveryType,projectAssignment,type CollaborationFacts} from '../src/ontology/collab-projection.js';
import {OntologyStore} from '../src/ontology/store.js';
import type {HomePage} from '../src/ontology/home.js';

function setup(t:TestContext) {
  const dir=privateTempDir(join(tmpdir(),'ontology-graph-'));
  let at=100;
  let db=new OntologyStore(dir,()=>at);
  t.after(()=>{db.close();rmSync(dir,{recursive:true,force:true});});
  const admin=(action:string,input:Record<string,unknown>={}):any=>db.admin({domain:'test',action,...input});
  const facts:CollaborationFacts={items:[],incomplete:false};
  const collab=(action:string,input:Record<string,unknown>={}):any=>db.collabAdmin('test',action,input,facts);
  const call=(token:string,tool:string,input:Record<string,unknown>):any=>db.tool(token,{tool,input},facts);
  const publish=(input:Record<string,unknown>,time={})=>{
    const {id,revision}=admin('draft',input);
    const r=admin('submit',{id,revision});
    return admin('publish',{id,revision:r.revision,reason:'已确认生效范围',...time});
  };
  admin('create');
  return {admin,collab,facts,call,publish,get store(){return db;},
    tick(n:number){at=n;},restart(){db.close();db=new OntologyStore(dir,()=>at);}};
}

test('协作状态校验拒绝非法迁移、无凭证过期、缺失交付或未披露偏差',()=>{
  for (const [kind,from,to] of [
    ['Intent','proposed','completed'],['Task','doing','done'],['Approval','approved','pending'],
    ['Decision','decided','decided'],['Commitment','broken','fulfilled'],['Page','candidate','published'],
    ['Rule','review','certified'],['Metric','review','published'],['__proto__','constructor','valueOf'],
  ] as const) assert.throws(()=>verifyTransition(kind,from,to),/invalid_transition/);
  const expire=(detail:Record<string,unknown>)=>verifyTransition('Intent','in_progress','expired',detail);
  assert.throws(()=>expire({}),/invalid_transition/);
  assert.throws(()=>expire({via:'chat',eventId:'e'}),/invalid_transition/);
  expire({via:'sequencer',eventId:'e'});
  expire({via:'task.amend',eventId:'b'});
  const done=(detail:Record<string,unknown>)=>verifyTransition('Task','review','done',detail);
  for (const detail of [{},{artifacts:['a']},{artifacts:[],caveats:[]},{caveats:[],noDeliveryReason:' '},
    {artifacts:['a'],noDeliveryReason:'冲突',caveats:[]},{artifacts:['a'],caveats:[null]}]) {
    assert.throws(()=>done(detail),/invalid_transition/);
  }
  done({artifacts:['a'],caveats:[]});
  done({noDeliveryReason:'仅作核对',caveats:['输入不完整']});
  assert.throws(()=>verifyTransition('Commitment','in_progress','broken',{eventId:'evt'}),/invalid_transition/);
  verifyTransition('Approval','pending','approved',{conditions:['reconciled']});
  assert.equal(approvalAllows('approved',['reconciled'],new Set()),false);
  assert.equal(approvalAllows('approved',['reconciled'],new Set(['reconciled'])),true);
  assert.equal(approvalAllows('rejected',[],new Set()),false);
  assert.throws(()=>verifyLink('Actor','certifies','Metric'),/invalid_relation/);
  const task={state:'accepted',taskRef:'task',headId:'e',revision:3,assignee:'member',artifactVerification:{verified:true},
    artifacts:[{ref:'private path',version:'1',sha256:'0'.repeat(64)}]};
  assert.equal(projectAssignment(task),undefined);
  const receipt=projectAssignment({...task,caveats:[]});
  assert.equal(receipt?.task,'done');
  assert.deepEqual(receipt?.caveats,[]);
  assert.doesNotMatch(JSON.stringify(receipt),/private path/);
});

test('已审核对象按类型分离，关系固定双端版本，冲突定义仅保留在私有溯源',t=>{
  const f=setup(t);
  const term='园区';
  const rows=['Concept','Term','Class','Property','Relationship','TypedPage','SourceMapping']
    .map(kind=>f.publish({term,kind,definition:'定义 '+kind}));
  const [concept,name,type,property,,typed]=rows;
  assert.equal(new Set(rows.map(r=>r.concept)).size,rows.length);
  assert.equal(f.admin('search',{query:term}).items.filter((r:any)=>r.conflict).length,0);
  const link=(a:any,relation:string,b:any,version=1)=>f.collab('link-definition',{
    id:a.concept,expectedVersion:1,relation,target:b.concept,targetVersion:version});
  assert.deepEqual(link(name,'denotes',concept),link(name,'denotes',concept));
  link(concept,'instance_of',type);
  link(typed,'declares',property);
  assert.throws(()=>link(concept,'denotes',type),/invalid_relation/);
  assert.throws(()=>link(name,'denotes',concept,2),/conflict/);
  const graph=()=>f.collab('graph',{id:concept.concept});
  assert.equal(graph().links.filter((e:any)=>e.relation==='denotes').length,1);
  assert.ok(graph().links.some((e:any)=>e.relation==='instance_of' && e.to===type.concept));
  const {token}=f.admin('grant',{propose:true});
  const competitor=f.admin('draft',{kind:'Concept',term,definition:'候选冲突定义'});
  f.admin('reject',{id:competitor.id,revision:1,reason:'口径不一致'});
  const alternatives=f.admin('trace',{id:concept.concept}).conflicts;
  assert.equal(alternatives[0].kind,'Snippet');
  assert.equal(alternatives[0].source,competitor.id);
  assert.equal(alternatives[0].conflict,true);
  assert.doesNotMatch(JSON.stringify(f.call(token,'ontology_search',{query:term})),/候选冲突定义/);
  f.publish({kind:'Class',term,definition:'修订后的类'});
  assert.ok(!graph().links.some((e:any)=>e.relation==='instance_of'));
});

test('指标来源、历史有效版本、Agent 引用与反馈均能追溯，跨域或越权写入失败',t=>{
  const f=setup(t);
  const doc=f.admin('document',{sourceId:'policy',text:'库存周转是指期间内的库存周转次数。'});
  const input={kind:'Metric',term:'库存周转',definition:'按季度计算',evidence:doc.candidates[0].id,
    metric:{formula:'消耗量除以平均库存',timeBasis:'季度',grain:'仓库',unit:'次',filters:'排除虚拟仓',owner:'运营'}};
  const {concept:id}=f.publish(input,{validFrom:90,validUntil:200});
  const {token}=f.admin('grant',{collab:true,propose:true});
  const ref={id:'work',roomId:'group',version:'v1'};
  const {taskId}=f.store.linkWork('test',id,1,ref);
  f.facts.items.push({...ref,next:'审核',status:'待验收'});
  f.call(token,'ontology_get_metric',{id,taskId});
  f.call(token,'ontology_submit_feedback',{id,taskId,comment:'补充说明'});
  const graph=f.collab('graph',{id});
  const hop=(from:string,relation:string,reverse=false)=>{
    const edge=graph.links.find((e:any)=>e.relation===relation && (reverse?e.to:e.from)===from);
    assert.ok(edge?.at && edge.source);
    return reverse?edge.from:edge.to;
  };
  const approval=hop(id,'certifies',true);
  const decision=hop(approval,'based_on');
  const artifact=hop(decision,'evidences',true);
  assert.equal(graph.nodes.find((n:any)=>n.id===artifact).data.ref,'policy');
  const usage=hop(id,'uses',true);
  assert.equal(hop(usage,'in_task'),hop(id,'about',true));
  assert.match(JSON.stringify(graph),/补充说明/);
  f.tick(140);
  f.publish({...input,definition:'按自然月审核'},{validFrom:120,validUntil:300});
  f.restart();
  const prior=f.collab('graph',{id,asOf:105});
  assert.equal(prior.history.length,2);
  assert.equal(prior.history[0].selected,true);
  assert.equal(f.collab('graph',{id}).history[1].selected,true);
  f.admin('create',{domain:'other'});
  assert.throws(()=>f.store.collabAdmin('other','graph',{id},f.facts),/access_denied/);
  assert.throws(()=>f.call(token,'collab_publish',{id}),/denied/);
});

test('决策草稿幂等，定案后只能以新决策替代，违约事件和本地提醒只记录一次',t=>{
  const f=setup(t);
  const {concept:id}=f.publish({term:'交接',kind:'Rule',definition:'需核实'});
  const grant=f.admin('grant',{collab:true,propose:true});
  const propose=(proposal:string)=>f.call(grant.token,'collab_propose_decision',{id,expectedVersion:1,proposal});
  const decide=(id:string,revision:number,status:string,replaces?:string)=>
    f.collab('collab-review',{id,revision,status,replaces,reason:'已确认'});
  const p=propose('提交时核实');
  assert.deepEqual(p,propose('提交时核实'));
  assert.throws(()=>decide(p.id,1,'decided'),/invalid_transition/);
  decide(p.id,1,'proposed');
  decide(p.id,2,'decided');
  assert.throws(()=>decide(p.id,3,'decided'),/invalid_transition/);
  const second=propose('验收时核实');
  decide(second.id,1,'proposed');
  decide(second.id,2,'decided',p.id);
  const ref={id:'work',roomId:'group',version:'v1'};
  f.store.linkWork('test',id,1,ref);
  const task={roomId:ref.roomId,taskRef:'job',revision:2,headId:'event',principal:'owner',assignee:'member'};
  assert.equal(projectAssignment({...task,state:'broken'}),undefined);
  assert.equal(projectAssignment({...task,state:'expired',via:'sequencer'})?.commitment,undefined);
  const assignment=projectAssignment({...task,state:'disputed'})!;
  assert.equal(assignment.disputed,true);
  assert.equal(assignment.commitment,undefined);
  f.facts.items.push({...ref,status:'待处理',next:'检查偏差',assignment});
  assert.equal(f.collab('collab-inbox').notices[0].reason,'commitment_disputed');
  assert.equal(f.admin('audit').events.filter((e:any)=>e.action==='commitment_broken').length,0);
  // Contract test for a separate authoritative finding, never inferred from a task.
  f.facts.items[0]!.assignment={...assignment,disputed:false,eventId:'finding',commitment:'broken'};
  assert.equal(f.collab('collab-inbox').notices.length,2);
  f.restart();
  assert.equal(f.collab('collab-inbox').notices.length,2);
  assert.equal(f.admin('audit').events.filter((e:any)=>e.action==='commitment_broken').length,1);
  const graph=f.collab('graph',{id});
  assert.ok(graph.links.some((e:any)=>e.relation==='supersedes'));
  assert.doesNotMatch(JSON.stringify(f.call(grant.token,'ontology_get_concept',{id})),/提交时核实|验收时核实/);
  const filter=f.store.agentFilter(grant.token);
  assert.ok(filter(ref));
  f.admin('revoke',{id:grant.id});
  assert.throws(()=>f.call(grant.token,'collab_list_commitments',{id}),/access_denied/);
  f.facts.items.length=0;
  assert.equal(f.collab('collab-inbox').notices.length,0);
});

test('已定案决策进入正式检索与上下文包，草稿与跨域不可见，替代链可溯源',t=>{
  const f=setup(t);
  const {concept:id}=f.publish({term:'活跃客户',kind:'Rule',definition:'近90天有已支付订单'});
  const grant=f.admin('grant',{collab:true,propose:true});
  const propose=(proposal:string)=>f.call(grant.token,'collab_propose_decision',{id,expectedVersion:1,proposal});
  const review=(pid:string,revision:number,status:string,replaces?:string)=>
    f.collab('collab-review',{id:pid,revision,status,replaces,reason:'已确认口径'});
  const search=(token:string,q:string)=>f.call(token,'ontology_search',{query:q}).items
    .filter((i:any)=>i.kind==='Decision');
  const first=propose('活跃客户按已支付订单计');
  const decisions=(view='all')=>(f.store.admin({action:'home',view}) as HomePage).entries
    .flatMap(row=>'item' in row&&row.item.kind==='Decision'?[row.item.id]:[]);
  assert.deepEqual(first,propose('活跃客户按已支付订单计'));
  // 草稿与提议阶段不进正式检索。
  assert.equal(search(grant.token,'活跃客户').length,0);
  review(first.id,1,'proposed');
  assert.deepEqual(decisions(),[]);
  assert.equal(search(grant.token,'活跃客户').length,0);
  f.tick(200);
  review(first.id,2,'decided');
  let found=search(grant.token,'已支付订单');
  assert.equal(found.length,1);
  assert.equal(found[0].status,'decided');
  assert.equal(found[0].term,'活跃客户');
  assert.equal(found[0].decision.concept,id);
  assert.equal(found[0].decision.reason,'已确认口径');
  assert.ok(found[0].source.steward && found[0].source.approval===first.id);
  // 上下文包同样带决策及出处。
  const pack=f.call(grant.token,'ontology_context_pack',{query:'活跃客户'});
  assert.ok(pack.items.some((i:any)=>i.kind==='Decision' && i.status==='decided'));
  // get_concept 仍只返回定义本身，决策经检索面获取。
  assert.doesNotMatch(JSON.stringify(f.call(grant.token,'ontology_get_concept',{id})),/按已支付订单计/);
  // 新决策替代旧决策：两者都可查，替代链双向标注，现行在前。
  const second=propose('活跃客户改按回款计');
  review(second.id,1,'proposed');
  f.tick(300);
  review(second.id,2,'decided',first.id);
  found=search(grant.token,'活跃客户');
  assert.equal(found.length,2);
  assert.equal(found[0].id,second.id);
  assert.equal(found[0].decision.replaces,first.id);
  assert.equal(found[1].status,'superseded');
  assert.equal(found[1].decision.supersededBy,second.id);
  assert.deepEqual(decisions(),[second.id]);
  assert.deepEqual(decisions('current'),[second.id]);
  assert.deepEqual(decisions('history'),[first.id]);
  const pack2=f.call(grant.token,'ontology_context_pack',{query:'活跃客户'});
  assert.ok(pack2.warnings.some((w:string)=>/已被替代/.test(w)));
  // 越权：其他域的 grant 看不到本域决策；吊销后拒绝。
  f.admin('create',{domain:'other'});
  const other=f.store.admin({domain:'other',action:'grant',propose:true}) as any;
  assert.equal(search(other.token,'活跃客户').length,0);
  f.admin('revoke',{id:grant.id});
  assert.throws(()=>f.call(grant.token,'ontology_search',{query:'活跃客户'}),/access_denied/);
  // 恢复：重启后定案决策仍可检索。
  f.restart();
  const again=f.admin('grant',{propose:true});
  assert.equal(search(again.token,'活跃客户').length,2);
});

test('无交付声明须有受核验的同任务凭证，正文、空附件、缺失 caveats 和混合产物均不能替代',()=>{
  const task={state:'accepted',taskRef:'task',headId:'head',assignee:'member',revision:1,
    artifactVerification:{verified:true},caveats:[]};
  const reason={kind:'kteam.no-delivery@1',taskRef:'task',reason:'核对完成'};
  const body=JSON.stringify(reason);
  const make=(text:string)=>({ref:'message://room/receipt',version:1,media_type:noDeliveryType,
    sha256:createHash('sha256').update(text).digest('hex')});
  const valid={...task,artifacts:[make(body)]};
  assert.equal(projectAssignment(valid,body)?.artifacts.length,0);
  assert.equal(projectAssignment(valid,body)?.task,'done');
  for (const text of ['没有交付物',JSON.stringify({...reason,taskRef:'another'}),JSON.stringify({...reason,reason:''}),
    JSON.stringify({...reason,status:'approved'})]) assert.equal(projectAssignment({...task,artifacts:[make(text)]},text),undefined);
  assert.equal(projectAssignment(valid,body+' '),undefined);
  assert.equal(projectAssignment({...valid,caveats:undefined},body),undefined);
  assert.equal(projectAssignment({...valid,artifactVerification:undefined},body),undefined);
  assert.equal(projectAssignment({...valid,artifacts:[],noDeliveryReason:'已完成'},body),undefined);
  assert.equal(projectAssignment({...valid,artifacts:[make(body),{...make(body),media_type:'text/plain'}]},body),undefined);
});
