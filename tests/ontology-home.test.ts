import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {privateTempDir} from './helpers/private-temp.js';
import {OntologyStore} from '../src/ontology/store.js';
import type {HomePage,OntologyMap} from '../src/ontology/home.js';
import type {Definition} from '../src/ontology/types.js';
import {domainTags,graphTags,unclassified} from '../src/ontology/domain-tags.js';
import {ontologyGraph,taggedGraph} from '../desktop/renderer/src/ontology-map.js';
import {indexGraph,kinds,overview} from '../desktop/renderer/src/ontology-nebula-model.js';
import type {NebulaSnapshot} from '../src/ontology/nebula.js';

function fixture(t:TestContext){
  const root=privateTempDir(join(tmpdir(),'kt-personal-ontology-'));
  let at=100;
  const open=()=>new OntologyStore(root,()=>at++);
  const db=open();
  t.after(()=>{db.close();rmSync(root,{recursive:true,force:true});});
  const home=(options:Record<string,unknown>={})=>db.admin({action:'home',...options}) as HomePage;
  const map=()=>db.admin({action:'home-map'}) as OntologyMap;
  const admin=(domain:string,action:string,values:Record<string,unknown>={})=>db.admin({domain,action,...values});
  const write=(domain:string,term:string,definition:string,approve=true)=>{
    const {id,revision}=admin(domain,'draft',{kind:'Concept',term,definition}) as Definition;
    if(!approve)return id;
    const next=admin(domain,'submit',{id,revision}) as Definition;
    admin(domain,'publish',{id,revision:next.revision,reason:'核对生效版本'});
    return id;
  };
  return {root,db,open,home,map,admin,write};
}

test('首次访问自动准备唯一的个人写入位置，坏请求不写库，重复打开和重启不重复创建',t=>{
  const {db,open,home,map}=fixture(t);
  for(const input of [{domain:'other'},{offset:-1},{offset:1.5},{view:'hidden'},{query:0},{tag:'a'.repeat(49)},{steward:'any'}])
    assert.throws(()=>home(input),/invalid|unknown_field/);
  assert.throws(()=>db.admin({action:'home-map',query:'private'}),/unknown_field/);
  assert.deepEqual(db.admin({action:'domains'}),{domains:[]});
  assert.deepEqual(map(),{topics:[],limited:false});
  const first=home();
  assert.equal(first.shared,false);
  assert.deepEqual(first.entries,[]);
  assert.deepEqual(first.counts,{all:0,current:0,evidence:0,pending:0,history:0});
  assert.deepEqual(first,home());
  const second=open();
  try {
    assert.deepEqual(second.admin({action:'home'}),first);
    assert.deepEqual(second.admin({action:'domains'}),{domains:[first.domain]});
  } finally {second.close();}
});

test('已有个人范围原位复用，非本人的同名空间不可见，旧版本和云端临时线索不会成为星云里的当前知识',t=>{
  const {root,home,map,admin,write,db}=fixture(t);
  admin('prior','create');
  admin('personal','create');
  write('personal','不可见的制度','另一人的保密定义');
  const sql=new DatabaseSync(join(root,'ontology.sqlite'));
  try {sql.exec("UPDATE domains SET steward='different-owner' WHERE name='personal'");}
  finally {sql.close();}
  write('prior','回款周期','原定义');
  write('prior','回款周期','从到账日计算');
  const records=[{kind:'meeting' as const,sourceId:'test-event',scope:'test',occurredAt:100,text:'展会计划复盘'}];
  assert.ok(db.observe('prior','account',records).candidates.length);
  const current=home();
  assert.equal(current.domain,'prior');
  assert.deepEqual(current.counts,{all:1,current:1,evidence:0,pending:0,history:1});
  assert.doesNotMatch(JSON.stringify(current),/原定义|不可见|展会/);
  const history=home({view:'history'});
  assert.match(JSON.stringify(history.entries),/原定义/);
  assert.deepEqual(map(),{limited:false,topics:[{term:'回款周期',tags:['销售与客户']}]});
  assert.throws(()=>db.answerPack('personal','不可见的制度',true),/domain_missing/);
});

