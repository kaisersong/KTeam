import assert from 'node:assert/strict';
import {getEventListeners} from 'node:events';
import {existsSync,mkdtempSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {setTimeout as delay} from 'node:timers/promises';
import {VoiceWindowProof} from '../desktop/voice-window-proof.js';

const target={pid:123,window:456};
const entry=['conversationEntry','123','456','AXTextArea','-90','20','400','110'];
const title=['conversationTitle','123','456','-19.5','20','53','26','a'.repeat(64)];
const search=['searchEntry','123','456','AXTextField','8','20','220','40'];
const source=['controlSource'];
const windowInfo={...target,app:'邮件',stamp:'instance',bundle:'org.example.inbox',title:'窗口\n标题',
 x:-120,y:0,width:1024,height:680};
const binding=()=>Buffer.from(JSON.stringify(windowInfo));
const rejected={message:'assist_capture'};
const unix={skip:process.platform==='win32'};

// A real child checks the protocol and window binding. It has no AX access.
function fixture(t:TestContext){
 const root=mkdtempSync(join(tmpdir(),'kteam-proof-'));
 t.after(()=>rmSync(root,{recursive:true,force:true}));
 return (mode:string)=>{
  const path=join(root,mode+'.cjs');
  const script=[
   '#!/usr/bin/env node',
   'const fs=require("node:fs"),assert=require("node:assert/strict");',
   'const mode='+JSON.stringify(mode)+';',
   'assert.deepEqual(process.argv.slice(2),["--assist","conversation-proofs","123","456"]);',
   // Publish readiness atomically so cancellation cannot preempt the PID write.
   'fs.writeFileSync(__filename+".starting",String(process.pid),{flag:"wx"});',
   'fs.linkSync(__filename+".starting",__filename+".pid");',
   'const info='+JSON.stringify(windowInfo)+';',
   'const out=bytes=>process.stdout.write(bytes);',
   'let n=0;',
   'require("node:readline").createInterface({input:process.stdin}).on("line",line=>{',
   ' const {seq,args,binding}=JSON.parse(line);',
   ' assert.equal(seq,++n);',
   ' const control=args[0]==="controlSource";',
   ' if(control)assert.deepEqual(binding,info);',
   ' else{assert.equal(binding,undefined);assert.deepEqual(args.slice(1,3),["123","456"]);}',
   ' if(mode==="normal"&&seq===1)assert.ok(control);',
   ' const value=control?{source:"verified"}:{windows:[{...info,frontmost:true,kind:args[0]}]};',
   ' const encode=(value,id=seq)=>JSON.stringify({seq:id,value})+"\\n";',
   ' const lineOut=encode(value);',
   ' switch(mode){',
   '  case "wait":case "cancel":case "close":case "overlap":return;',
   '  case "bad-seq":return out(encode(value,seq+1));',
   '  case "repeat":return out(encode(value,1));',
   '  case "extra":return out(lineOut+lineOut);',
   '  case "failed":return out(encode({failed:true}));',
   '  case "wrong-shape":return out(encode([]));',
   '  case "other":return out(encode({windows:[{pid:123,window:987}]}));',
   '  case "swapped":return out(encode({source:"verified"}));',
   '  case "denied":return out(encode({permission:false}));',
   '  case "empty":return out(encode({windows:[]}));',
   '  case "bad-json":return out("private detail\\n");',
   '  case "bad-utf8":return out(Buffer.from([255,10]));',
   '  case "overflow":return out("中".repeat(350000));',
   '  case "incomplete":out(lineOut.slice(0,-1));process.exit(1);break;',
   '  default:{',
   '   const bytes=Buffer.from(lineOut),at=bytes.indexOf("窗")+1;',
   '   if(!at)return out(bytes);',
   '   out(bytes.subarray(0,at));setTimeout(()=>out(bytes.subarray(at)),8);',
   '  }',
   ' }',
   '});'
  ].join('\n');
  writeFileSync(path,script,{mode:0o700});
  const controller=new AbortController();
  const reader=new VoiceWindowProof(path,target,controller.signal);
  t.after(()=>reader.close());
  const pid=path+'.pid';
  const started=async()=>{
   for(let i=0;i<200&&!existsSync(pid);i++)await delay(10);
   assert.ok(existsSync(pid));
  };
  const stopped=async()=>{
   assert.equal(getEventListeners(controller.signal,'abort').length,0);
   const child=Number(readFileSync(pid,'utf8'));
   assert.ok(Number.isSafeInteger(child)&&child>0);
   for(let i=0;i<200;i++){
    try{process.kill(child,0);}
    catch(err){assert.equal((err as NodeJS.ErrnoException).code,'ESRCH');return;}
    await delay(10);
   }
   assert.fail('只读进程未退出');
  };
  return {reader,controller,started,stopped,pid};
 };
}

test('同一窗口串行复用进程，保留中文分片、负坐标和原生权限结果',unix,async t=>{
 const create=fixture(t);
 const {reader,stopped}=create('normal');
 for(const args of [title,entry,search]){
  const original=binding();
  assert.deepEqual(await reader.read(source,original),{source:'verified'});
  assert.deepEqual(original,binding());
  assert.deepEqual(await reader.read(args),{windows:[{...windowInfo,frontmost:true,kind:args[0]}]});
 }
 reader.close();reader.close();
 await stopped();
 await assert.rejects(reader.read(title),rejected);
 for(const [mode,expected] of [['denied',{permission:false}],['empty',{windows:[]}]] as const){
  const {reader,stopped}=create(mode);
  assert.deepEqual(await reader.read(search),expected);
  reader.close();
  await stopped();
 }
});

test('拒绝额外命令、跨窗、错误参数、畸形绑定及超长输入，发送前终止',unix,async t=>{
 const create=fixture(t);
 const bad:[string[],Buffer?][]=[
  [['capture']],[[...source,'list'],binding()],[['fieldEntry',...entry.slice(1)]],
  [[...entry,'list']],[['conversationEntry','124',...entry.slice(2)]],
  [['searchEntry','123','457',...search.slice(3)]],[['searchEntry',...entry.slice(1)]],
  [[...title.slice(0,-1),'非摘要']],[[...entry.slice(0,4),'NaN',...entry.slice(5)]],[[...entry.slice(0,-1),'0']],
  [entry,binding()],[source],[source,Buffer.from('{private')],[source,Buffer.from('null')],
  [source,Buffer.from('{"pid":123,"window":457}')],
  [source,Buffer.from(JSON.stringify({...target,title:'中'.repeat(350000)}))]
 ];
 for(const [i,[args,data]] of bad.entries()){
  const {reader,pid}=create('invalid'+i);
  await assert.rejects(reader.read(args,data),rejected);
  await assert.rejects(reader.read(entry),rejected);
  assert.equal(existsSync(pid),false);
 }
 const {reader,stopped}=create('invalid-after-read');
 await reader.read(title);
 await assert.rejects(reader.read(['controlFront']),rejected);
 await stopped();
});

test('回执错序、重复、跨窗、非法字节或超限后只允许下一次操作创建新进程',unix,async t=>{
 const create=fixture(t);
 for(const mode of ['bad-seq','repeat','extra','wrong-shape','failed','other','swapped','bad-json','bad-utf8','overflow','incomplete']){
  const {reader,stopped}=create(mode);
  if(mode==='repeat')await reader.read(title);
  await assert.rejects(reader.read(search),rejected,mode);
  await assert.rejects(reader.read(entry),rejected,mode);
  await stopped();
 }
 const fresh=create('fresh');
 assert.deepEqual(await fresh.reader.read(source,binding()),{source:'verified'});
 fresh.reader.close();
 await fresh.stopped();
});

test('取消、主动关闭、并发请求、丢失进程及超时均终止原请求与管道',unix,async t=>{
 const create=fixture(t);
 const early=create('early');
 early.controller.abort();
 await assert.rejects(early.reader.read(title),{message:'assist_cancelled'});
 assert.equal(existsSync(early.pid),false);
 const missing=new VoiceWindowProof(early.pid,target,new AbortController().signal);
 await assert.rejects(missing.read(entry),rejected);
 for(const mode of ['cancel','close','overlap','wait']){
  const {reader,controller,started,stopped}=create(mode);
  const failure=mode==='cancel'?{message:'assist_cancelled'}:rejected;
  const waiting=assert.rejects(reader.read(entry),failure);
  await started();
  if(mode==='cancel')controller.abort();
  if(mode==='close')reader.close();
  if(mode==='overlap')await assert.rejects(reader.read(title),failure);
  await waiting;
  await assert.rejects(reader.read(search),failure);
  await stopped();
 }
});
