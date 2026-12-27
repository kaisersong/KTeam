import {draftEvidence,sentEvidence,sameDraft} from '../desktop/voice-delivery.js';
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {conversationComposer,conversationOpened,conversationTarget,conversationTitle,recipientSidebar,recipientSearch,recipientResults,recipientLocated} from '../desktop/voice-conversation.js';
import {AssistTreeText,checkedConversationSite,completeConversationTree,conversationObservation,conversationEvidence,readAssistTree,recipientSidebarEvidence,recipientSearchEvidence,retainedLauncher,searchLauncher,searchTransition} from '../desktop/assist-capture.js';

import {receiptWaitMs,searchForRecipient,waitForReceiptRead} from '../desktop/voice-recipient-search.js';

type Node=Record<string,unknown>;
const contact='乐闻';
function fixture(){
 const nodes:Node[]=[];
 const add=(parent:Node|undefined,role:string,x:number,y:number,w:number,h:number,extra:Node={})=>{
  const node:Node={element_index:nodes.length,parent_index:parent?.element_index,role,frame:{x,y,w,h},...extra};
  nodes.push(node);
  return node;
 };
 const window=add(undefined,'AXWindow',0,0,1260,810,{subrole:'AXStandardWindow'});
 const main=add(window,'AXWebArea',0,32,1260,778,{url:'https://inbox.example'});
 const list=add(main,'AXList',52,88,298,714,{subrole:'AXContentList'});
 const text=(label:string)=>({label,value:label});
 const item=(name:string,y:number,body:string)=>{
  const row=add(list,'AXLink',60,y,282,66,{actions:['AXPress','AXShowMenu'],enabled:true,selected:false,
   label:name+' 10:21 '+body,element_token:'snapshot:'+nodes.length});
  const icon=add(row,'AXImage',72,y+12,40,40);
  const title=add(row,'AXStaticText',124,y+9,60,18,text(name));
  const time=add(row,'AXStaticText',268,y+11,48,16,text('10:21'));
  const summary=add(row,'AXStaticText',124,y+33,175,17,text(body));
  return {row,icon,title,time,summary};
 };
 const first=item('明月',96,contact),second=item(contact,166,'下午有空吗');
 const right=add(main,'AXWebArea',365,40,895,760);
 const title=add(right,'AXStaticText',386,56,92,21,text(contact));
 add(right,'AXTextField',386,131,160,31,{subrole:'AXSearchField'});
 return {nodes,add,window,main,list,item,first,second,right,title};
}

test('分栏会话仅以首个姓名精确定位，返回本次原生令牌以及不含消息或身份文本的核对摘要',()=>{
 const {nodes,first,second}=fixture();
 const target=conversationTarget(nodes,contact);
 assert.equal(target.status,'unique');
 if(target.status!=='unique')return;
 assert.deepEqual(target,{status:'unique',token:second.row.element_token,key:target.key});
 assert.match(target.key,/^[0-9a-f]{64}$/u);
 assert.equal(conversationTarget(nodes,'明月').status,'unique');
 assert.equal(conversationTarget(nodes,'乐').status,'missing');
 assert.equal(conversationTarget(nodes,'下午有空吗').status,'missing');
 for(const row of [first.row,second.row])row.element_token='fresh:'+row.element_index;
 second.row.label=contact+' 11:52 换一条消息';
 second.time.label=second.time.value='11:52';
 second.summary.label=second.summary.value='换一条消息';
 assert.deepEqual(conversationTarget(nodes,contact),{...target,token:second.row.element_token});
 const before=structuredClone(nodes);
 first.title.value=first.title.label='新名字';
 const latest=conversationTarget(nodes,contact);
 assert.equal(latest.status,'unique');
 assert.notDeepEqual(latest,{...target,token:second.row.element_token});
 const moved=structuredClone(before);
 for(const node of moved)(node.frame as {x:number}).x-=1650;
 const after=conversationTarget(moved,contact);
 assert.equal(after.status,'unique');
 assert.notDeepEqual(after,{...target,token:second.row.element_token});
});

test('另一种原生分栏清单可用独立时间列和标题组，姓名有空格时不按前缀匹配',()=>{
 const {nodes,main,list,first,second,right,title,add}=fixture();
 main.role=right.role='AXGroup';
 list.role='AXTable';
 first.row.role=second.row.role='AXRow';
 second.icon.hidden=true;
 const name='Mina Park';
 second.row.label=name+' 10:21 会议记录';
 second.title.label=second.title.value=name;
 title.role='AXHeading';title.label=title.value=name;
 add(title,'AXStaticText',386,56,92,21,{label:name,value:name});
 assert.equal(conversationTarget(nodes,'Mina').status,'missing');
 assert.equal(conversationTarget(nodes,name).status,'unique');
 assert.equal(conversationOpened(nodes,name),true);
 title.label=title.value='另一会话';
 assert.equal(conversationOpened(nodes,name),false);
});

test('列表重名不猜测，即使同名项隐藏、不可执行或缺令牌也拒绝自动打开',()=>{
 for(const patch of [{},{visible:false},{enabled:false},{actions:[]},{element_token:undefined}]){
  const {nodes,item}=fixture();
  Object.assign(item(contact,240,'周末见').row,patch);
  assert.deepEqual(conversationTarget(nodes,contact),{status:'ambiguous'});
  assert.equal(conversationOpened(nodes,contact),false);
 }
});

test('隐藏、越界、遮挡、不安全链接、缺少结构证据、伪造令牌均不能作为目标',()=>{
 const mutations:((f:ReturnType<typeof fixture>)=>void)[]=[
  f=>{f.window.hidden=true;},f=>{f.main.visible=false;},f=>{f.list.enabled=false;},
  f=>{f.second.title.value='同音字';},f=>{f.second.title.hidden=true;},
  f=>{f.second.row.label='不一致';},f=>{f.second.row.role='AXButton';},
  f=>{f.second.row.hidden=true;},f=>{f.second.row.enabled=false;},
  f=>{f.second.row.actions=['AXShowMenu'];},f=>{f.second.row.occluded=true;},
  f=>{f.second.row.url='https://example.org';},f=>{f.second.row.href='javascript:alert(1)';},
  f=>{f.second.row.description='mailto:user@example.org';},f=>{f.second.row.title='支付';},
  f=>{f.second.title.is_password=true;},f=>{f.second.row.element_token=undefined;},
  f=>{f.second.row.element_token='stale:'+f.second.row.element_index;},
  f=>{f.second.row.element_token='snapshot:999';},f=>{f.first.row.element_token=f.second.row.element_token;},
  f=>{f.second.summary.parent_index=f.main.element_index;},f=>{f.second.summary.label='不一致';},
  f=>{f.second.summary.visible=false;},f=>{f.second.icon.hidden=f.second.time.hidden=true;},
  f=>{f.second.title.frame=f.second.summary.frame;},f=>{f.second.row.frame=f.list.frame;},
  f=>{f.second.row.parent_index=f.second.row.element_index;},f=>{f.list.element_index=1;},
  f=>{f.add(f.main,'AXButton',220,174,70,40,{actions:['AXPress']});},
  f=>{f.add(undefined,'AXHelpTag',120,180,40,24);},
  f=>{f.add(f.main,'AXGroup',120,180,120,50);},
 ];
 for(const [i,mutate] of mutations.entries()){
  const scene=fixture();mutate(scene);
  assert.notEqual(conversationTarget(scene.nodes,contact).status,'unique','mutation '+i);
  assert.equal(conversationOpened(scene.nodes,contact),false,'mutation '+i);
 }
 for(const name of ['',' '+contact,'密码','https://example.org','验证码','身份\u200b证']){
  assert.deepEqual(conversationTarget(fixture().nodes,name),{status:'unavailable'});
 }
});

test('复核必须有另一个详情面板的顶部标题，列表选中、正文、搜索框与相邻会话不能替代',()=>{
 const f=fixture();
 assert.equal(conversationOpened(f.nodes,contact),true);
 assert.equal(conversationOpened(f.nodes,'明月'),false);
 f.first.row.selected=true;
 assert.equal(conversationOpened(f.nodes,contact),false);
 f.first.row.selected=false;
 f.second.row.selected=true;
 f.title.label=f.title.value='其他会话';
 f.add(f.right,'AXStaticText',381,166,80,18,{label:contact,value:contact});
 assert.equal(conversationOpened(f.nodes,contact),false);
 for(const mutation of [{hidden:true},{role:'AXTextField'},{parent_index:f.list.element_index},{value:'不符'},
  {frame:{x:370,y:380,w:100,h:20}},{actions:['AXPress']},{url:'https://example.org'}]){
  const {nodes,title}=fixture();Object.assign(title,mutation);
  assert.equal(conversationOpened(nodes,contact),false);
 }
 const {nodes,right}=fixture();
 right.hidden=true;
 assert.equal(conversationOpened(nodes,contact),false);
});

test('正文摘要可以引用操作词和网址，只豁免被动文本与行标签中完全一致的末尾',()=>{
 for(const body of ['请确认一下','已发送','我已经提交了','https://example.org/weekly']){
  const {nodes,second}=fixture();
  const before=conversationTarget(nodes,contact);
  assert.equal(before.status,'unique');
  second.row.label=contact+' 10:21 '+body;
  second.summary.label=second.summary.value=body;
  second.summary.actions=['AXShowMenu','AXScrollToVisible'];
  assert.deepEqual(conversationTarget(nodes,contact),before,body);
  second.row.description=second.row.label;
  assert.deepEqual(conversationTarget(nodes,contact),before,body);
  assert.equal(conversationOpened(nodes,contact),true,body);
  for(const [field,value] of [['url','https://example.org'],['href','https://example.org'],['description',body],
   ['title',body],['help',body],['label',contact+' 删除 '+body],['label',contact+' '+body+' 更多']] as const){
   const previous=second.row[field];
   second.row[field]=value;
   assert.equal(conversationTarget(nodes,contact).status,'unavailable',field);
   second.row[field]=previous;
  }
  for(const patch of [{label:'另一条'},{value:'另一条'},{actions:['AXPress']},{actions:['AXOpen']},
   {url:'https://example.org'},{href:'https://example.org'},{sensitive:true},{is_password:true},{hidden:true}]){
   const old={...second.summary};
   Object.assign(second.summary,patch);
   assert.equal(conversationTarget(nodes,contact).status,'unavailable',JSON.stringify(patch));
   nodes[second.summary.element_index as number]=second.summary=old;
  }
 }
});

