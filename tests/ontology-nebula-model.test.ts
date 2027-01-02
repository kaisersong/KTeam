import {test} from 'node:test';
import assert from 'node:assert/strict';
import {relationGraph} from '../desktop/renderer/src/ontology-map.js';
import {
  createGraphSearch,describe,focusScene,indexGraph,kinds,neighbors,overview,searchGraph,type NebulaGraph,type Scene,
} from '../desktop/renderer/src/ontology-nebula-model.js';

const fixture:NebulaGraph={
  nodes:[
    {id:'a',label:'云朵 A',kind:'topic'},
    {id:'b',label:'云朵 AB',kind:'topic'},
    {id:'c',label:'独立项目',kind:'topic'},
    {id:'d',label:'下一期',kind:'topic'},
    {id:'m',label:'群消息 G7',kind:'message',time:100},
    {id:'h',label:'会议日程 H4',kind:'meeting',time:300},
    {id:'n',label:'群消息 G8',kind:'message',time:400},
  ],
  edges:[
    {from:'a',to:'m',relation:'mentions'}, {from:'a',to:'h',relation:'discusses'},
    {from:'b',to:'m',relation:'mentions'}, {from:'b',to:'h',relation:'defines'},
    {from:'b',to:'n',relation:'decision_hint'}, {from:'d',to:'n',relation:'commitment_hint'},
  ],
};

test('群名与会议标题直接显示，同名群消息不合并且兼容编号查找，提及线索不能代替标题',()=>{
  const {stars}=indexGraph(relationGraph({
    topics:['验收流程','交付评审会'],groupNames:['交付工作群','交付工作群','交付工作群'],
    sources:[['G17',100,'云之家',0],['G22',300,'飞书',1],['H3',600,'云之家'],['H4',500,'钉钉'],['G23',500,'企业微信'],['G25',200,'云之家',2]],
    links:[[0,0,'mentions'],[0,1,'mentions'],[0,2,'mentions'],[1,2,'discusses'],[0,3,'mentions'],[1,4,'mentions'],[0,5,'mentions']],
  }));
  assert.deepEqual(searchGraph(stars,'交付工作群').map(s=>s.id),['G22','G25','G17']);
  assert.equal(searchGraph(stars,'G17')[0]!.origin,'云之家 · 同名群 1/2');
  assert.equal(searchGraph(stars,'G25')[0]!.origin,'云之家 · 同名群 2/2');
  assert.equal(searchGraph(stars,'G17')[0]!.label,'交付工作群');
  assert.equal(searchGraph(stars,'飞书 · 群消息 G22')[0]!.label,'交付工作群');
  assert.equal(searchGraph(stars,'H3')[0]!.label,'交付评审会');
  assert.equal(searchGraph(stars,'交付评审会')[0]!.kind,'topic');
  assert.equal(searchGraph(stars,'H4')[0]!.label,'钉钉 · 会议');
  assert.equal(searchGraph(stars,'G23')[0]!.label,'企业微信 · 群消息');
});
function pairs({points,lines}:Scene) {
  return lines.map(([i,j])=>[points[i]!.star.id,points[j]!.star.id].join('-')).sort();
}

test('星云只画有效的主题与记录连线，重复记录保留不同关系且按记录去重',()=>{
  const result=indexGraph({
    nodes:[...fixture.nodes,{id:'m',kind:'meeting',label:'不应覆盖'}],
    edges:[...fixture.edges,fixture.edges[0]!,
      {from:'a',to:'m',relation:'decision_hint'},
      {from:'h',to:'a',relation:'reverse'}, {from:'a',to:'b',relation:'invalid'},
      {from:'a',to:'missing',relation:'mentions'}, {from:'a',to:'n',relation:'   '}],
  });
  assert.equal(result.total,7);
  assert.deepEqual(result.counts,{topic:4,meeting:1,message:2,tag:0,document:0,person:0});
  const a=searchGraph(result.stars,' 云 朵Ａ ')[0]!;
  assert.equal(a.id,'a');
  const m=searchGraph(result.stars,'g7')[0]!;
  assert.equal(m.label,'群消息 G7');
  assert.equal(a.links.size,2);
  assert.equal(describe(a.links.get(m)!),'提及、决策线索');
  assert.deepEqual(pairs(overview(result.stars,new Set(kinds))),['a-h','a-m','b-h','b-m','b-n','d-n']);
});

