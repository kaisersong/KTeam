import {test} from 'node:test';
import assert from 'node:assert/strict';
import {PointSession} from '../desktop/point-session.js';

const turn={type:'ask',id:'one',bot:'a',question:'合成问题',quote:'仅供参考'};
function fixture(){
 let sends=0,revision=1,reads=0;
 const events:any[]=[];
 const api={
  bots:async()=>({bots:[{id:'a',name:'助理',binding:{revision},isAssistant:true},{id:'hidden',binding:{revision}}]}),
  newConversation:async()=>({roomId:'private',botId:'a'}),
  send:async()=>{sends++;throw Error('unknown');},
  conversationUpdates:async()=>{reads++;throw Error('offline');},
  conversationMessage:async()=>({}),stageAttachment:async()=>({}),sendAttachments:async()=>({})
 };
 const session=new PointSession(api,event=>events.push(event),()=>{});
 return {session,api,events,stats:()=>({sends,reads}),change:()=>++revision};
}
test('随处问拒绝过期绑定、内部成员和不合规的选区数据',async()=>{
 const f=fixture();
 await f.session.receive({type:'list'});
 assert.deepEqual(f.events[0].members.map((m:any)=>m.id),['a']);
 await f.session.receive({...turn,image:'file:///tmp/invalid'});
 await f.session.receive({...turn,focus:'ring'});
 await f.session.receive({...turn,quote:undefined,image:'iVBORw0KGgoAAAAA',focus:'ring'});
 await f.session.receive({...turn,quote:undefined,image:'iVBORw0KGgoAAAAA'});
 await f.session.receive({...turn,capture:'region',image:'iVBORw0KGgoAAAAA'});
 await f.session.receive({...turn,capture:'region'});
 assert.equal(f.stats().sends,0);
 f.change();
 await f.session.receive({...turn,id:'two'});
 assert.equal(f.events.at(-1).type,'error');
 assert.equal(f.stats().sends,0);
});
test('随处问不会重放结果未知的发送',async()=>{
 const f=fixture();
 await f.session.receive({type:'list'});
 await f.session.receive(turn);
 await f.session.receive({...turn,id:'two'});
 assert.equal(f.stats().sends,1);
 assert.equal(f.events.at(-1).type,'uncertain');
});
test('随处问恢复只读取原问题的交付，关闭后停止轮询',async()=>{
 const f=fixture();
 let reads=0;
 Object.assign(f.api,{
  send:async()=>({messageId:'origin'}),
  conversationUpdates:async()=>{
   if(!reads++)throw Error('offline');
   return {roomId:'private',work:{jobs:[{originId:'other',roomId:'private',state:'delivered',results:[{botId:'a',messageId:'wrong'}]},
    {originId:'origin',roomId:'private',state:'delivered',results:[{botId:'a',messageId:'right'}]}]}};
  },
  conversationMessage:async({messageId}:{messageId:string})=>({message:{messageId,sender:{kind:'agent',logicalAgentId:'a'},text:messageId}})
 });
 try{
  await f.session.receive({type:'list'});
  await f.session.receive(turn);
  const end=Date.now()+9000;
  while(Date.now()<end&&f.events.at(-1)?.type!=='answer')await new Promise(resolve=>setTimeout(resolve,50));
  assert.equal(f.events.at(-1).text,'right');
  f.session.close();
  await f.session.receive({...turn,id:'new'});
  assert.equal(reads,2);
 }finally{f.session.close();}
});

test('点击发送后立即收起仍完成已提交的问题，不启动后台轮询',async()=>{
 const f=fixture();
 await f.session.receive({type:'list'});
 const pending=f.session.receive(turn);
 f.session.close();
 await pending;
 assert.deepEqual(f.stats(),{sends:1,reads:0});
});
