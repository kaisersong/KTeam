import assert from 'node:assert/strict';
import {test} from 'node:test';
import sharp from 'sharp';
import {AssistImageGuard,performWithRecheck,readAssistTree,resampleToolbar,toolbarReceipt,verifiedNavigationObservation} from '../desktop/assist-capture.js';
import {actionStep,voiceSurface,type VoiceSurface} from '../desktop/voice-controls.js';
import {choiceForConfirmation,recordControlRegions,settleQuickInverse} from '../desktop/voice-region.js';

const ref={pid:123,window:45,app:'图册',x:0,y:0,width:320,height:180};
const click={action:'click',id:1} as const;
const signal=new AbortController().signal;
const state=(token:string,label='隐藏目录栏',x=24)=>{
 const elements=[
  {role:'AXWindow',subrole:'AXStandardWindow',depth:0,element_index:0},
  {role:'AXToolbar',parent_index:0,element_index:1,depth:1,frame:{x:0,y:0,w:320,h:44}},
  {role:'AXButton',parent_index:1,element_index:2,depth:2,label,actions:['AXPress'],enabled:true,
   element_token:token+':2',frame:{x,y:5,w:32,h:32}}
 ];
 return {pid:ref.pid,window_id:ref.window,window_title:'视图',snapshot_id:token,elements,total_element_count:3,
  tree_format:'elements',elements_complete:false,element_count:3,returned_element_count:3,truncated:false};
};
async function scene(token:string,r:number,front=false,label?:string,x?:number,pixel?:number,row=155){
 const tree=await readAssistTree(ref,async()=>state(token,label,x));
 const {width,height}=ref;
 const data=Buffer.alloc(width*height*3,Buffer.from([r,60,90]));
 if(pixel!==undefined)data[(row*width+300)*3]=pixel;
 const png=await sharp(data,{raw:{width,height,channels:3}}).png().toBuffer();
 const {surface,tokens}=voiceSurface(ref.app,tree.title,ref,tree.nodes,png);
 const frame={width,height,png};
 await recordControlRegions(surface,frame,ref,signal);
 new AssistImageGuard().noteToolbar(ref,tree,surface,tokens,front);
 png.fill(0);
 return {surface,tokens,tree};
}

test('后台快捷反向操作重绘后只采用连续三张完整新图，最终派发仍需独立检查且只用最新令牌',async()=>{
 const plan=await scene('plan',10);
 const queue=await Promise.all([11,11,30,30,30].map((r,i)=>scene('step'+i,r)));
 let reads=0;
 const basis=await settleQuickInverse(plan.surface,click,async()=>queue[reads++]!.surface,signal);
 assert.equal(reads,5);
 assert.equal(basis,queue[4]!.surface);
 const final=await scene('fresh',30);
 const sent:unknown[]=[];
 await performWithRecheck(basis,click,signal,async inspect=>{
  await inspect(final.surface,async action=>{sent.push(actionStep(final.surface,final.tokens,action).args.element_token);});
  return {width:1,height:1,png:Buffer.alloc(3)};
 });
 assert.deepEqual(sent,['fresh:2']);
 const moving=await Promise.all([1,1,2,2,3].map((pixel,i)=>scene('moving'+i,30,false,undefined,24,pixel,30)));
 await assert.rejects(settleQuickInverse(plan.surface,click,async()=>moving.shift()!.surface,signal),/assist_changed/);
 assert.equal(moving.length,0);
});

test('已核验的后台反向快捷操作只允许远离工具栏的独立重绘，仍使用新读取的令牌',async()=>{
 const {surface:plan}=await scene('original',10);
 const rows=await Promise.all([1,2,3].map((pixel,i)=>scene('content'+i,30,false,undefined,24,pixel)));
 let reads=0;
 const latest=await settleQuickInverse(plan,click,async()=>rows[reads++]!.surface,signal);
 assert.equal(reads,3);
 assert.equal(latest,rows[2]!.surface);
 const final=await scene('post',30,false,undefined,24,4);
 const sent:unknown[]=[];
 await performWithRecheck(latest,click,signal,async inspect=>{
  await inspect(final.surface,async action=>{sent.push(actionStep(final.surface,final.tokens,action).args.element_token);});
  return {width:1,height:1,png:Buffer.alloc(3)};
 });
 assert.deepEqual(sent,['post:2']);
});