test('右侧内容里的名单不能当会话选择器，无独立同级右栏也不允许派发',()=>{
 const {nodes,add,main,list,right,second}=fixture();
 const nested=add(right,'AXList',397,191,790,410);
 const row=add(nested,'AXLink',409,222,724,66,{actions:['AXPress'],enabled:true,selected:false,
  label:'秋白 09:21 资料',element_token:'snapshot:'+nodes.length});
 add(row,'AXImage',419,231,42,42);
 add(row,'AXStaticText',475,231,46,20,{label:'秋白',value:'秋白'});
 add(row,'AXStaticText',475,261,86,20,{label:'资料',value:'资料'});
 assert.equal(conversationTarget(nodes,'秋白').status,'missing');
 assert.equal(conversationTarget(nodes,contact).status,'unique');
 const prefix=nodes.slice(0,right.element_index as number);
 assert.notEqual(conversationTarget(prefix,contact).status,'unique');
 right.parent_index=list.element_index;
 assert.notEqual(conversationTarget(nodes,contact).status,'unique');
 right.parent_index=main.element_index;
 right.frame=second.row.frame;
 assert.notEqual(conversationTarget(nodes,contact).status,'unique');
});

test('标题按角色和位置核对，不能用辅助树中更早出现的正文姓名掩盖冲突',()=>{
 for(const role of ['AXHeading','AXStaticText']){
  const {nodes,add,right,title,second}=fixture();
  second.row.selected=true;
  title.frame={x:386,y:79,w:80,h:22};
  const other={label:'另一个会话',value:'另一个会话'};
  const heading=add(right,role,386,43,115,23,other);
  if(role==='AXHeading')add(heading,'AXStaticText',386,43,115,23,other);
  assert.equal(conversationOpened(nodes,contact),false,role);
 }
});


// Anonymous replay of a split view with a retained web document. No
// transcript, real contact, application identifier or driver token is used.
function flatFixture(retained=true){
 const scene=fixture();
 const {nodes,window,main,list,first,second,right,add}=scene;
 window.frame={x:0,y:0,w:1504,h:900};
 main.frame={x:0,y:31,w:1504,h:869};
 list.frame={x:72,y:111,w:304,h:789};
 right.frame={x:386,y:85,w:1118,h:815};
 for(const [item,y] of [[first,119],[second,441]] as const){
  item.row.frame={x:80,y,w:288,h:64};
  item.icon.frame={x:96,y:y+12,w:40,h:40};
  item.title.frame={x:144,y:y+15,w:27,h:16};
  item.time.frame={x:326,y:y+16,w:30,h:14};
  item.summary.frame={x:144,y:y+36,w:79,h:14};
 }
 nodes.splice(Number(right.element_index)+1);
 if(retained){
  add(right,'AXStaticText',398,99,68,22,{label:'明月',value:'明月'});
  add(right,'AXLink',395,106,86,21,{label:contact,actions:['AXPress']});
  add(right,'AXButton',672,152,72,34,{actions:['AXPress']});
 }
 const header=add(main,'AXStaticText',402,106,34,21,{label:contact,value:contact});
 const tools=[1384,1424,1464].map(x=>add(main,'AXLink',x,105,24,24,{actions:['AXPress']}));
 const history=add(main,'AXGroup',386,149,1118,551,{actions:['AXPress','AXShowMenu','AXScrollToVisible'],
  enabled:true,element_token:'snapshot:'+nodes.length});
 add(history,'AXStaticText',410,174,38,21,{label:contact,value:contact});
 add(main,'AXList',386,701,1118,46);
 const editor=add(main,'AXTextArea',386,747,1118,109);
 add(main,'AXButton',1392,863,96,30,{actions:['AXPress']});
 return {...scene,header,history,tools,editor};
}

test('会话正文命中敏感词时只保留标题核对所需的位置，不授予点击能力，不影响全屏保护',async()=>{
 const {nodes,history,header,editor}=flatFixture();
 const ref={pid:12,window:52},message='请保护验证码';
 const read=async()=>({pid:ref.pid,window_id:ref.window,window_title:'收件箱',truncated:false,tree_format:'elements',
  snapshot_id:'snapshot',elements_complete:false,elements:nodes,total_element_count:nodes.length,
  element_count:nodes.length,returned_element_count:nodes.length});
 const safe=await conversationEvidence(ref,read,contact);
 assert.equal(safe.target?.status,'unique');
 assert.equal(safe.receiptOnly,false);
 history.label=history.description=message;
 const row=nodes.find(n=>n.parent_index===history.element_index)!;
 row.label=row.value=message;
 await assert.rejects(readAssistTree(ref,read),/assist_capture_sensitive/);
 const result=await conversationEvidence(ref,read,contact);
 assert.equal(result.receiptOnly,true);
 assert.equal(result.target,undefined);
 assert.equal(result.opened,false);
 assert.deepEqual(result.candidate,header.frame);
 assert.doesNotMatch(JSON.stringify(result),/验证码|snapshot:\d+|乐闻/);
 await assert.rejects(conversationEvidence(ref,read,'另一位'),/assist_capture_sensitive/);
 editor.value=message;
 await assert.rejects(conversationEvidence(ref,read,contact),/assist_capture_sensitive/);
 delete editor.value;
 editor.is_password=true;
 await assert.rejects(conversationEvidence(ref,read,contact),/assist_capture/);
});

test('平铺会话标题与旧网页重叠时需独立命中，旧标题或链接不能证明打开成功',()=>{
 const {nodes,header,second}=flatFixture();
 const box={x:402,y:106,w:34,h:21};
 const target=conversationTarget(nodes,contact);
 assert.equal(target.status,'unique');
 if(target.status==='unique')assert.equal(target.token,second.row.element_token);
 assert.deepEqual(conversationTitle(nodes,contact),box);
 assert.equal(conversationOpened(nodes,contact),false);
 assert.equal(conversationOpened(nodes,contact,{x:398,y:99,w:68,h:22}),false);
 assert.equal(conversationOpened(nodes,contact,{...box,y:box.y+1}),false);
 assert.equal(conversationOpened(nodes,contact,box),true);
 assert.equal(conversationTarget(nodes,'明月').status,'unique');
 assert.equal(conversationTitle(nodes,'明月'),undefined);
 assert.equal(conversationOpened(nodes,'明月'),false);
 header.label=header.value='新标题';
 assert.equal(conversationOpened(nodes,contact,box),false);
 assert.equal(conversationTitle(nodes,contact),undefined);
});

test('平铺标题与正文和编辑区分离，整体缩放、移至副屏及无旧内容时仍可核对',()=>{
 const {nodes,tools}=flatFixture(false);
 tools[0]!.hidden=tools[1]!.hidden=true;
 for(const n of nodes){
  const {x,y,w,h}=n.frame as {x:number;y:number;w:number;h:number};
  n.frame={x:x*1.25-2000,y:y*1.25+20,w:w*1.25,h:h*1.25};
 }
 assert.deepEqual(conversationTitle(nodes,contact),{x:-1497.5,y:152.5,w:42.5,h:26.25});
 assert.equal(conversationOpened(nodes,contact),true);
 assert.equal(conversationOpened(nodes,contact,{x:402,y:106,w:34,h:21}),false);
});

test('平铺复核拒绝混淆正文、标题冲突、遮挡和不完整或跨栏的内容布局，即便给出旧命中框',()=>{
 const mutations:((s:ReturnType<typeof flatFixture>)=>void)[]=[
  s=>{s.header.parent_index=s.history.element_index;},
  s=>{s.header.frame={x:402,y:152,w:34,h:21};},
  s=>{s.header.value='另一个人';},
  s=>{s.header.actions=['AXPress'];},
  s=>{s.header.hidden=true;},
  s=>{s.history.frame={x:386,y:123,w:1118,h:580};},
  s=>{s.history.hidden=true;},
  s=>{s.editor.frame={x:386,y:650,w:1118,h:109};},
  s=>{s.editor.frame={x:72,y:747,w:304,h:109};},
  s=>{s.editor.hidden=true;},
  s=>{s.editor.is_password=true;},
  s=>{s.editor.parent_index=s.right.element_index;},
  s=>{for(const tool of s.tools)tool.hidden=true;},
  s=>{s.add(s.main,'AXStaticText',560,106,94,21,{label:'另一会话',value:'另一会话'});},
  s=>{s.add(s.main,'AXButton',405,108,20,20);},
  s=>{s.add(s.main,'AXHelpTag',402,106,40,24);},
  s=>{s.first.row.selected=true;},
 ];
 for(const [i,mutate] of mutations.entries()){
  const scene=flatFixture();mutate(scene);
  assert.equal(conversationTitle(scene.nodes,contact),undefined,'mutation '+i);
  assert.equal(conversationOpened(scene.nodes,contact,{x:402,y:106,w:34,h:21}),false,'mutation '+i);
 }
});

function draftFixture(){
 const f=flatFixture(),send=f.nodes.at(-1)!;
 for(const node of [f.editor,send])Object.assign(node,{actions:['AXPress','AXShowMenu','AXScrollToVisible'],
  enabled:true,in_web_content:true,element_token:'snapshot:'+node.element_index});
 send.title=send.label='发送';
 return {...f,send};
}

test('当前会话只给出精确标题、编辑区及其令牌，发送按钮只提供屏幕坐标',()=>{
 const {nodes,editor,send,header,history,add}=draftFixture();
 const expected={name:contact,title:header.frame,editor:editor.frame,token:editor.element_token,send:send.frame};
 assert.deepEqual(conversationComposer(nodes),expected);
 assert.deepEqual(conversationComposer(nodes,contact),expected);
 for(const wrong of ['','乐',contact+' ','明月'])assert.equal(conversationComposer(nodes,wrong),undefined);
 // Neither the body nor the current draft supplies identity or authority.
 history.label='确认收到';
 editor.value='https://example.org/meeting';
 const paragraph=add(editor,'AXGroup',395,750,1080,25);
 add(paragraph,'AXStaticText',398,752,110,20,{label:editor.value,value:editor.value});
 assert.deepEqual(conversationComposer(nodes,contact),expected);
 send.enabled=false;send.actions=[];
 assert.deepEqual(conversationComposer(nodes),{name:contact,title:header.frame,editor:editor.frame,token:editor.element_token});
});