test('一个入口汇总旧知识但分别写回，已授权的旧范围不接收个人新内容，令牌始终隔离',t=>{
  const {admin,db,home,map,write}=fixture(t);
  admin('personal','create');
  const a=admin('personal','grant',{propose:true}) as {token:string;id:string};
  const {domain}=home();
  assert.notEqual(domain,'personal');
  admin('two','create');
  const b=admin('two','grant',{propose:false}) as {token:string};
  const term='客户预算';
  write('personal',term,'甲方批准');
  write('two',term,'乙方批准');
  write(domain,'采购协议','未向其他范围分享');
  const page=home({tag:'财务与经营'});
  assert.equal(page.domain,domain);
  assert.equal(page.counts.current,2);
  assert.deepEqual(new Set(page.entries.map(i=>i.domain)),new Set(['personal','two']));
  assert.ok(page.entries.every(i=>'item' in i&&i.conflict&&i.tags.includes('销售与客户')));
  assert.equal(map().topics.length,2);
  assert.deepEqual(db.answerPack(domain,term).items,[]);
  assert.throws(()=>db.answerPack('two',term,true),/denied/);
  const pack=db.answerPack(domain,term,true);
  assert.equal(pack.items.length,2);
  assert.ok(pack.items.every(i=>i.conflict));
  const read=(token:string)=>db.tool(token,{tool:'ontology_search',input:{query:''}});
  assert.match(JSON.stringify(read(a.token)),/甲方批准/);
  assert.doesNotMatch(JSON.stringify(read(a.token)),/乙方批准|采购协议|财务与经营/);
  assert.match(JSON.stringify(read(b.token)),/乙方批准/);
  assert.doesNotMatch(JSON.stringify(read(b.token)),/甲方批准|采购协议/);
  assert.throws(()=>db.tool(a.token,{tool:'home',input:{}}),/denied/);
  assert.throws(()=>db.tool(a.token,{tool:'ontology_search',input:{query:'',tag:'财务与经营'}}),/unknown_field/);
  admin('personal','revoke',{id:a.id});
  assert.throws(()=>read(a.token),/denied/);
  assert.equal(home().domain,domain);
  write('two',term,'甲方批准');
  assert.ok(home({view:'current',query:term}).entries.every(i=>'item' in i&&!i.conflict));
});

test('筛选和全局计数先于分页，候选和草稿不会自动成为正式口径',t=>{
  const {home,map,write,db,admin}=fixture(t);
  admin('first','create');admin('second','create');
  for(let i=0;i<43;i++)write(i%2?'first':'second','预算单据'+i,'月末归档',false);
  write('first','采购清单','按周归档',false);
  admin('second','document',{sourceId:'policy',text:'活跃客户是指本季度有回款的客户。'});
  const page=home();
  assert.ok(!['first','second'].includes(page.domain));
  assert.equal(page.counts.pending,44);
  assert.equal(page.counts.evidence,1);
  assert.equal(page.entries.length,40);
  assert.equal(page.next,40);
  assert.equal(page.tags.find(t=>t.label==='财务与经营')?.count,43);
  const more=home({offset:page.next});
  assert.equal(more.next,undefined);
  assert.equal(new Set([...page.entries,...more.entries].map(row=>'candidate' in row?row.candidate.id:row.item.id)).size,45);
  assert.equal(home({query:'预算 单据０',tag:'财务与经营'}).entries.length,1);
  const exact=home({query:'预算单据1'}).entries[0]!;
  assert.ok('item' in exact&&exact.item.term==='预算单据1');
  assert.equal(home({tag:'供应链与采购'}).counts.all,1);
  assert.equal(home({view:'evidence'}).tags[0]?.label,'销售与客户');
  assert.equal(map().topics.length,45);
  assert.deepEqual(db.answerPack(page.domain,'预算单据1',true).items,[]);
});