test('快捷反向重规划拒绝旧帧、前后台切换、改名、位移、候选漂移和接管，前台不重绑',async()=>{
 const {surface:before}=await scene('plan',10);
 const {surface:front}=await scene('front',20,true);
 assert.equal(await settleQuickInverse(front,click,async()=>assert.fail('前台不重绑'),signal),front);
 const drift=(await scene('drift',20)).surface;
 drift.controls.push({...drift.controls[0]!,id:2});
 for(const changed of [before,front,(await scene('other',20,false,'隐藏预览栏')).surface,
  (await scene('moved',20,false,undefined,25)).surface,drift]){
  await assert.rejects(settleQuickInverse(before,click,async()=>changed,signal),/assist_changed/);
 }
 const frame=(await scene('frame',20)).surface;
 await assert.rejects(settleQuickInverse(before,click,async()=>frame,signal),/assist_changed/);
 const controller=new AbortController();
 await assert.rejects(settleQuickInverse(before,click,async()=>{
  controller.abort();
  return frame;
 },controller.signal),/abort/i);
 await assert.rejects(settleQuickInverse(before,click,async()=>{throw Error('assist_taken_over');},signal),/assist_taken_over/);
});

test('后台工具栏连续两帧停在过渡图时，首次确认等待稳定新图，派发仍只用新检查取得的令牌',async()=>{
 const {surface:plan}=await scene('plan',10);
 const {surface:pause}=await scene('pause',20);
 const {surface:ready}=await scene('ready',30);
 const ask=async(rows:VoiceSurface[])=>{
  const basis=await choiceForConfirmation(plan,click,async()=>{
   const row=rows.shift();
   assert.ok(row);
   return row;
  },signal);
  assert.equal(rows.length,0);
  return basis;
 };
 assert.equal(await ask([plan]),plan);
 assert.equal(await ask([pause,pause,ready,ready,ready]),ready);
 assert.equal(await ask([pause,pause,pause]),pause);
 await assert.rejects(ask([pause,pause,ready,pause,ready]),/assist_changed/);
 await assert.rejects(ask([pause,pause,(await scene('foreground',20,true)).surface]),/assist_changed/);
 await assert.rejects(ask([pause,pause,(await scene('other',20,false,'隐藏预览栏')).surface]),/assist_changed/);
 const fresh=await scene('fresh',30);
 const sent:unknown[]=[];
 await performWithRecheck(ready,click,signal,async inspect=>{
  await inspect(fresh.surface,async action=>{sent.push(actionStep(fresh.surface,fresh.tokens,action).args.element_token);});
  return {width:1,height:1,png:Buffer.alloc(3)};
 });
 assert.deepEqual(sent,['fresh:2']);
 const abort=new AbortController();
 let reads=0;
 await assert.rejects(choiceForConfirmation(plan,click,async()=>{
  if(++reads===3)abort.abort();
  return pause;
 },abort.signal),/abort/i);
 assert.equal(reads,3);
});

test('后台工具栏遇到无版本静帧只补取一次，须等尺寸、等像素、有独立版本，取消或失败不保留画面',async()=>{
 const original={width:120,height:40,png:Buffer.from('approved')};
 for(const mode of ['same','pixels','size','unstamped','missing','cancel','aborted','denied']){
  const controller=new AbortController();
  if(mode==='aborted')controller.abort();
  const png=Buffer.from(mode==='pixels'?'repainted':'approved');
  let calls=0;
  const result=resampleToolbar(original,controller.signal,async()=>{
   calls++;
   if(mode==='denied')throw Error('assist_permission');
   if(mode==='missing')return;
   if(mode==='cancel')controller.abort();
   return {png,width:mode==='size'?121:120,height:40,revision:mode==='unstamped'?undefined:'15'};
  });
  if(mode==='aborted'||mode==='cancel')await assert.rejects(result,/assist_cancelled/);
  else if(mode==='denied')await assert.rejects(result,/assist_permission/);
  else assert.equal(await result,mode==='same'?'15':undefined);
  assert.equal(calls,mode==='aborted'?0:1);
  if(!['aborted','missing','denied'].includes(mode))assert.ok(png.every(v=>v===0));
  assert.equal(original.png.toString(),'approved');
 }
});

test('原生后台工具栏证明须有单次成功应答，无结论只读两层，拒绝取消、旧状态和混用网页证明',async()=>{
 const {surface,tree}=await scene('old',20);
 const site=toolbarReceipt(ref,tree,'old:2')!;
 assert.ok(site);
 let proofs=0,reads=0;
 const confirm=(proof:boolean,result:Record<string,unknown>={},mode='fresh')=>{
  const controller=new AbortController();
  return verifiedNavigationObservation({ok:true,executed:1,total:1,...result},ref,surface,click,site,async args=>{
   reads++;
   assert.equal(args.max_depth,2);
   assert.equal(args.include_screenshot,false);
   assert.equal(args.steps,undefined);
   return mode==='stale'?state('old'):state('fresh','显示目录栏',95);
  },{sent:0,at:1,toolbar:true,signal:controller.signal,webInverse:mode==='web'?async()=>true:undefined,
   async toolbarInverse(){
    proofs++;
    if(mode==='abort')controller.abort();
    return proof;
   }});
 };
 for(const invalid of [{ok:false},{executed:0},{executed:2},{failed_step:0},{observation:{}},{screenshot_file_path:'x'}])
  assert.equal(await confirm(true,invalid),false);
 assert.equal(await confirm(true,{},'web'),false);
 assert.deepEqual([proofs,reads],[0,0]);
 assert.equal(await confirm(true),true);
 assert.deepEqual([proofs,reads],[1,0]);
 await assert.rejects(confirm(true,{},'abort'),/assist_cancelled/);
 assert.deepEqual([proofs,reads],[2,0]);
 assert.equal(await confirm(false,{},'stale'),false);
 assert.equal(await confirm(false),true);
 assert.deepEqual([proofs,reads],[4,2]);
});