test('当前编辑区识别无需左侧列表、残留文档或标题按钮，适配副屏与不同缩放',()=>{
 const {nodes,main,header,editor,send}=draftFixture();
 const band=nodes.filter(n=>n===header||Number(n.element_index)>Number(header.element_index)&&n.role!=='AXLink');
 const active=[nodes[0]!,main,...band];
 const ids=new Map(active.map((n,i)=>[n.element_index,i]));
 for(const [i,node] of active.entries()){
  node.element_index=i;
  if(node.element_token)node.element_token='new:'+i;
  node.parent_index=ids.get(node.parent_index);
  const {x,y,w,h}=node.frame as {x:number;y:number;w:number;h:number};
  node.frame={x:x*0.75-1800,y:y*0.75-20,w:w*0.75,h:h*0.75};
 }
 header.label=header.value='Ari Lo';
 send.title=send.label='Send';
 assert.deepEqual(conversationComposer(active,'Ari Lo'),{name:'Ari Lo',title:header.frame,editor:editor.frame,
  token:editor.element_token,send:send.frame});
});

test('不把敏感、只读、搜索、受遮挡或缺少单次凭据的编辑器当成可写会话',()=>{
 for(const patch of [{enabled:false},{hidden:true},{editable:false},{read_only:true},{focusable:false},
  {actions:['AXShowMenu']},{sensitive:true},{is_password:true},{secure:true},{title:'验证码'},{label:'支付'},
  {is_editable:false},{is_read_only:true},{value_description:'银行卡'},{placeholder:'Search'},
  {url:'https://example.org'},{subrole:'AXSearchField'},{element_token:undefined},
  {element_token:'snapshot:999'}]){
  const f=draftFixture();
  Object.assign(f.editor,patch);
  assert.equal(conversationComposer(f.nodes),undefined,JSON.stringify(patch));
 }
 const mutations:((s:ReturnType<typeof draftFixture>)=>void)[]=[
  s=>{s.editor.element_token='stale:'+s.editor.element_index;},
  s=>{s.history.element_token=s.editor.element_token;},
  s=>{s.header.label=s.header.value='验证码';},
  s=>{s.header.value='另一人';},
  s=>{s.header.hidden=true;},
  s=>{s.header.parent_index=s.history.element_index;},
  s=>{s.history.role='AXList';},
  s=>{s.history.hidden=true;},
  s=>{s.history.frame={x:386,y:149,w:1118,h:608};},
  s=>{s.editor.parent_index=s.right.element_index;},
  s=>{s.editor.frame={x:72,y:747,w:304,h:109};},
  s=>{s.send.parent_index=s.right.element_index;},
  s=>{s.send.title='删除';},
  s=>{s.send.hidden=true;},
  s=>{s.send.url='https://example.org';},
  s=>{s.send.frame={x:410,y:863,w:96,h:30};},
  s=>{s.add(s.main,'AXTextArea',386,747,1118,109);},
  s=>{s.add(s.main,'AXStaticText',602,106,64,21,{label:'另一人',value:'另一人'});},
  s=>{s.add(s.main,'AXButton',1160,863,96,30,{label:'发送',actions:['AXPress']});},
  s=>{s.add(s.main,'AXHelpTag',400,756,100,20);},
  s=>{s.add(s.main,'AXHelpTag',1400,866,36,20);},
  s=>{s.add(s.editor,'AXLink',400,750,64,21,{actions:['AXPress']});},
 ];
 for(const [i,mutate] of mutations.entries()){
  const f=draftFixture();mutate(f);
  assert.equal(conversationComposer(f.nodes,contact),undefined,'mutation '+i);
 }
});

test('有两个可写会话时，即使只指定其中一个姓名也不猜测活动窗格',()=>{
 const {nodes,main,window,add}=draftFixture();
 (window.frame as {w:number}).w=(main.frame as {w:number}).w=2700;
 const title=add(main,'AXStaticText',1550,106,44,21,{label:'晓朗',value:'晓朗'});
 add(main,'AXGroup',1530,149,1118,551);
 add(main,'AXTextArea',1530,747,1118,109,{enabled:true,actions:['AXPress'],element_token:'snapshot:'+nodes.length});
 add(main,'AXButton',2536,863,96,30,{enabled:true,label:'发送',actions:['AXPress']});
 assert.equal(conversationComposer(nodes),undefined);
 assert.equal(conversationComposer(nodes,contact),undefined);
 assert.equal(conversationComposer(nodes,'晓朗'),undefined);
 title.label=title.value=contact;
 assert.equal(conversationComposer(nodes,contact),undefined);
});

function statusFixture(){
 const f=draftFixture();
 f.header.frame={x:402,y:97,w:51,h:22};
 const icon=f.add(f.main,'AXImage',402,120,18,19,{actions:['AXShowMenu','AXScrollToVisible']});
 const status=f.add(f.main,'AXStaticText',425,122,147,14,{label:'明月',value:'明月'});
 return {...f,icon,status};
}

test('状态行必须由独立小图标和小字组成，即使它匹配列表中的另一个人也只核对主标题',()=>{
 const {nodes,header,status,editor,send}=statusFixture();
 const hit={x:402,y:97,w:51,h:22};
 assert.deepEqual(conversationTitle(nodes,contact),hit);
 assert.equal(conversationOpened(nodes,contact,hit),true);
 assert.deepEqual(conversationComposer(nodes),{name:contact,title:hit,editor:editor.frame,token:editor.element_token,send:send.frame});
 assert.equal(conversationComposer(nodes,'明月'),undefined);
 assert.equal(conversationTitle(nodes,'明月'),undefined);
 assert.equal(conversationOpened(nodes,'明月',{x:425,y:122,w:147,h:14}),false);
 // AX order may differ from visual order.
 const before={...header};
 Object.assign(header,status,{element_index:before.element_index});
 Object.assign(status,before,{element_index:status.element_index});
 assert.deepEqual(conversationComposer(nodes,contact)?.title,hit);
 assert.deepEqual(conversationTitle(nodes,contact),hit);
});

test('多行同级标题、遮挡、错误位置、交互控件以及缺失主标题均不能混作状态行',()=>{
 const mutations:((f:ReturnType<typeof statusFixture>)=>void)[]=[
  f=>{f.header.hidden=true;},f=>{f.icon.hidden=true;},f=>{f.icon.parent_index=f.history.element_index;},
  f=>{f.icon.actions=['AXPress'];},f=>{f.icon.url='https://example.org';},f=>{f.status.actions=['AXPress'];},
  f=>{f.status.value='其他';},f=>{f.status.role='AXHeading';},f=>{f.status.frame={x:425,y:122,w:147,h:22};},
  f=>{f.status.frame={x:425,y:118,w:147,h:14};},f=>{f.status.frame={x:417,y:122,w:147,h:14};},
  f=>{f.icon.frame={x:402,y:117,w:18,h:19};},f=>{f.icon.frame={x:401,y:120,w:8,h:19};},
  f=>{f.add(f.main,'AXButton',443,125,18,12);},f=>{f.add(f.main,'AXImage',403,120,18,19);},
  f=>{f.add(f.main,'AXStaticText',589,122,75,14,{label:'另一行',value:'另一行'});},
 ];
 for(const [i,mutate] of mutations.entries()){
  const f=statusFixture();mutate(f);
  assert.equal(conversationComposer(f.nodes),undefined,'mutation '+i);
  assert.equal(conversationTitle(f.nodes,contact),undefined,'mutation '+i);
  assert.equal(conversationTitle(f.nodes,'明月'),undefined,'mutation '+i);
 }
});

test('写入后只有精确回显的正文可与编辑器标签区分，原有敏感控件仍拦截',()=>{
 const {nodes,editor}=statusFixture();
 const text='这是通知发送流程演示。';
 editor.value=editor.label=text;
 assert.equal(conversationComposer(nodes,contact),undefined);
 assert.equal(conversationComposer(nodes,contact,'别的内容'),undefined);
 assert.ok(conversationComposer(nodes,contact,text)?.send);
 editor.value='另一个草稿';
 assert.equal(conversationComposer(nodes,contact,text),undefined);
 editor.value=text;
 editor.placeholder='密码';
 assert.equal(conversationComposer(nodes,contact,text),undefined);
});

function namedChoices(){
 const f=draftFixture();
 const {nodes,add,list,first,second}=f;
 // The AX traversal order deliberately differs from the visual order.
 first.title.label=first.title.value=contact;
 first.row.label=contact+' 10:21 '+first.summary.label;
 for(const [entry,y] of [[first,441],[second,170]] as const){
  const dy=y-(entry.row.frame as {y:number}).y;
  for(const node of Object.values(entry))(node.frame as {y:number}).y+=dy;
 }
 const group=(value:string,y:number)=>add(list,'AXStaticText',80,y,92,20,{label:value,value});
 const upper=group('同事',126),lower=group('外部好友',399);
 const ref={pid:12,window:52,stamp:'instance',bundle:'example.chat',frontTitle:'收件箱',x:0,y:0,width:1504,height:900};
 let snapshot='snapshot';
 const read=async()=>({pid:ref.pid,window_id:ref.window,window_title:ref.frontTitle,truncated:false,tree_format:'elements',
  snapshot_id:snapshot,elements_complete:true,elements:nodes,total_element_count:nodes.length,
  element_count:nodes.length,returned_element_count:nodes.length});
 const rotate=()=>{
  snapshot+='x';
  for(const n of nodes)if(n.element_token)n.element_token=snapshot+':'+n.element_index;
  return snapshot;
 };
 return {...f,upper,lower,ref,read,rotate};
}

