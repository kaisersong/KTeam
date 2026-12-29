import assert from 'node:assert/strict';
import {test} from 'node:test';
import {rmSync,writeFileSync} from 'node:fs';
import {join} from 'node:path';
import {pathToFileURL} from 'node:url';
import {build} from 'esbuild';
import {act,createElement} from 'react';
import {withClickDom} from './helpers/react-act-dom.js';
import {renderToStaticMarkup} from 'react-dom/server';
import {privateTempDir} from './helpers/private-temp.js';

test('group header updates only its own room and moves only for authorized fresh activity',async t=>{
 const bundle=await build({
  stdin:{contents:`
   export {activityFeed,useGroupActivity} from './use-group-activity';
   export {peerGestures,PeerActivityReader,schedule} from './group-activity-events';
   export {GroupActivityStage} from './group-activity-stage';
  `,resolveDir:join(process.cwd(),'desktop/renderer/src')},
  bundle:true,platform:'node',format:'esm',write:false,packages:'external',jsx:'automatic',loader:{'.css':'empty','.svg':'text'},
 });
 const root=privateTempDir(join(process.cwd(),'node_modules/.kteam-group-motion-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 const file=join(root,'header.mjs');
 writeFileSync(file,bundle.outputFiles[0]!.text);
 const {activityFeed,peerGestures,PeerActivityReader,schedule,GroupActivityStage,useGroupActivity}=await import(pathToFileURL(file).href);
 const peerGesture=(...args:unknown[])=>peerGestures(...args)[0];
 const members=['a','b','c','d','e','f'],ids=new Set(members),bots=members.map(id=>({id,name:id,binding:{kind:'local-native'}}));
 const initial={roomId:'group',generation:1,ready:true,complete:true,members,foreground:true,work:new Map(),impulses:[]};
 const frame=activityFeed(initial);
 const render=(connected=true)=>renderToStaticMarkup(createElement(GroupActivityStage,{frame,bots,configuredModels:[],connected}));
 let notifications=0;
 const stop=frame.subscribe(()=>notifications++);
 frame.publish({...initial,roomId:'other',members:[]});
 frame.publish({...initial,generation:0,ready:false});
 frame.publish({...initial,work:new Map(),members:members.slice()});
 assert.equal(frame.getSnapshot(),initial);
 assert.equal(notifications,0);
 const resting=render();
 assert.doesNotMatch(resting,/data-gesture=/);
 assert.equal(resting.match(/class="group-activity-actor"/g)?.length,5);
 assert.equal(resting.match(/class="group-activity-step (out|back)"/g)?.length,10);
 assert.doesNotMatch(resting,/loading="lazy"/);
 const work=new Map(members.map(id=>[id,{kind:'busy'}]));
 frame.publish({...initial,work});
 frame.publish({...initial,work:new Map(work)});
 assert.equal(notifications,1);
 assert.equal(render().match(/data-task=/g)?.length,2);

 const now=Date.now(),at=new Date(now-200).toISOString();
 const prior={id:'peer',originId:'origin',rootJobId:'root',participantIds:['a','e'],messageCount:1};
 const line={messageId:'reply',from:'e',to:'a',kind:'result',at,text:'private text'};
 const exchange={...prior,messageCount:2,handoffs:[line]};
 const event=peerGesture(prior,exchange,ids,now);
 const request={...line,messageId:'initial',from:'a',to:'e',kind:'request'};
 const both={...exchange,handoffs:[request,line]};
 const snapshot=new Map([[prior.id,both]]),origins=new Set([prior.originId]);
 const reader=new PeerActivityReader();
 assert.deepEqual(reader.read(origins,snapshot,ids,now-500,now,false),[]);
 assert.deepEqual(reader.read(origins,snapshot,ids,now-400,now,true),[]);
 reader.reset();
 assert.deepEqual(reader.read(origins,snapshot,ids,now-300,now,true),[], 'first page after focus is a baseline');
 reader.reset();
 reader.read(origins,new Map(),ids,now-500,now-400,false);
 const arrows=reader.read(origins,snapshot,ids,now-70,now,true);
 assert.deepEqual(arrows.map((e:any)=>[e.handoff,...e.bots]),[['request','a','e'],['result','e','a']]);
 assert.ok(!JSON.stringify(arrows).includes('private text'));
 assert.ok(reader.retains(arrows[0],snapshot));
 assert.ok(!reader.retains(arrows[0],new Map()));
 for(const change of [{participantIds:['a','b']},{originId:'other'},{state:'unknown'},{messageCount:1},{sentTo:{botId:'e'}}]){
  assert.ok(!reader.retains(arrows[0],new Map([[prior.id,{...both,...change}]])));
 }
 assert.deepEqual(reader.read(origins,snapshot,ids,now,now,true),[]);
 reader.read(origins,new Map(),ids,0,now,false);
 assert.deepEqual(reader.read(origins,snapshot,ids,now,now,true),[],'a failed read cannot cause replay');
 const queue=schedule([],arrows,now);
 assert.equal(queue[0].start,now);
 assert.equal(queue[0].end,queue[1].start);
 assert.equal(schedule(queue,arrows,now+100).length,2);
 assert.equal(schedule(queue,[],now+6100).length,0);
 const late=schedule(queue,[{id:'new',kind:'group',at:now,bots:['f']}],now+120);
 assert.equal(late.length,3);
 assert.equal(late[2].start,late[1].end);
 assert.deepEqual(peerGestures(prior,{...exchange,sentTo:{botId:'e'}},ids,now),[]);
 assert.deepEqual(peerGestures(prior,{...exchange,state:'unknown'},ids,now),[]);
 assert.deepEqual(peerGestures(prior,{...exchange,rootJobId:'unrelated'},ids,now),[]);
 const consultation={...exchange,handoffs:undefined,deliveries:[{...line,kind:'reply',id:'receipt'}]};
 assert.equal(peerGesture(prior,consultation,ids,now).handoff,'reply');
 assert.equal(peerGesture(prior,consultation,ids,now+6001).handoff,undefined);
 assert.equal(peerGesture(undefined,exchange,ids,now),undefined);
 assert.equal(peerGesture(exchange,exchange,ids,now),undefined);
 assert.equal(peerGesture(prior,exchange,new Set(['a']),now),undefined);
 assert.equal(peerGesture(prior,{...exchange,originId:'another'},ids,now),undefined);
 assert.equal(peerGesture(prior,{...exchange,messageCount:3},ids,now).handoff,undefined);
 assert.equal(peerGesture({...prior,handoffs:[line]},exchange,ids,now).handoff,undefined);
 for(const changed of [{to:'c'},{from:'a'},{at:undefined},{at:new Date(now-6001).toISOString()}]){
  assert.equal(peerGesture(prior,{...exchange,handoffs:[{...line,...changed}]},ids,now).handoff,undefined);
 }
 assert.deepEqual(event.bots,['e','a']);
 assert.equal(event.handoff,'result');
 assert.ok(!JSON.stringify(event).includes('private text'));
 const active={...initial,work,impulses:[{...event,start:now,end:now+5000}]};
 frame.publish(active);
 assert.equal(notifications,2);
 const peer=render();
 assert.doesNotMatch(peer,/data-task=/);
 assert.match(peer,/data-flow="left"/);
 assert.match(peer,/a，收到交接结果/);
 assert.match(peer,/e，发回交接结果/);
 assert.equal(peer.match(/data-gesture="peer"/g)?.length,2);
 assert.equal(peer.match(/class="group-activity-flight"/g)?.length,1);
 assert.doesNotMatch(peer,/private text/);
 frame.publish({...initial,impulses:[{...event,start:now,end:now+5000,bots:['b','f']}]});
 assert.match(render(),/f，收到交接结果/);
 frame.publish({...initial,impulses:[{kind:'group',bots:['c'],id:'m',start:now,end:now+5000}]});
 const live=render();
 assert.equal(live.match(/data-gesture="listen"/g)?.length,2);
 assert.equal(live.match(/class="group-activity-speech"/g)?.length,1);
 assert.equal(live.match(/在群里发言/g)?.length,2); // title + aria-label for one speaker
 frame.publish({...initial,impulses:[{kind:'wake',bots:[],id:'new',start:now,end:now+5000}]});
 assert.equal(render().match(/data-gesture="wake"/g)?.length,2);
 assert.doesNotMatch(render(),/群里发言|group-activity-speech|group-activity-flight/);
 frame.publish(active);
 assert.doesNotMatch(render(false),/data-gesture|data-flow|交接结果/);
 frame.publish({...active,foreground:false});
 assert.doesNotMatch(render(),/data-gesture|data-flow|交接结果/);
 frame.publish({...active,work:new Map([['a',{kind:'attention'}]])});
 assert.match(render(),/a，等待确认或处理/);
 assert.doesNotMatch(render(),/data-flow|交接结果/);
 frame.publish({...initial,ready:false,complete:false});
 assert.doesNotMatch(render(),/data-gesture|data-flow|交接结果/);
 frame.publish(initial);
 assert.equal(render(),resting);
 stop();
 const count=notifications;
 frame.publish(active);
 assert.equal(notifications,count);
 await withClickDom(async dom=>{
  Object.assign(document,{visibilityState:'visible',hasFocus:()=>true});
  let live:ReturnType<typeof useGroupActivity>;
  function Mounted(){live=useGroupActivity();return null;}
  await dom.mount(createElement(Mounted));
  const snapshot=()=>live.frame.getSnapshot();
  const confirmed=(roomSequence:number,id?:string)=>({messageId:'seq-'+roomSequence,roomId:'r',roomSequence,
   createdAt:new Date().toISOString(),sender:id?{kind:'agent',logicalAgentId:id}:{kind:'user',userId:'user.local'}});
  const accept=async(input:object)=>act(async()=>{
   live.update({roomId:'r',generation:2,members,after:1,work:{jobs:[]},messages:[],reset:false,
    history:false,workFailed:false,startedAt:Date.now(),focusEpoch:live.epoch.current,...input});
  });
  await accept({reset:true,messages:[confirmed(1,'a')]});
  assert.deepEqual(snapshot().impulses,[]);
  await accept({reset:true,sentTail:true,messages:[confirmed(1,'a'),confirmed(2)]});
  assert.equal(snapshot().impulses[0]?.kind,'wake');
  await accept({after:2,messages:[confirmed(3,'b'),confirmed(4,'c')]});
  assert.deepEqual(snapshot().impulses.map((e:any)=>e.kind),['wake','group','group']);
  await accept({after:2,messages:[confirmed(3,'b'),confirmed(4,'c')]});
  assert.equal(snapshot().impulses.length,3);
  await accept({history:true,messages:[confirmed(5,'a')]});
  assert.deepEqual(snapshot().impulses,[]);
  await accept({after:5,messages:[confirmed(6,'b')]});
  assert.deepEqual(snapshot().impulses,[]);
  await accept({reset:true,sentTail:true,after:6,messages:[confirmed(7),confirmed(8,'c')]});
  assert.deepEqual(snapshot().impulses.map((e:any)=>e.id),['message/seq-8']);
  await act(async()=>{live.suspend();});
  await accept({focusEpoch:0,after:8,messages:[confirmed(9,'c')]});
  assert.deepEqual(snapshot().impulses,[]);
  await accept({reset:true,after:9,messages:[confirmed(10,'d')]});
  assert.deepEqual(snapshot().impulses,[]);
  await accept({after:10,messages:[confirmed(11,'f')]});
  assert.deepEqual(snapshot().impulses[0].bots,['f']);
  await act(async()=>{live.fail('r',2,true);});
  assert.equal(snapshot().members.length,0);
  assert.deepEqual(snapshot().impulses,[]);
 });
});
