import assert from 'node:assert/strict';
import {test} from 'node:test';
import {conversationComposer,conversationView,recipientPanel,recipientPanelField,recipientResults,recipientSearch}
 from '../desktop/voice-conversation.js';

type Node=Record<string,unknown>&{element_index:number;frame?:{x:number;y:number;w:number;h:number}};
const name='青岚';
const passive=['AXShowMenu','AXScrollToVisible'];
const press=['AXPress',...passive];
function fixture(){
 const nodes:Node[]=[];
 const ref={pid:45,window:12,stamp:'run',bundle:'org.example',frontTitle:'会话',x:-1100,y:60,width:1200,height:800};
 const add=(parent:Node|undefined,role:string,x:number,y:number,w:number,h:number,props:Record<string,unknown>={})=>{
  const element_index=nodes.length;
  const n:Node={element_index,element_token:'fresh:'+element_index,parent_index:parent?.element_index,
   role,enabled:true,actions:passive,frame:{x:x+ref.x,y:y+ref.y,w,h},...props};
  nodes.push(n);
  return n;
 };
 const win=add(undefined,'AXWindow',0,0,1200,800,{subrole:'AXStandardWindow',actions:['AXRaise']});
 const web=add(win,'AXWebArea',0,0,1200,800);
 const panel=add(web,'AXGroup',150,40,900,720,{actions:press});
 const text=(parent:Node,x:number,y:number,w:number,h:number,label:string)=>
  add(parent,'AXStaticText',x,y,w,h,{label,value:label});
 const field=add(panel,'AXTextField',210,65,780,36,{actions:press,subrole:'AXSearchField',placeholder:'搜索',
  label:name,value:name,focused:true});
 const tab=(x:number,label:string)=>{
  const button=add(panel,'AXButton',x,101,95,44,{actions:press,label});
  const caption=text(button,x,118,90,15,label);
  return {button,caption};
 };
 const contacts=tab(250,'联系人'),history=tab(400,'聊天记录');
 const row=(y:number,section:string,title=name,detail='测试资料')=>{
  const heading=text(panel,174,y,70,16,section);
  const avatar=add(panel,'AXImage',174,y+34,40,40);
  const caption=text(panel,222,y+34,40,16,title);
  const subtitle=text(panel,222,y+58,100,15,detail);
  return {heading,avatar,caption,subtitle};
 };
 // The snapshot order can differ from the visual order.
 const external=row(265,'外部好友'),internal=row(168,'同事');
 const group=row(367,'群聊','测试小组',name);
 row(482,'聊天记录',name,'历史文字');
 const hidden=text(panel,175,940,40,15,name);
 delete hidden.frame;
 const binding={snapshot:'fresh',ref};
 const read=()=>recipientPanel(nodes,name,binding);
 const search=()=>recipientPanelField(nodes,name,binding);
 return {nodes,ref,add,web,win,panel,field,contacts,history,row,external,internal,group,binding,read,search};
}

test('独立搜索面板仅给同名联系人主标题编号，分组摘要、历史命中与无框残行均不给候选或点击令牌',()=>{
 const f=fixture(),view=f.read();
 assert.ok(view);
 const {results}=view;
 assert.equal(results.displayOnly,true);
 assert.match(results.key,/^panel:[a-f0-9]{64}$/u);
 assert.deepEqual(results.items.map(i=>i.group),['同事','外部好友']);
 assert.deepEqual(results.items[0]!.box,{x:222/1200,y:202/800,w:40/1200,h:16/800});
 assert.doesNotMatch(JSON.stringify(results),/token|fresh|青岚|测试资料|历史文字|测试小组/u);
 assert.equal(recipientSearch(f.nodes,name,f.binding.snapshot),undefined);
 assert.equal(recipientResults(f.nodes,name,f.binding),undefined);
 const binding={...f.binding,choice:{number:1,key:results.key}};
 assert.equal(conversationView(f.nodes,name,binding).target.status,'unavailable');
 assert.equal(conversationComposer(f.nodes,name,undefined,binding),undefined);
 for(const n of f.nodes)n.element_token='later:'+n.element_index;
 assert.equal(f.search(),undefined);
 f.binding.snapshot='later';
 assert.equal(f.read()?.results.key,results.key);
 f.ref.stamp='restarted';
 assert.notEqual(f.read()?.results.key,results.key);
});

test('搜索占位值只能标记为待原生验证，保留用户查询，不凭单个静态结果识别或打开联系人',()=>{
 const f=fixture();
 const key=f.search()!.key;
 for(const [value,state] of [['搜索','placeholder'],['','empty'],['保留查询','occupied']] as const){
  f.field.label=f.field.value=value;
  const current=f.search();
  assert.equal(current?.state,state);
  assert.equal(current?.key,key);
  assert.doesNotMatch(JSON.stringify(current),/保留查询/);
  assert.equal(f.read(),undefined);
 }
 f.field.label=f.field.value=name;
 f.external.caption.value=f.external.caption.label='其他人';
 assert.equal(f.search()?.state,'matched');
 assert.equal(f.read(),undefined);
 f.nodes.splice(f.external.heading.element_index);
 assert.equal(f.search()?.key,key);
 assert.equal(f.read(),undefined);
});