test('同名候选按屏幕顺序编号，仅返回分组和相对位置，确认时取新令牌并分别验证选中行与标题',async()=>{
 const {nodes,ref,read,rotate,first,second,editor,header}=namedChoices();
 const initial=await conversationEvidence(ref,read,contact);
 assert.equal(initial.target?.status,'ambiguous');
 assert.equal(initial.candidate,undefined);
 const offer=initial.offer!;
 assert.equal(offer.status,'choose');
 assert.deepEqual(offer.options.map(o=>[o.number,o.group,o.box.y]),[[1,'同事',170/900],[2,'外部好友',441/900]]);
 assert.doesNotMatch(JSON.stringify(offer),/乐闻|下午|snapshot|10:21|收件箱|example/u);
 assert.equal(conversationComposer(nodes,contact),undefined);
 const partial=structuredClone(nodes);
 partial.find(n=>n.role==='AXList')!.parent_index=0;
 assert.equal(conversationComposer(partial,contact),undefined);
 const choice={number:1,key:offer.key};
 const binding={choice,ref,snapshot:rotate()};
 const target=await conversationEvidence(ref,read,contact,choice);
 assert.equal(target.target?.status,'unique');
 if(target.target?.status==='unique')assert.equal(target.target.token,second.row.element_token);
 assert.equal(target.candidate,undefined);
 assert.equal(conversationComposer(nodes,contact,undefined,binding),undefined);
 first.row.selected=true;
 assert.equal(conversationComposer(nodes,contact,undefined,binding),undefined);
 second.row.selected=true;
 assert.equal(conversationComposer(nodes,contact,undefined,binding),undefined);
 first.row.selected=false;
 binding.snapshot=rotate();
 assert.deepEqual((await conversationEvidence(ref,read,contact,choice)).candidate,header.frame);
 assert.equal(conversationComposer(nodes,contact,undefined,binding)?.token,editor.element_token);
 assert.equal(conversationComposer(nodes,contact,undefined,{...binding,choice:{...choice,number:2}}),undefined);
 header.label=header.value='另一会话';
 assert.equal(conversationComposer(nodes,contact,undefined,binding),undefined);
});

test('同名编号在窗口、列表、分组、滚动、可见性或身份变化后失效，即使只剩唯一同名项也不降级',async()=>{
 const changes:((f:ReturnType<typeof namedChoices>)=>void)[]=[
  f=>{f.ref.stamp='restarted';},f=>{f.ref.window++;},f=>{f.ref.pid++;},
  f=>{f.ref.frontTitle='新窗口';},f=>{f.ref.x++;},
  f=>{f.upper.label=f.upper.value='联系人';},
  f=>{f.first.title.label=f.first.title.value='有人离开';},
  f=>{f.first.row.hidden=true;},f=>{f.second.row.identifier='another';},
  f=>{f.second.row.element_token='wrong:'+f.second.row.element_index;},
  f=>{(f.first.row.frame as {y:number}).y--;},
  f=>{f.add(f.list,'AXRow',80,680,280,64);},
  f=>{f.add(f.main,'AXButton',90,180,20,20);},
 ];
 for(const [i,change] of changes.entries()){
  const f=namedChoices();
  const choice={key:(await conversationEvidence(f.ref,f.read,contact)).offer!.key,number:1};
  f.second.row.selected=true;
  const snapshot=f.rotate();
  change(f);
  await assert.rejects(conversationEvidence(f.ref,f.read,contact,choice),/assist_changed/,'changed '+i);
  assert.equal(conversationComposer(f.nodes,contact,undefined,{ref:f.ref,snapshot,choice}),undefined,'changed '+i);
 }
});

test('无可信分组时要求不同的稳定行标识，禁止预览文本充当身份，拒绝旧序号和伪造序号',async()=>{
 const {ref,read,first,second,upper,lower,rotate}=namedChoices();
 upper.label=upper.value='自定义客户名称';lower.label=lower.value='私有内容';
 assert.equal((await conversationEvidence(ref,read,contact)).offer,undefined);
 first.row.identifier=second.row.identifier='same';
 assert.equal((await conversationEvidence(ref,read,contact)).offer,undefined);
 first.row.identifier='person-a';second.row.identifier='person-b';
 const offer=(await conversationEvidence(ref,read,contact)).offer!;
 assert.equal(offer.options.length,2);
 assert.doesNotMatch(JSON.stringify(offer),/自定义|私有|person-|group/u);
 for(const number of [0,-1,0.5,3,NaN])await assert.rejects(conversationEvidence(ref,read,contact,{key:offer.key,number}),/assist_changed/);
 rotate();
 first.row.identifier='person-b';second.row.identifier='person-a';
 await assert.rejects(conversationEvidence(ref,read,contact,{key:offer.key,number:1}),/assist_changed/);
});

test('预读唯一会话只有独立行身份和可核对选中状态时可跨停顿绑定，写后回读继续核对同一对象',async()=>{
 const {nodes,ref,read,rotate,first,second,editor,header}=namedChoices();
 first.title.label=first.title.value='其他人';
 first.row.label='其他人 10:21 '+first.summary.label;
 const preview=()=>conversationEvidence(ref,read,contact,undefined,true);
 const bare=await preview();
 assert.equal(bare.target?.status,'unique');
 assert.equal(bare.bound,undefined);
 first.row.identifier=second.row.identifier='generic-row';
 assert.equal((await preview()).bound,undefined);
 second.row.identifier='contact-a';
 delete second.row.selected;
 assert.equal((await preview()).bound,undefined);
 second.row.selected=false;
 assert.equal((await conversationEvidence(ref,read,contact)).bound,undefined);
 const choice=(await preview()).bound!;
 assert.equal(choice.number,1);
 assert.match(choice.key,/^[0-9a-f]{64}$/u);
 const binding={choice,ref,snapshot:rotate()};
 const before=await conversationEvidence(ref,read,contact,choice);
 assert.equal(before.target?.status,'unique');
 assert.equal(before.candidate,undefined);
 assert.equal(conversationComposer(nodes,contact,undefined,binding),undefined);
 second.row.selected=true;
 binding.snapshot=rotate();
 assert.deepEqual((await conversationEvidence(ref,read,contact,choice)).candidate,header.frame);
 assert.deepEqual((await preview()).bound,choice);
 assert.equal(conversationComposer(nodes,contact,undefined,binding)?.token,editor.element_token);
 const body='改到明天下午';
 editor.label=editor.value=body;
 binding.snapshot=rotate();
 assert.equal(conversationComposer(nodes,contact,body,binding)?.token,editor.element_token);
 second.row.identifier='contact-b';
 await assert.rejects(conversationEvidence(ref,read,contact,choice),/assist_changed/);
 assert.equal(conversationComposer(nodes,contact,body,binding),undefined);
 second.row.identifier='contact-a';
 first.title.label=first.title.value=contact;
 first.row.label=contact+' 10:21 '+first.summary.label;
 await assert.rejects(conversationEvidence(ref,read,contact,choice),/assist_changed/);
 assert.equal(conversationComposer(nodes,contact,body,binding),undefined);
});

test('分段侧栏从群聊进入其他会话，紧邻人数仅用于辨认布局，不授权写入',()=>{
 const {main,nodes,list,add,header,history}=flatFixture();
 list.frame={x:72,y:435,w:304,h:465};
 history.frame={x:386,y:149,w:1118,h:490};
 header.label=header.value='测试小组';
 const count=add(main,'AXStaticText',440,107,32,19,{label:'(12)',value:'(12)'});
 assert.equal(conversationTarget(nodes,contact).status,'unique');
 assert.equal(conversationComposer(nodes),undefined);
 count.label=count.value='别的标题';
 assert.notEqual(conversationTarget(nodes,contact).status,'unique');
 count.label=count.value='(12)';count.actions=['AXPress'];
 assert.notEqual(conversationTarget(nodes,contact).status,'unique');
});

function clippedHistory(){
 const f=draftFixture();
 const {nodes,history,header,editor,add}=f;
 header.label=header.value='交流小组';
 const line=nodes.find(n=>n.parent_index===history.element_index)!;
 const caption={label:'请保护验证码',value:'请保护验证码',actions:['AXShowMenu','AXScrollToVisible']};
 Object.assign(line,caption,{frame:{x:404,y:149,w:80,h:1}});
 const peer=add(history,'AXStaticText',404,149,95,1,caption);
 const end=add(history,'AXStaticText',404,699,95,1,caption);
 const visible=add(history,'AXStaticText',404,260,95,16,caption);
 delete editor.value;
 return {...f,line,peer,end,visible};
}

test('离开上一会话的侧栏定位只标记历史框边缘的裁切残行，正文和编辑器仍受保护',()=>{
 const {nodes,history,header,editor,line,peer,end,visible,second}=clippedHistory();
 const result=recipientSidebar(nodes,contact)!;
 assert.deepEqual(result.indices,new Set([line,peer,end].map(n=>n.element_index)));
 assert.equal(result.indices.has(history.element_index as number),false);
 assert.equal(result.indices.has(visible.element_index as number),false);
 assert.deepEqual(result.origin,{name:header.label,box:header.frame,editor:editor.frame});
 assert.match(result.key,/^[a-f0-9]{64}$/u);
 assert.doesNotMatch(JSON.stringify(result),/验证码|snapshot|乐闻/u);
 editor.value='';
 assert.equal(recipientSidebar(nodes,contact)?.key,result.key);
 const changed=structuredClone(nodes);
 const other=changed[header.element_index as number]!;
 other.label=other.value='另外一组';
 assert.notEqual(recipientSidebar(changed,contact)?.key,result.key);
 second.row.identifier='another';
 assert.notEqual(recipientSidebar(nodes,contact)?.key,result.key);
});

test('不允许以裁切为由忽略链接、主动控件、可见文本、错位内容、拟写入的会话或非空草稿',()=>{
 const changes:((s:ReturnType<typeof clippedHistory>)=>void)[]=[
  s=>{s.header.label=s.header.value=contact;},s=>{s.second.row.selected=true;},
  s=>{s.editor.value='已有草稿';},s=>{s.editor.enabled=false;},s=>{s.editor.is_password=true;},
  s=>{s.history.hidden=true;},s=>{s.history.url='https://example.com';},
  s=>{s.add(s.main,'AXButton',405,149,30,22);},s=>{s.add(s.main,'AXButton',85,445,20,20);},
  s=>{s.add(s.main,'AXButton',405,780,20,20);},s=>{s.add(s.main,'AXButton',410,110,18,18);},
 ];
 for(const [i,change] of changes.entries()){
  const f=clippedHistory();
  change(f);
  assert.equal(recipientSidebar(f.nodes,contact),undefined,'layout '+i);
 }
 for(const patch of [{role:'AXButton'},{actions:['AXPress']},{actions:['AXShowMenu','AXPress']},
    {url:'https://example.org'},{editable:true},{value:'与标签不符'},{frame:{x:404,y:149,w:80,h:2}},
    {frame:{x:404,y:151,w:80,h:1}},{frame:{x:403,y:149,w:1200,h:1}}]){
  const f=clippedHistory();
  for(const row of [f.line,f.end,f.peer])Object.assign(row,patch);
  assert.equal(recipientSidebar(f.nodes,contact),undefined,JSON.stringify(patch));
 }
});