test('自动标签支持多领域、独立共同来源和重复业务词，跳过通用词、孤立线索及推断的二次传播',()=>{
  assert.deepEqual(domainTags('客户预算','合同审核'),['销售与客户','财务与经营','法务与安全']);
  assert.deepEqual(domainTags('ＡＰＩ 方案'),['产品与研发']);
  assert.deepEqual(domainTags('暂定','物流跟进'),['供应链与采购']);
  const topics=['库存盘点','云朵','星光','蓝天'];
  const links:[number,number,string][]=[[0,0,'mentions'],[0,1,'mentions'],[1,0,'mentions'],[1,0,'mentions'],
    [2,0,'mentions'],[2,1,'mentions'],[2,2,'mentions'],[2,3,'mentions'],[3,2,'mentions'],[3,3,'mentions']];
  assert.deepEqual(graphTags(topics,links),[['供应链与采购'],[unclassified],['供应链与采购'],[unclassified]]);
  assert.deepEqual(graphTags(['Aster 预算','Aster 成本','Aster 财报','Aster'],[]).at(-1),['财务与经营']);
  assert.deepEqual(graphTags(['陶瓷行业','陶瓷 乙','陶瓷 丙'],[]),Array(3).fill(['陶瓷']));
  assert.deepEqual(graphTags(['完成甲','完成乙','完成丙'],[]),Array(3).fill([unclassified]));
  assert.deepEqual(graphTags(['同事甲','同事乙','同事丙','同事丁'],[]),Array(4).fill([unclassified]));
  assert.deepEqual(graphTags(Array(4).fill('Porcelain 甲'),[]),Array(4).fill([unclassified]));
});

test('星云可按标签浏览当前已知主题及授权快照，自动归类不伪造来源、修改原图或保留无关节点',()=>{
  const snapshot:NebulaSnapshot={format:'kteam-nebula/1',topics:['预算','采购'],sources:[['G0',1],['H1',2]],
    links:[[0,0,'mentions'],[1,1,'discusses']]};
  const original=structuredClone(snapshot);
  const graph=ontologyGraph({limited:false,topics:[
    {term:'预算',tags:['财务与经营']},{term:'回款',tags:['销售与客户']},{term:'星光',tags:[unclassified]},
  ]},snapshot);
  assert.deepEqual(snapshot,original);
  assert.equal(taggedGraph(graph,''),graph);
  assert.deepEqual(indexGraph(graph).counts,{topic:4,message:1,meeting:1,tag:2,document:0,person:0});
  const view=taggedGraph(graph,'财务与经营');
  assert.deepEqual(view.nodes.map(node=>node.label),['预算','群消息 G0','财务与经营']);
  assert.equal(view.nodes[0]?.storedTerm,'预算');
  assert.equal(graph.nodes.find(node=>node.label==='采购')?.storedTerm,undefined);
  assert.deepEqual(view.edges.map(edge=>edge.relation),['mentions','auto_tag']);
  const mixed=indexGraph({...view,edges:[...view.edges,
    {...view.edges[0]!,relation:'auto_tag'},{...view.edges[1]!,relation:'decision_hint'}]});
  assert.equal(mixed.total,2);
  assert.equal(overview(mixed.stars,new Set(kinds)).lines.length,2);
  assert.deepEqual(taggedGraph(graph,'供应链与采购').nodes.map(n=>n.label),['采购','会议日程 H1']);
  assert.equal(taggedGraph(graph,unclassified).edges.length,0);
  assert.deepEqual(taggedGraph(graph,'未知'),{nodes:[],edges:[]});
  const combined=ontologyGraph({limited:false,topics:[{term:'ERP 接口',tags:['产品与研发']}]},
    {...snapshot,topics:['ｅｒｐ接口','采购']});
  assert.equal(combined.nodes.filter(n=>n.kind==='topic').length,2);
  assert.equal(combined.nodes[0]!.label,'ｅｒｐ接口');
  assert.equal(combined.nodes[0]!.storedTerm,'ERP 接口');
});