test('分组、身份、位置、层级、焦点框或遮挡不可靠时，静态结果不得变成可用编号',()=>{
 type Fixture=ReturnType<typeof fixture>;
 const invalid:((f:Fixture)=>void)[]=[
  f=>{f.external.heading.label=f.external.heading.value='同事';},
  f=>{f.external.heading.label=f.external.heading.value='历史';},
  f=>{f.external.caption.label='青岚二';},
  f=>{f.external.caption.actions=press;},
  f=>{f.external.caption.focusable=true;},
  f=>{f.external.caption.editable=true;},
  f=>{f.external.avatar.hidden=true;},
  f=>{f.external.avatar.actions=press;},
  f=>{f.external.avatar.frame!.y+=20;},
  f=>{f.external.subtitle.actions=press;},
  f=>{f.external.caption.parent_index=f.external.avatar.element_index;},
  f=>{f.external.subtitle.url='https://example.org';},
  f=>{f.external.caption.sensitive=true;},
  f=>{f.add(f.panel,'AXButton',225,304,12,12,{actions:press});},
  f=>{f.add(f.panel,'AXTextField',150,560,300,24,{actions:press,subrole:'AXSearchField'});},
  f=>{f.add(f.panel,'AXTextArea',150,611,310,29,{value:'草稿'});},
  f=>{f.add(f.panel,'AXSheet',150,500,270,201);},
  f=>{f.history.caption.value='其他';},
  f=>{f.contacts.button.enabled=false;},
  f=>{f.field.subrole=undefined;},
  f=>{f.field.secure=true;},
  f=>{f.field.is_read_only=true;},
  f=>{f.field.placeholder='地址';},
  f=>{f.field.element_token=f.external.caption.element_token;},
  f=>{f.add(f.panel,'AXImage',213,69,10,10);},
  f=>{f.panel.parent_index=f.win.element_index;},
  f=>{f.ref.x++;},
  f=>{f.ref.bundle='';},
  f=>{f.ref.stamp='';},
 ];
 for(const [i,change] of invalid.entries()){
  const f=fixture();
  change(f);
  assert.equal(f.read(),undefined,'unsafe variation '+i);
 }
});

test('不同界面语言也按语义分组和几何排列，滚动或换组让旧编号失效',()=>{
 const f=fixture();
 f.contacts.button.label=f.contacts.caption.label=f.contacts.caption.value='Contacts';
 f.history.button.label=f.history.caption.label=f.history.caption.value='Messages';
 f.field.placeholder='Find people';
 assert.equal(f.read(),undefined);
 f.field.placeholder='Search contacts';
 f.internal.heading.label=f.internal.heading.value='Colleagues';
 f.external.heading.label=f.external.heading.value='External contacts';
 const first=f.read()!.results;
 assert.deepEqual(first.items.map(x=>x.group),['Colleagues','External contacts']);
 for(const n of Object.values(f.external))n.frame!.y+=7;
 const second=f.read()!.results;
 assert.notEqual(second.key,first.key);
 f.internal.heading.label=f.internal.heading.value='Recent contacts';
 assert.notEqual(f.read()!.results.key,second.key);
});

test('输入后仅右端出现独立图标按钮才能回推准确的空框宽度，结果仍绑定新框',()=>{
 const setup=()=>{
  const f=fixture();
  f.field.value=f.field.label='';
  const {key:old,panelScope}=f.search()!;
  f.field.value=f.field.label=name;
  f.field.frame!.w-=26;
  assert.equal(f.search()?.panelEmptyKey,undefined);
  assert.equal(f.search()?.panelScope,panelScope);
  f.field.frame!.x++;assert.notEqual(f.search()?.panelScope,panelScope);f.field.frame!.x--;
  const button=f.add(f.panel,'AXButton',974,75,16,16,{actions:press});
  const icon=f.add(button,'AXImage',974,75,16,16);
  return {...f,old,button,icon};
 };
 const f=setup();
 const fresh=f.search()!;
 assert.equal(fresh.panelEmptyKey,f.old);
 assert.notEqual(fresh.key,f.old);
 assert.equal(f.read()?.key,fresh.key);
 f.icon.frame!.w--;
 assert.notEqual(f.search()?.key,fresh.key);
 const invalid:((fixture:ReturnType<typeof setup>)=>void)[]=[
  x=>{x.icon.actions=press;},
  x=>{x.button.hidden=true;},
  x=>{x.icon.frame!.x++;},
  x=>{x.button.frame!.x++;x.icon.frame!.x++;},
  x=>{x.field.frame!.x++;},
  x=>{x.field.frame!.h--;},
  x=>{x.field.label=x.field.value='保留查询';},
  x=>{x.field.identifier='replaced';},
  x=>{x.ref.stamp='other';},
  x=>{x.add(x.panel,'AXImage',967,80,5,5);},
 ];
 for(const change of invalid){
  const x=setup();
  change(x);
  assert.notEqual(x.search()?.panelEmptyKey,x.old);
 }
});