test('侧栏证据仅允许另一会话裁切残行，不降低原敏感历史回执限制，不返回历史文字和编辑器令牌',async()=>{
 const {nodes,history,visible,second,header,editor,line}=clippedHistory();
 const ref={pid:12,window:52,frontTitle:'收件箱'};
 const raw={pid:ref.pid,window_id:ref.window,window_title:ref.frontTitle,truncated:false,tree_format:'elements',
  snapshot_id:'snapshot',elements_complete:false,elements:nodes,total_element_count:nodes.length,
  element_count:nodes.length,returned_element_count:nodes.length};
 const read=()=>recipientSidebarEvidence(ref,raw,contact);
 // The extra visible line contains the same sensitive phrase as the clipped ones.
 await assert.rejects(read(),/assist_capture_sensitive/);
 visible.value=visible.label='周末见';
 const proof=await read();
 assert.equal(proof.target.token,second.row.element_token);
 assert.equal(proof.origin.name,header.label);
 assert.deepEqual(proof.origin.editor,editor.frame);
 assert.doesNotMatch(JSON.stringify(proof),/验证码|周末见|乐闻/u);
 assert.ok(!JSON.stringify(proof).includes(String(editor.element_token)));
 assert.equal(line.value,'请保护验证码');
 line.value=line.label='受保护的验证码及链接 https://example.org/info';
 assert.equal((await read()).target.status,'unique');
 line.url='https://example.org/info';
 await assert.rejects(read(),/assist_capture_sensitive/);
 delete line.url;
 await assert.rejects(readAssistTree(ref,async()=>raw),/assist_capture_sensitive/);
 await assert.rejects(conversationEvidence(ref,async()=>raw,contact),/assist_capture_sensitive/);
 for(const n of [editor,history,header,second.row,line]){
  n.help='验证码';
  await assert.rejects(read(),/assist_capture_sensitive/);
  delete n.help;
 }
 await assert.rejects(recipientSidebarEvidence(ref,{...raw,observations:[{label:'验证码'}]},contact),/assist_capture_sensitive/);
 await assert.rejects(recipientSidebarEvidence(ref,{...raw,truncated:true},contact),/assist_capture/);
 await assert.rejects(recipientSidebarEvidence(ref,{...raw,snapshot_id:'changed'},contact),/assist_capture/);
});

test('同一历史边缘的链接不遮挡重叠残行，但链接本身和下属文字始终受检查',async()=>{
 const {nodes,history,visible,main,add}=clippedHistory();
 visible.value=visible.label='周末见';
 const link=add(history,'AXLink',404,149,110,1,{label:'联系',actions:['AXPress']});
 const child=add(link,'AXStaticText',500,149,14,1,{label:'详情',value:'详情'});
 const ref={pid:12,window:52,frontTitle:'收件箱'};
 const read=()=>recipientSidebarEvidence(ref,{pid:ref.pid,window_id:ref.window,window_title:ref.frontTitle,
  truncated:false,tree_format:'elements',snapshot_id:'snapshot',elements_complete:false,elements:nodes,
  total_element_count:nodes.length,element_count:nodes.length,returned_element_count:nodes.length},contact);
 const result=recipientSidebar(nodes,contact)!;
 assert.equal(result.indices.has(link.element_index as number),false);
 assert.equal(result.indices.has(child.element_index as number),false);
 assert.equal((await read()).target.status,'unique');
 for(const n of [link,child]){
  n.help='验证码';
  await assert.rejects(read(),/assist_capture_sensitive/);
  delete n.help;
 }
 child.frame={x:422,y:149,w:14,h:1};
 assert.equal(recipientSidebar(nodes,contact)?.indices.has(child.element_index as number),false);
 child.label=child.value='验证码';
 await assert.rejects(read(),/assist_capture_sensitive/);
 child.label=child.value='详情';
 child.frame={x:422,y:149,w:14,h:2};
 assert.equal(recipientSidebar(nodes,contact),undefined);
 child.frame={x:500,y:149,w:14,h:1};
 link.parent_index=main.element_index;
 assert.equal(recipientSidebar(nodes,contact),undefined);
 link.parent_index=history.element_index;
 link.frame={x:404,y:149,w:110,h:2};
 assert.equal(recipientSidebar(nodes,contact),undefined);
});

function recipientFixture(){
 const f=draftFixture(),name='晴川';
 const {main,nodes,list,right,add}=f;
 const ref={pid:10,window:20,bundle:'org.example',stamp:'first',frontTitle:'会话',x:0,y:0,width:1504,height:900};
 main.frame={x:0,y:0,w:ref.width,h:ref.height};
 const props={subrole:'AXSearchField',placeholder:'搜索',enabled:true,actions:['AXPress','AXScrollToVisible','AXShowMenu']};
 const search=add(main,'AXTextField',574,8,356,36,{...props,element_token:'snapshot:'+nodes.length});
 add(right,'AXTextField',486,333,292,35,{...props,element_token:'snapshot:'+nodes.length});
 const item=(group:string,y:number,id:string)=>{
  const heading=add(list,'AXStaticText',83,y,80,17,{label:group,value:group});
  const row=add(list,'AXRow',80,y+21,280,46,{label:name,element_token:'snapshot:'+nodes.length,actions:['AXPress'],
    identifier:id,enabled:true});
  const title=add(row,'AXStaticText',100,y+25,49,22,{value:name,label:name});
  return {row,title,heading};
 };
 let n=0;
 const scan=()=>{
  const snapshot='new'+(++n);
  for(const item of nodes)if(item.element_token)item.element_token=snapshot+':'+item.element_index;
  return {pid:ref.pid,window_id:ref.window,window_title:ref.frontTitle,truncated:false,tree_format:'elements',
   snapshot_id:snapshot,elements_complete:true,elements:nodes,total_element_count:nodes.length,
   element_count:nodes.length,returned_element_count:nodes.length};
 };
 return {...f,ref,name,search,props,item,scan};
}

test('连续搜索只复用相同文本块的检查，令牌、控件角色、覆层与敏感变更逐次重验',async()=>{
 const f=recipientFixture();
 const scans:number[]=[];
 class CountedText extends AssistTreeText{
  override check(nodes:Node[]){
   const count=super.check(nodes);
   scans.push(count);
   return count;
  }
 }
 const text=new CountedText();
 const read=(extra:Node={})=>recipientSearchEvidence(f.ref,{...f.scan(),...extra},f.name,text);
 const first=await read(),next=await read();
 assert.notEqual(first.token,next.token);
 assert.notEqual(first.snapshot,next.snapshot);
 assert.ok(scans[0]!>0);
 assert.equal(scans[1],0);
 await assert.rejects(read({observations:[{role:'AXSheet'}]}));
 await assert.rejects(read({observations:[{role:'AXTextField',is_password:true}]}));
 await assert.rejects(read({observations:[{help:'验 证 码'}]}),/assist_capture_sensitive/);
 await assert.rejects(read({window_id:f.ref.window+1}));
 const restored=await read();
 assert.notEqual(restored.token,next.token);
 assert.equal(restored.key,next.key);
});

test('会话原生标题与新树并行核对，首次等待定位，切窗、位移、拒绝和取消不能继承旧位置',async()=>{
 const site={name:'示例会话',title:{x:1,y:2,w:120,h:24},editor:{x:12,y:300,w:300,h:100}};
 const ctrl=new AbortController(),events:string[]=[];
 const tree=async()=>{events.push('tree');await Promise.resolve();events.push('ready');return {site,token:'new'};};
 const verify=async()=>{events.push('title');return true;};
 assert.equal((await checkedConversationSite(undefined,ctrl.signal,tree,verify))?.token,'new');
 assert.deepEqual(events.splice(0),['tree','ready','title']);
 assert.equal((await checkedConversationSite(site,ctrl.signal,tree,verify))?.token,'new');
 assert.deepEqual(events.splice(0),['tree','title','ready']);
 for(const drift of [{name:'另一会话'},{editor:{...site.editor,x:13}},{title:{...site.title,w:119}}])
  await assert.rejects(checkedConversationSite({...site,...drift},ctrl.signal,tree,verify),/assist_changed/);
 await assert.rejects(checkedConversationSite(site,ctrl.signal,tree,async()=>false),/assist_changed/);
 await assert.rejects(checkedConversationSite(site,ctrl.signal,async()=>undefined,async()=>false),/assist_changed/);
 await assert.rejects(checkedConversationSite(site,ctrl.signal,tree,async()=>{throw Error('assist_permission');}),/assist_permission/);
 events.length=0;
 await assert.rejects(checkedConversationSite(site,ctrl.signal,async()=>{throw Error('assist_capture_sensitive');},async()=>{
  await new Promise(resolve=>setImmediate(resolve));events.push('drained');return true;
 }),/assist_capture_sensitive/);
 assert.deepEqual(events.splice(0),['drained']);
 await assert.rejects(checkedConversationSite(site,ctrl.signal,tree,async()=>{ctrl.abort();return true;}),/assist_cancelled/);
 events.length=0;
 await assert.rejects(checkedConversationSite(site,ctrl.signal,tree,verify),/assist_cancelled/);
 assert.deepEqual(events,[]);
});