test('聚焦主题或记录只沿实际关系走两跳，按不同中间节点计数，切换筛选后能复原',()=>{
  const {stars}=indexGraph(fixture);
  const a=stars.find(node=>node.id==='a')!;
  const selection=neighbors(a);
  assert.deepEqual(selection.direct.map(n=>n.id),['h','m']);
  assert.deepEqual(selection.indirect.map(n=>n.id),['b']);
  assert.equal(selection.shared.get(selection.indirect[0]!),2);
  assert.deepEqual(pairs(focusScene(selection)),['a-h','a-m','b-h','b-m']);
  const fromMessage=neighbors(stars.find(node=>node.id==='m')!);
  assert.deepEqual(fromMessage.indirect.map(n=>n.id),['h','n']);
  assert.deepEqual(pairs(focusScene(fromMessage)),['a-h','a-m','b-h','b-m','b-n']);
  const filtered=overview(stars,new Set(['topic','meeting']));
  assert.deepEqual(pairs(filtered),['a-h','b-h']);
  assert.ok(filtered.points.every(p=>p.star.kind!=='message'));
  assert.equal(overview(stars,new Set(kinds)).lines.length,6);
  const lone=focusScene(neighbors(stars.find(n=>n.id==='c')!));
  assert.equal(lone.points.length,1);
  assert.deepEqual(lone.lines,[]);
  assert.deepEqual(searchGraph(stars,'不存在'),[]);
  assert.deepEqual(overview([],new Set(kinds)),{points:[],lines:[],center:undefined});
});

test('上万节点的缩放层级不截断搜索和两跳记录，共享记录会随同源主题进入前景',()=>{
  const nodes:NebulaGraph['nodes']=Array.from({length:12000},(_,i)=>({
    id:'g'+i,kind:'message',label:'消息 G'+i,time:i,
  }));
  const edges=nodes.map(n=>({from:'t',to:n.id,relation:'mentions'}));
  nodes.push({id:'t',kind:'topic',label:'示例'},{id:'u',kind:'topic',label:'共享'});
  edges.push({from:'u',to:'g0',relation:'mentions'});
  const {stars}=indexGraph({nodes,edges});
  const scene=overview(stars,new Set(kinds));
  assert.equal(scene.points.length,nodes.length);
  assert.equal(scene.lines.length,edges.length);
  assert.ok(scene.points.every(p=>Number.isFinite(p.x+p.y+p.z+p.size+p.level)));
  assert.equal(searchGraph(stars,' g 11999 ')[0]!.id,'g11999');
  const focus=focusScene(neighbors(searchGraph(stars,'示例')[0]!));
  assert.equal(focus.lines.length,12001);
  assert.equal(focus.points.find(p=>p.star.id==='g0')!.level,0);
});

test('连续搜索保留图谱顺序，支持回删、换词、重复输入及切换快照',()=>{
  const {stars}=indexGraph({nodes:[
    {id:'G18',kind:'message',label:'评审批次',origin:'云之家'},
    {id:'G19',kind:'message',label:'评审',origin:'云之家'},
    {id:'G17',kind:'message',label:'评',origin:'审批'},
    {id:'H1',kind:'meeting',label:'评审',origin:'飞书',time:10},
  ],edges:[]});
  const search=createGraphSearch(stars);
  for(const query of ['评','评审','评审批','不存在','不存在的','评','评','  ','Ｇ','Ｇ１','G19','云之家 · 群消息 G18','飞书','H1']){
    assert.deepEqual(search(query).map(s=>s.id),searchGraph(stars,query).map(s=>s.id));
  }
  assert.deepEqual(search('评审').map(s=>s.id),['H1','G19','G18']);
  assert.deepEqual(createGraphSearch([])('评审'),[]);
});