test('已复核的后台反向按钮在派发前再次重绘，四次新读都相同才允许使用最后一个令牌',async()=>{
 const plan=await scene('basis',1);
 for(const mode of ['ok','moved','changed','stale','foreground','abort','uncertain']){
  const abort=new AbortController();
  const frames=await Promise.all([2,3,3,3,3].map((color,i)=>scene('frame'+i,color,
   mode==='foreground'&&i===4,mode==='changed'&&i===4?'隐藏其他栏':undefined,mode==='moved'&&i===4?25:24)));
  if(mode==='stale')frames[4]=frames[3]!;
  const sent:unknown[]=[];
  let reads=0;
  const run=performWithRecheck(plan.surface,click,abort.signal,async inspect=>{
   const item=frames[reads++]!;
   if(mode==='abort'&&reads===5)abort.abort();
   await inspect(item.surface,async action=>{
    sent.push(actionStep(item.surface,item.tokens,action).args.element_token);
    if(mode==='uncertain')throw Error('assist_effect_unknown');
   });
   return {width:1,height:1,png:Buffer.alloc(3)};
  },undefined,undefined,false,true);
  if(mode==='ok')await run;
  else await assert.rejects(run,mode==='abort'?/cancelled|abort/i:mode==='uncertain'?/assist_effect_unknown/:/assist_changed/,mode);
  assert.equal(reads,5);
  assert.deepEqual(sent,mode==='ok'||mode==='uncertain'?['frame4:2']:[]);
 }
});

test('可逆控件确认和复查使用相同采样路径，标记仅适用于本连接本次画面',async()=>{
 const guard=new AssistImageGuard(),other=new AssistImageGuard();
 const {surface:prompt}=await scene('prompt',10);
 const {surface:live}=await scene('live',10);
 assert.equal(guard.needsStill(prompt,click),false);
 guard.noteStill(prompt);
 assert.equal(guard.needsStill(prompt,click),true);
 assert.equal(guard.needsStill(live,click),false);
 assert.equal(guard.needsStill(prompt,click,true),false);
 assert.equal(other.needsStill(prompt,click),false);
 assert.equal(guard.needsStill(prompt,{action:'focus',id:1}),false);
});

test('整窗网页的后台反向快捷操作在按钮变色后须四次一致，切到前台或换层级中止',async()=>{
 async function web(token:string,r:number,front=false,depth=1){
  const packet=state(token,'展开导航栏');
  Object.assign(packet.elements[1]!,{role:'AXWebArea',depth,frame:{x:0,y:0,w:320,h:180}});
  packet.elements[2]!.depth=depth+1;
  const tree=await readAssistTree(ref,async()=>packet);
  const {width,height}=ref;
  const png=await sharp({create:{width,height,channels:3,background:{r,g:45,b:80}}}).png().toBuffer();
  const {surface,tokens}=voiceSurface(ref.app,tree.title,ref,tree.nodes,png);
  await recordControlRegions(surface,{width,height,png},ref,signal);
  const images=new AssistImageGuard();
  images.noteToolbar(ref,tree,surface,tokens,front,false);
  assert.equal(images.preferToolbar(true,surface,click),false);
  png.fill(0);
  return {surface,tokens};
 }
 const {surface:before}=await web('original',5);
 const play=async(front:boolean,depth:number)=>{
  let reads=0;
  const sent:string[]=[];
  await performWithRecheck(before,click,signal,async inspect=>{
   const i=++reads;
   const {surface,tokens}=await web('read'+i,14,i===3&&front,i===3?depth:1);
   await inspect(surface,async action=>{sent.push(String(actionStep(surface,tokens,action).args.element_token));});
   return {width:1,height:1,png:Buffer.alloc(3)};
  },undefined,undefined,false,true);
  return {reads,sent};
 };
 assert.deepEqual(await play(false,1),{reads:4,sent:['read4:2']});
 await assert.rejects(play(true,1),/assist_changed/);
 await assert.rejects(play(false,2),/assist_changed/);
});