test('写入后的完整观察必须是本次单一派发产生的新快照，旧树、投影和其他会话不能替代读回',async()=>{
 const f=recipientFixture();
 const raw={...f.scan(),window_bounds:{...f.ref}};
 const packet={ok:true,tool:'get_window_state',state:raw};
 const ack={ok:true,executed:1,total:1,observation:packet};
 assert.equal(completeConversationTree(raw,f.ref),raw.snapshot_id);
 const observed=conversationObservation(ack,f.ref,['old']);
 assert.equal(observed,raw);
 assert.equal((await readAssistTree(f.ref,async()=>observed!)).entrySnapshot,raw.snapshot_id);
 assert.equal(conversationObservation(ack,f.ref,['old',raw.snapshot_id]),undefined);
 for(const change of [{ok:false},{executed:2},{failed_step:1},{observe:packet},{observation:{...packet,tool:'click'}}])
  assert.equal(conversationObservation({...ack,...change},f.ref,[]),undefined);
 for(const change of [{window_id:19},{pid:21},{truncated:true},{elements_complete:false},{since:'old'},{tree_diff:{}},
  {elements:[null]},{window_bounds:{...f.ref,x:100}},{window_title:'另一个窗口'},{total_element_count:1}]){
  assert.equal(completeConversationTree({...raw,...change},f.ref),undefined);
  assert.equal(conversationObservation({...ack,observation:{...packet,state:{...raw,...change}}},f.ref,[]),undefined);
 }
});

test('嵌入式搜索入口只使用同一已核验窗口快照，缩放、原点、遮挡及旧令牌独立检查',async()=>{
 const f=recipientFixture();
 const packet={...f.scan(),window_bounds:{...f.ref},screenshot_frame_valid:true,screenshot_mime_type:'image/png',
  screenshot_width:f.ref.width*2,screenshot_height:f.ref.height*2};
 const first=await recipientSearchEvidence(f.ref,packet,f.name);
 assert.deepEqual(searchLauncher(f.ref,packet,first),{x:1504,y:52});
 assert.deepEqual(searchLauncher(f.ref,{...packet,screenshot_width:752,screenshot_height:450},first),{x:376,y:13});
 for(const change of [{pid:90},{window_id:41},{snapshot_id:'other'},{window_bounds:{...f.ref,x:-1}},
  {screenshot_frame_valid:false},{screenshot_width:0},{screenshot_height:700},{screenshot_mime_type:'image/jpeg'},
  {screenshot_file_path:'/unexpected'},{since:'latest'}])
  assert.equal(searchLauncher(f.ref,{...packet,...change},first),undefined);
 assert.equal(searchLauncher(f.ref,packet,{...first,state:'occupied'}),undefined);
 f.scan();
 assert.equal(searchLauncher(f.ref,packet,first),undefined);
});

test('搜索入口重绘保留上一页时只准另读新快照，同快照、来源变化或非空一律拒绝复用',async()=>{
 const f=recipientFixture();
 const first=await recipientSearchEvidence(f.ref,f.scan(),f.name);
 const next=await recipientSearchEvidence(f.ref,f.scan(),f.name);
 assert.equal(retainedLauncher(first,next),true);
 assert.equal(retainedLauncher(first,first),false);
 assert.equal(retainedLauncher(first,{...next,key:'other'}),false);
 assert.equal(retainedLauncher(first,{...next,embedded:false}),false);
 assert.equal(retainedLauncher(first,{...next,state:'occupied'}),false);
 assert.equal(retainedLauncher(first,{...next,state:'matched'}),false);
});

test('搜索面板切换过程中只补读未完成的空白帧，其他窗口、已有内容和安全控件不能作为残帧',async()=>{
 const f=recipientFixture();
 const before={...f.scan(),window_bounds:{...f.ref}};
 const {box}=await recipientSearchEvidence(f.ref,before,f.name);
 assert.equal(searchTransition(f.ref,before,f.name),false);
 const source={...f.search,element_index:0};
 const mid={...before,elements:[source],element_count:1,total_element_count:1,returned_element_count:1};
 assert.equal(searchTransition(f.ref,mid,f.name),true);
 assert.equal(searchTransition(f.ref,{...mid,window_bounds:undefined},f.name),true);
 assert.equal(searchTransition(f.ref,{...mid,window_bounds:{...f.ref,x:100}},f.name),false);
 for(const change of [{window_id:50},{window_title:'其他会话'},{truncated:true},
  {elements:[{...source,role:'AXSecureTextField'}]},{elements:[{...source,is_password:true}]},
  {elements:[{...source,value:'已有值'}]},{elements:[{...source,frame:{...box,x:-1}}]}]){
  assert.equal(searchTransition(f.ref,{...mid,...change},f.name),false);
 }
});

test('搜索限于已核实的会话顶栏，拒绝旧搜索、非空原会话、正文控件、覆盖物、已出现的目标及敏感上下文',async()=>{
 const f=recipientFixture();
 const first=await recipientSearchEvidence(f.ref,f.scan(),f.name);
 assert.equal(first.state,'empty');
 assert.equal(first.token,f.search.element_token);
 f.search.value='已有搜索';
 const occupied=await recipientSearchEvidence(f.ref,f.scan(),f.name);
 assert.equal(occupied.state,'occupied');
 assert.doesNotMatch(JSON.stringify(occupied),/已有搜索/u);
 f.search.value='';
 await assert.rejects(recipientSearchEvidence(f.ref,f.scan(),contact),/assist_capture_sensitive|assist_changed/);
 f.editor.value='未发送的正文';
 assert.equal(recipientSearch(f.nodes,f.name,f.scan().snapshot_id),undefined);
 for(const change of [
  (x:typeof f)=>{x.search.subrole=undefined;},(x:typeof f)=>{x.search.placeholder='网址搜索';},
  (x:typeof f)=>{x.search.enabled=false;},(x:typeof f)=>{x.search.read_only=true;},
  (x:typeof f)=>{x.search.parent_index=x.history.element_index;},(x:typeof f)=>{x.search.url='https://example.org';},
  (x:typeof f)=>{x.add(x.main,'AXButton',584,17,35,18);},(x:typeof f)=>{x.add(x.main,'AXTextField',20,8,280,36,x.props);},
  (x:typeof f)=>{x.add(x.history,'AXStaticText',481,402,134,27,{label:'验证码',value:'验证码'});},
 ]){
  const fresh=recipientFixture();
  change(fresh);
  await assert.rejects(recipientSearchEvidence(fresh.ref,fresh.scan(),fresh.name));
 }
});

test('搜索重新读取姓名和有序分组，选择后要求选中行、原生标题和稳定身份，写入前后复核一致',async()=>{
 const f=recipientFixture();
 const {nodes,name,search,item,ref,scan}=f;
 const late=item('外部好友',331,'outside'),early=item('同事',217,'inside');
 search.value=name;
 const first=await recipientSearchEvidence(ref,scan(),name);
 assert.equal(first.state,'matched');
 assert.deepEqual(first.results?.items.map(i=>i.group),['同事','外部好友']);
 assert.equal(first.results?.items[0]?.token,early.row.element_token);
 assert.doesNotMatch(JSON.stringify(first.results),/晴川|outside|inside/u);
 assert.equal(first.results?.key,(await recipientSearchEvidence(ref,scan(),name)).results?.key);
 early.row.identifier='new';
 assert.notEqual(first.results?.key,(await recipientSearchEvidence(ref,scan(),name)).results?.key);
 late.row.hidden=true;
 assert.equal(recipientResults(nodes,name,{ref,snapshot:scan().snapshot_id}),undefined);
 late.row.hidden=false;late.heading.label=late.heading.value='企业公告';
 assert.equal(recipientResults(nodes,name,{ref,snapshot:scan().snapshot_id}),undefined);
 const final=recipientFixture(),binding={ref,snapshot:'snapshot'};
 final.header.label=final.header.value=final.second.title.value=final.second.title.label=name;
 final.second.row.label=name+' 10:21 '+final.second.summary.label;
 final.second.row.identifier='inside';
 const hit=first.results!.items[0]!;
 assert.equal(recipientLocated(final.nodes,name,binding,hit,true),undefined);
 final.second.row.selected=true;
 const located=recipientLocated(final.nodes,name,binding,hit,true)!;
 assert.deepEqual(located.title,final.header.frame);
 const choice=located.choice;
 assert.equal(conversationComposer(final.nodes,name,undefined,{...binding,choice})?.token,final.editor.element_token);
 final.second.row.identifier='outside';
 assert.equal(recipientLocated(final.nodes,name,binding,hit,true),undefined);
 assert.equal(conversationComposer(final.nodes,name,undefined,{...binding,choice}),undefined);
});

test('补读间隔扣除同一帧核对用时，失效时间戳保留完整间隔，取消后不能再读',async()=>{
 assert.equal(receiptWaitMs(65,100,131.5),34);
 assert.equal(receiptWaitMs(65,100,165),0);
 assert.equal(receiptWaitMs(65,100,300),0);
 for(const invalid of [undefined,NaN,Infinity,-1,301])
  assert.equal(receiptWaitMs(65,invalid,300),65);
 const controller=new AbortController();
 controller.abort();
 await assert.rejects(waitForReceiptRead(65,0,controller.signal),{name:'AbortError'});
});

test('即使上一帧核对已覆盖补读间隔，重复快照也不能确认聚焦或再次派发',async()=>{
 let reads=0;
 const calls:string[]=[];
 await assert.rejects(searchForRecipient({
  signal:new AbortController().signal,preview:false,
  async read(){
   const snapshot=String(Math.min(3,++reads));
   return {snapshot,sampledAt:0,key:'field',token:snapshot+':1',state:'empty',focused:reads>3};
  },
  async focus(){calls.push('focus');},async enter(){calls.push('enter');},
  searchVerified(){calls.push('verified');},async choose(){calls.push('click');},
  async receipt(){throw Error('unexpected receipt');}
 }),/assist_changed/);
 assert.equal(reads,4);
 assert.deepEqual(calls,['focus']);
});

test('先搜索再口述消歧，全程只写一次查询、点击一次结果，已有查询和过期选择不覆盖不重放',async()=>{
 const f=recipientFixture(),{ref,scan,name}=f;
 const events:string[]=[];
 const run=(choice?:{key:string;number:number})=>searchForRecipient({
  choice,preview:false,signal:new AbortController().signal,
  read:async()=>recipientSearchEvidence(ref,scan(),name),
  enter:async token=>{
   assert.equal(token,f.search.element_token);
   events.push('query');
   f.search.value=name;
   f.item('同事',217,'inside');f.item('外部好友',331,'outside');
  },searchVerified(){events.push('verified');},
  choose:async token=>{
   assert.equal(token,f.nodes.find(n=>n.identifier==='inside')?.element_token);
   events.push('click');
  },
  receipt:async()=>({snapshot:scan().snapshot_id,choice:{key:'located:test',number:1}}),
 });
 const result=await run();
 if(typeof result==='string'||result.status!=='choose')return assert.fail('expected numbered rows');
 assert.deepEqual(result.options.map(o=>[o.number,o.group]),[[1,'同事'],[2,'外部好友']]);
 assert.deepEqual(events,['query','verified']);
 assert.equal(await run(),'searchOccupied');
 const chosen={key:result.key,number:1};
 await assert.rejects(run({...chosen,key:'search:old'}),/assist_changed/);
 assert.deepEqual(await run(chosen),{status:'located',choice:{key:'located:test',number:1}});
 assert.deepEqual(events,['query','verified','click']);
});

test('收件人不在列表时仅忽略经核对且完全裁切的旧历史行，不接受可见正文或点击链接',async()=>{
 const f=recipientFixture();
 const line=f.add(f.history,'AXStaticText',409,149,128,1,{label:'付款验证码',value:'付款验证码'});
 const read=()=>recipientSearchEvidence(f.ref,f.scan(),f.name);
 assert.equal((await read()).state,'empty');
 assert.doesNotMatch(JSON.stringify(await read()),/验证码/);
 line.actions=['AXPress'];
 await assert.rejects(read(),/assist_capture_sensitive/);
 line.actions=['AXShowMenu'];
 line.frame={x:409,y:149,w:128,h:18};
 await assert.rejects(read(),/assist_capture_sensitive/);
});

test('搜索入口允许同一历史框裁切残行与被动正文共边，正文仍须完整检查',async()=>{
 const {add,history,nodes,name,ref,scan,search,main}=recipientFixture();
 const clipped=add(history,'AXStaticText',510,149,108,1,{label:'裁切残行',value:'裁切残行'});
 const line=add(history,'AXStaticText',511,149,86,18,{label:'可见行',value:'可见行'});
 const lookup=()=>recipientSearch(nodes,name,scan().snapshot_id);
 const read=()=>recipientSearchEvidence(ref,scan(),name);
 assert.deepEqual(lookup()?.indices,new Set([clipped.element_index]));
 search.value=search.placeholder;
 assert.equal((await read()).state,'placeholder');
 line.label=line.value='验证码';
 await assert.rejects(read(),/assist_capture_sensitive/);
 line.label=line.value='可见行';
 for(const patch of [{parent_index:main.element_index},{actions:['AXPress']},{focusable:true},{editable:true}]){
  const saved={...line};Object.assign(line,patch);
  assert.equal(lookup(),undefined);
  for(const key of Object.keys(patch))delete line[key];
  Object.assign(line,saved);
 }
 search.value=name;
 assert.equal(lookup(),undefined);
});

test('空顶栏搜索可与同一历史框紧贴边缘的可见链接共存，链接及子项仍须完整检查',async()=>{
 const f=recipientFixture();
 const {add,history,nodes,search,name,ref,scan}=f;
 const line=add(history,'AXStaticText',1190,149,170,1,{label:'付款验证码',value:'付款验证码'});
 const link=add(history,'AXLink',1210,149,209,181,{actions:['AXPress']});
 const image=add(link,'AXImage',1210,149,209,181);
 const caption=add(link,'AXStaticText',1220,149,68,19,{label:'详情',value:'详情'});
 const read=()=>recipientSearchEvidence(ref,scan(),name);
 const lookup=()=>recipientSearch(nodes,name,scan().snapshot_id);
 assert.deepEqual(lookup()?.indices,new Set([line.element_index]));
 assert.equal((await read()).token,search.element_token);
 search.value=search.placeholder;
 assert.equal((await read()).state,'placeholder');
 for(const n of [link,image,caption]){
  n.help='验证码';
  await assert.rejects(read(),/assist_capture_sensitive/);
  delete n.help;
 }
 caption.label=caption.value='验证码';
 await assert.rejects(read(),/assist_capture_sensitive/);
 caption.label=caption.value='详情';
 link.label='验证码';
 await assert.rejects(read(),/assist_capture_sensitive/);
 delete link.label;
 assert.equal((await read()).token,search.element_token);
 // The overlap cannot authorize a sidebar action or a result selection.
 f.header.label=f.header.value='上一会话';
 assert.equal(recipientSidebar(nodes,contact),undefined);
 search.value=name;
 assert.equal(lookup(),undefined);
 search.value='';
 link.parent_index=f.main.element_index;
 assert.equal(lookup(),undefined);
 link.parent_index=history.element_index;
 image.frame={x:1200,y:149,w:100,h:40};
 assert.equal(lookup(),undefined);
 image.frame=link.frame;
 add(f.main,'AXStaticText',1210,149,90,13,{value:'浮层',label:'浮层'});
 assert.equal(lookup(),undefined);
});

test('查询下发和结果点击分别核实，回执丢失、列表重排、接管和同快照均不可重放',async()=>{
 for(const mode of ['repeat','changed','takeover','notApplied','reordered','lost'] as const){
  const events:string[]=[];
  let serial=0;
  const local=mode==='reordered'||mode==='lost';
  const result=searchForRecipient({
   signal:new AbortController().signal,preview:false,choice:local?{number:1,key:'search:current'}:undefined,
   async read(before){
    if(mode==='takeover'&&before)throw Error('assist_taken_over');
    const snapshot=String(mode==='repeat'?1:++serial);
    return {snapshot,key:mode==='changed'&&before?'new':'same',token:snapshot+':1',state:local?'matched':'empty',
     results:{key:mode==='reordered'&&before?'new':'search:current',items:[{
      token:snapshot+':5',box:{x:0.2,y:0.2,w:0.2,h:0.2},group:'同事'}]}};
   },
   async enter(){events.push('enter');},searchVerified(){events.push('verified');},
   async choose(){events.push('click');},async receipt(){throw Error('assist_effect_unknown');}
  });
  await assert.rejects(result,{message:mode==='takeover'?'assist_taken_over':
   mode==='notApplied'||mode==='lost'?'assist_effect_unknown':'assist_changed'});
  assert.deepEqual(events,mode==='notApplied'?['enter']:mode==='lost'?['click']:[],mode);
 }
});

test('发送前按钮、历史或编辑区变化撤销发送；只认清空并新增一条原文的结果',()=>{
 const f=draftFixture();
 const text='周会改到明天。';
 f.second.row.selected=true;
 const stamp=(after=false)=>{
  const site=conversationComposer(f.nodes,contact,after?undefined:text);
  return site&&draftEvidence(f.nodes,site,'snapshot',text,undefined,after)?.stamp;
 };
 f.editor.value=text;
 const initial=stamp()!;
 assert.ok(initial);
 assert.ok(sameDraft(initial,stamp()!));
 f.second.row.identifier='replacement';
 assert.equal(sameDraft(initial,stamp()!),false);
 delete f.second.row.identifier;
 const strip=f.nodes.find(n=>n.role==='AXList'&&n.parent_index===f.main.element_index&&n!==f.list)!;
 f.add(strip,'AXAttachment',425,709,140,22);
 assert.equal(stamp(),undefined);
 f.nodes.pop();
 f.send.enabled=false;
 assert.equal(stamp(),undefined);
 f.send.enabled=true;
 f.editor.value='';
 assert.equal(sentEvidence(initial,stamp(true)!),false);
 const message=f.add(f.history,'AXStaticText',430,284,180,22,{label:text,value:text});
 assert.equal(sentEvidence(initial,stamp(true)!),false);
 message.frame={x:1200,y:284,w:180,h:22};
 assert.ok(sentEvidence(initial,stamp(true)!));
 f.add(f.history,'AXStaticText',1200,330,90,22,{value:'发送失败',label:'发送失败'});
 assert.equal(sentEvidence(initial,stamp(true)!),false);
 f.nodes.pop();
 f.add(f.history,'AXStaticText',430,344,180,22,{label:text,value:text});
 assert.equal(sentEvidence(initial,stamp(true)!),false);
 f.editor.value=text;
 assert.equal(sameDraft(initial,stamp()!),false);
});

test('发送结果仅采信平面原文，历史任意层级的失败状态、重试按钮或重复正文均撤销回执',()=>{
 const text='下午核对周报。';
 for(const failure of [{label:'重试'},{description:'未送达'},{help:'发送失败'},{title:'Retry'},
  {value_description:'Sending…'},{status:'failed to send'},{label:text,value:text}]){
  const f=draftFixture();
  f.second.row.selected=true;
  f.editor.value=text;
  const read=(after:boolean)=>{
   const site=conversationComposer(f.nodes,contact,after?undefined:text)!;
   return draftEvidence(f.nodes,site,'snapshot',text,undefined,after)?.stamp;
  };
  const prior=read(false)!;
  f.editor.value='';
  f.add(f.history,'AXStaticText',1200,284,180,22,{label:text,value:text});
  assert.ok(sentEvidence(prior,read(true)!));
  const group=f.add(f.history,'AXGroup',1200,320,180,52);
  const inner=f.add(group,'AXGroup',1200,320,180,52);
  const badge=f.add(inner,'label' in failure&&failure.label===text?'AXStaticText':'AXButton',1200,332,90,22,failure);
  const after=read(true);
  assert.ok(!after||!sentEvidence(prior,after));
  if('label' in failure&&failure.label===text){
   f.editor.value=text;
   assert.equal(read(false),undefined);
   f.editor.value='';
  }
  const site=conversationComposer(f.nodes,contact)!;
  for(const index of [badge.element_index,9999,-1,null]){
   badge.parent_index=index;
   assert.equal(draftEvidence(f.nodes,site,'snapshot',text,{key:'choice',number:1},true),undefined);
  }
  badge.parent_index=inner.element_index;
  [f.nodes[f.nodes.length-2],f.nodes[f.nodes.length-1]]=[badge,inner];
  assert.equal(draftEvidence(f.nodes,site,'snapshot',text,{key:'choice',number:1},true),undefined);
 }
});

test('发送按钮行、工具栏深层、正文子项任一附件均不能取得纯文本发送凭据',()=>{
 const text='附件另发。';
 for(const where of ['line','line-parent','toolbar','editor','button','retained']){
  const f=draftFixture();
  f.second.row.selected=true;
  f.editor.value=text;
  const site=conversationComposer(f.nodes,contact,text)!;
  assert.ok(draftEvidence(f.nodes,site,'snapshot',text));
  const strip=f.nodes.find(n=>n.role==='AXList'&&n.parent_index===f.main.element_index&&n!==f.list)!;
  const parent=where==='line'?f.main:where==='line-parent'?f.add(f.main,'AXGroup',420,861,110,30):
   where==='toolbar'?f.add(strip,'AXButton',420,705,30,30):where==='button'?f.send:where==='retained'?f.right:
    f.add(f.editor,'AXStaticText',431,758,150,22,{label:text,value:text});
  f.add(parent,'AXAttachment',430,866,85,23,{label:'资料.pdf',filename:'资料.pdf'});
  assert.equal(draftEvidence(f.nodes,site,'snapshot',text),undefined,where);
 }
});

test('已打开但无行标识的会话只按可独立复核的当前历史接续，不能用作导航凭据',async()=>{
 const {nodes,ref,read,rotate,first,second,add,history}=namedChoices();
 first.title.label=first.title.value='其他人';
 first.row.label='其他人 10:21 '+first.summary.label;
 const preview=()=>conversationEvidence(ref,read,contact,undefined,true);
 assert.equal((await preview()).active,undefined);
 const line=add(history,'AXStaticText',430,298,134,22,{label:'一条历史回复',value:'一条历史回复'});
 const choice=(await preview()).active;
 assert.ok(choice);
 assert.equal((await preview()).bound,undefined);
 assert.ok(conversationComposer(nodes,contact,undefined,{ref,snapshot:rotate(),choice}));
 await assert.rejects(conversationEvidence(ref,read,contact,choice),/assist_changed/);
 assert.equal(conversationComposer(nodes,contact,undefined,{ref:{...ref,pid:27},snapshot:rotate(),choice}),undefined);
 second.row.identifier='changed';
 assert.equal(conversationComposer(nodes,contact,undefined,{ref,snapshot:rotate(),choice}),undefined);
 delete second.row.identifier;
 line.label=line.value='另一条历史回复';
 assert.equal(conversationComposer(nodes,contact,undefined,{ref,snapshot:rotate(),choice}),undefined);
});

test('系统菜单和状态项独立于聊天记录，不能承载消息、伪造回执或遮挡窗口',()=>{
 const text='已记录。';
 const make=()=>{
  const f=draftFixture();
  f.second.row.selected=true;
  f.editor.value=text;
  const site=conversationComposer(f.nodes,contact,text)!;
  const stamp=()=>draftEvidence(f.nodes,site,'snapshot',text)?.stamp;
  const baseline=stamp();
  assert.ok(baseline);
  const menu=f.add(undefined,'AXMenuBar',-20,-28,1600,28,{depth:0,actions:['AXCancel']});
  const item=f.add(menu,'AXMenuBarItem',10,-28,44,28,{depth:1,actions:['AXPress','AXPick']});
  const extra=f.add(undefined,'AXMenuBarItem',1450,-26,35,22,{depth:1,subrole:'AXMenuExtra',actions:['AXPress']});
  return {...f,stamp,baseline,menu,item,extra};
 };
 const ok=make();
 assert.deepEqual(ok.stamp(),ok.baseline);
 ok.item.label=text;
 assert.deepEqual(ok.stamp(),ok.baseline);
 for(const change of [
  f=>{f.extra.subrole=undefined;}, f=>{f.extra.selected=true;}, f=>{f.extra.depth=0;},
  f=>{f.extra.attachment_count=1;}, f=>{f.item.parent_index=f.editor.element_index;},
  f=>{f.item.parent_index=undefined;}, f=>{f.item.frame={x:15,y:10,w:60,h:22};},
  f=>{f.menu.frame={x:0,y:-10,w:1600,h:28};}, f=>{f.menu.role='AXGroup';},
  f=>{f.add(f.item,'AXMenu',20,-20,200,100);},
  f=>{f.add(f.history,'AXStaticText',401,603,130,14,{label:text,value:text});},
  f=>{f.add(undefined,'AXMenuBar',0,-28,1600,28,{depth:0});}
 ] as ((f:ReturnType<typeof make>)=>void)[]){
  const f=make();change(f);
  assert.equal(f.stamp(),undefined);
 }
});

test('具名会话仅排除其他会话的被动第二行及同文后缀，原快照和全屏敏感检查不变',async()=>{
 const f=recipientFixture(),{row,summary}=f.first;
 const secret='收到验证码 https://example.org';
 summary.label=summary.value=secret;
 row.description=row.label='明月 10:21 '+secret;
 const read=async()=>f.scan();
 for(let i=0;i<2;i++){
  const packet=f.scan();
  const site=await recipientSearchEvidence(f.ref,packet,f.name);
  assert.equal(site.state,'empty');
  assert.doesNotMatch(JSON.stringify(site),/验证码/);
  const preview=await conversationEvidence(f.ref,async()=>packet,contact,undefined,true);
  assert.deepEqual(preview.candidate,f.header.frame);
  assert.doesNotMatch(JSON.stringify(preview),/验证码/);
 }
 assert.equal(summary.label,secret);
 assert.equal(row.label,'明月 10:21 '+secret);
 await assert.rejects(readAssistTree(f.ref,read),/assist_capture_sensitive/);
 await assert.rejects(conversationEvidence(f.ref,read,'明月'),/assist_capture_sensitive/);
});

test('拒绝把收件人、当前会话、可操作内容、残缺或错位行当作无关摘要',async()=>{
 for(const change of [
  (f:ReturnType<typeof recipientFixture>)=>{f.first.summary.actions=['AXPress'];},
  (f:ReturnType<typeof recipientFixture>)=>{f.first.row.selected=true;},
  (f:ReturnType<typeof recipientFixture>)=>{f.first.row.description='验证码';},
  (f:ReturnType<typeof recipientFixture>)=>{f.first.summary.frame=f.first.title.frame;},
  (f:ReturnType<typeof recipientFixture>)=>{f.first.summary.focusable=true;},
  (f:ReturnType<typeof recipientFixture>)=>{f.first.summary.url='https://example.org';},
  (f:ReturnType<typeof recipientFixture>)=>{f.first.row.label='明月 验证码 10:21 验证码';},
  (f:ReturnType<typeof recipientFixture>)=>{f.header.label=f.header.value='明月';},
  (f:ReturnType<typeof recipientFixture>)=>{f.add(f.first.summary,'AXButton',144,155,45,14);},
 ]){
  const f=recipientFixture();
  f.first.summary.label=f.first.summary.value='验证码';
  f.first.row.label='明月 10:21 验证码';
  change(f);
  await assert.rejects(recipientSearchEvidence(f.ref,f.scan(),f.name),/assist_capture_sensitive/);
 }
});

function splitSummary(){
 const f=recipientFixture(),{row,summary:sender}=f.first;
 sender.label=sender.value='小林：';
 sender.frame={x:144,y:155,w:42,h:14};
 const text='提醒 验证码';
 const body=f.add(row,'AXStaticText',189,155,106,14,{label:text,value:text});
 const count=f.add(row,'AXStaticText',335,155,14,14,{label:'2',value:'2'});
 const join=()=>{
  row.label=row.description=[f.first.title,f.first.time,sender,body,count].map(n=>n.label).join(' ');
  f.list.label=f.list.title=row.label+' '+f.second.row.label;
 };
 join();
 return {...f,row,sender,body,count,join};
}

test('仅对非目标会话的被动分段正文及列表中同序的精确副本做本地隐私处理',async()=>{
 const f=splitSummary(),packet=f.scan();
 const before=JSON.stringify(packet);
 for(let n=0;n<2;n++){
  const site=await recipientSearchEvidence(f.ref,packet,f.name);
  assert.equal(site.state,'empty');
  assert.doesNotMatch(JSON.stringify(site),/验证码|小林/);
  const view=await conversationEvidence(f.ref,async()=>packet,contact,undefined,true);
  assert.deepEqual(view.candidate,f.header.frame);
  assert.doesNotMatch(JSON.stringify(view),/验证码|小林/);
 }
 assert.equal(JSON.stringify(packet),before);
 await assert.rejects(readAssistTree(f.ref,async()=>packet),/assist_capture_sensitive/);
 await assert.rejects(conversationEvidence(f.ref,async()=>packet,'明月'),/assist_capture_sensitive/);
 assert.notEqual(conversationTarget(f.nodes,'明月').status,'unique');
});

test('列表聚合、正文边界、发送者、角标、目标或交互属性存在歧义时保留保护',async()=>{
 for(const change of [
  f=>{f.row.selected=true;},
  f=>{f.row.focused=true;},
  f=>{f.sender.label=f.sender.value='验证码';f.join();},
  f=>{f.count.label=f.count.value='另一个人';f.join();},
  f=>{f.sender.frame=f.body.frame;},
  f=>{f.body.focused=true;},
  f=>{f.body.actions=['AXPress'];},
  f=>{f.body.help='验证码';},
  f=>{f.body.url='https://example.org';},
  f=>{f.body.description='不同的内容';},
  f=>{f.count.frame={x:320,y:135,w:20,h:14};},
  f=>{f.row.description='未知副本';},
  f=>{f.list.title='不同的标题';},
  f=>{f.list.actions=['AXPress'];},
  f=>{f.list.title=f.list.label=f.list.label+' '+f.row.label;},
  f=>{f.list.title=f.list.label=f.second.row.label+' '+f.row.label;},
  f=>{f.list.title=f.list.label=f.list.label+' 验证码';},
  f=>{f.header.label=f.header.value='明月';},
  f=>{f.add(f.body,'AXButton',192,155,45,14);}
 ] as ((f:ReturnType<typeof splitSummary>)=>void)[]){
  const f=splitSummary();change(f);
  await assert.rejects(recipientSearchEvidence(f.ref,f.scan(),f.name),/assist_capture_sensitive/);
 }
});
