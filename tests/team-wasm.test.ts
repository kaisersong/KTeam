import assert from 'node:assert/strict';
import {test} from 'node:test';
import {readSelectedPlugin} from '../desktop/plugin-file.js';
import {instructionsForAgent} from '../desktop/plugin-authoring.js';
import {wasmPluginGuide} from '../desktop/wasm-plugin-guide.js';
import {metricText,pageSummary} from '../desktop/renderer/src/plugins/team/model.js';
import type {TeamManifest,TeamView} from '../src/protocol/team-plugins.js';
import {parseComputedPage,parseTeamPlugin} from '../src/plugins/team/manifest.js';
import {TeamWasmRunner} from '../src/plugins/team/wasm-runner.js';
import {inputLimit,moduleLimit} from '../src/plugins/team/wasm-format.js';
import {writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {privateTempDir} from './helpers/private-temp.js';
import {packagedWasm,wasmLibrary} from './helpers/team-wasm.js';

const template=wasmPluginGuide.example;
const view:TeamView=template.contributes.views[0]!;
const run=wasmLibrary();
const manifest:TeamManifest={...template,provider:run};

test('the Agent handoff and native file picker share the same single-file contract',async t=>{
 const dir=privateTempDir(join(tmpdir(),'kteam-blood-'));
 t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const guide=instructionsForAgent('wasm','根据数量计算');
 for(const part of ['根据数量计算','package.blood','main.blood','pack.mjs','manifest.json','wasm32-unknown-unknown',
   'kteam_run_v1','plugin.kteam','bot.header','provider.data'])assert.ok(guide.includes(part));
 assert.ok(!instructionsForAgent('header').includes('kteam_run_v1'));
 const file=join(dir,'estimate.kteam');
 writeFileSync(file,JSON.stringify(manifest));
 const result=parseTeamPlugin(await readSelectedPlugin(file,'team'));
 assert.ok(result.ok);
 assert.deepEqual(result.manifest,manifest);
 await assert.rejects(readSelectedPlugin(file,'shortcut'),/invalid_plugin_file/);
 await assert.rejects(readSelectedPlugin(file,'rows'),/invalid_plugin_file/);
});

test('the manifest separates packaged data, calculation controls, settings and remote reads',()=>{
 const plugin=(p:unknown,v:unknown=view)=>parseTeamPlugin({...manifest,provider:p,contributes:{...manifest.contributes,views:[v]}}).ok;
 assert.ok(plugin({...run,data:{quote:[{price:2}]}}));
 assert.ok(plugin(run,{...view,compute:{...view.compute,onOpen:true}}));
 for(const p of [
  {kind:'local'},{...run,abi:2},{...run,sha256:'0'.repeat(64)},{...run,module:run.module+'\n'},
  {...run,module:'!'},{...run,data:{other:[{ok:1}]}},{...run,data:{quote:[{}]}},
  {...run,data:{quote:[{key:false}]}},{...run,command:'other'},{...run,contract:'vendor.query'},
  packagedWasm(Buffer.alloc(moduleLimit+1)),
 ])assert.ok(!plugin(p));
 for(const changes of [
  {allowImport:true},{rows:[]},{read:'lookup'},{compute:undefined},
  {compute:{...view.compute,inputs:[view.compute!.inputs[0],view.compute!.inputs[0]]}},
  {compute:{...view.compute,onOpen:true,defaults:{units:1}}},
  {compute:{...view.compute,defaults:{units:0}}},{compute:{...view.compute,defaults:{units:1.5}}},
  {compute:{...view.compute,inputs:[{kind:'number',id:'price',label:'数量',min:2,max:1}],defaults:{}}},
  {compute:{...view.compute,defaults:{units:'one'}}},{compute:{...view.compute,defaults:{unknown:1}}},
 ])assert.ok(!plugin(run,{...view,...changes}));
 assert.ok(!parseTeamPlugin({...manifest,actions:[]}).ok);
});

test('result parsing only accepts bounded, typed rows and explicit summary text',()=>{
 const rows=[{name:'金额',amount:29.75}];
 assert.deepEqual(parseComputedPage(view,JSON.stringify({rows})),{ok:true,rows});
 for(const output of [
  '{"rows":[],"rows":[]}', '{"rows":[],"send":"other"}', '[]', '{"rows":null}',
  '{"rows":[{"name":"a","amount":"2"}]}','{"rows":[{"name":"a","amount":2,"html":"other"}]}',
  '{"rows":[{"amount":2}]}','{"rows":[],"message":"\\u202e"}',JSON.stringify({rows:Array(1001).fill(rows[0])}),
 ])assert.throws(()=>parseComputedPage(view,output),/team_wasm_result/);
 const text={...view,columns:undefined};
 assert.throws(()=>parseComputedPage(text,'{"rows":[]}'),/team_wasm_result/);
 assert.equal(parseComputedPage(text,'{"rows":[],"message":"通过"}').message,'通过');
 const summary=pageSummary(view,rows,{text:''},{},new Set(),undefined,{params:{price:4.25,units:7},message:'预估'});
 for(const part of ['4.25','数量','预估','29.75'])assert.ok(summary.includes(part));
 const narrowed=pageSummary(view,rows,{text:'金额'},{},new Set(),undefined,{params:{price:4.25,units:7},message:'全表数据'});
 assert.doesNotMatch(narrowed,/全表数据/);
 const metric=view.sections[0]!;
 assert.ok(metric.kind==='metric');
 assert.equal(metricText(metric,rows,{}),'29.75 元');
 assert.equal(metricText(metric,[],{}),'0 元');
});

test('preflight rejects external imports, start, invalid signatures, integrity drift and oversized memory without running code',async t=>{
 const runner=new TeamWasmRunner();
 t.after(()=>runner.close());
 for(const mode of ['imports','start','missing','badSignature','large'] as const){
  await assert.rejects(runner.run(wasmLibrary(mode)),/team_wasm_invalid/,mode);
 }
 await assert.rejects(runner.run({...run,sha256:'0'.repeat(64)}),/team_wasm_invalid/);
 await assert.rejects(runner.run(packagedWasm(Buffer.from('other'))),/team_wasm_invalid/);
 assert.equal(await runner.run(wasmLibrary('trap')),'checked');
 assert.equal(await runner.run(wasmLibrary('spin')),'checked');
});

test('fresh instances bound memory, reject traps, bad spans and malformed UTF-8, and recover after a timeout',async t=>{
 const runner=new TeamWasmRunner();
 t.after(()=>runner.close());
 const input='{"abi":1,"view":"quote","values":{"units":7},"rows":[]}';
 assert.equal(await runner.run(wasmLibrary('echo'),input),input);
 const output=await runner.run(wasmLibrary('grow'),input);
 assert.equal(parseComputedPage(view,output).rows[0]!.amount,29.75);
 for(const mode of ['overlap','trap','length'] as const)await assert.rejects(runner.run(wasmLibrary(mode),input),/team_wasm_failed/);
 await assert.rejects(runner.run(wasmLibrary('normal',Buffer.from([0xff])),input),/team_wasm_result/);
 await assert.rejects(runner.run(run,'x'.repeat(inputLimit+1)),/team_plugin_fields/);
 await assert.rejects(runner.run(wasmLibrary('spin'),input),/team_wasm_timeout/);
 assert.equal(await runner.run(run,input),output);
});

test('cancellation frees capacity, and owner shutdown stops every outstanding calculation',async()=>{
 const runner=new TeamWasmRunner(),controller=new AbortController();
 const active=Promise.all(Array.from({length:4},(_,i)=>assert.rejects(
  runner.run(wasmLibrary('spin'),'{}',i?undefined:controller.signal),/team_plugin_changed/)));
 await assert.rejects(runner.run(run,'{}'),/team_wasm_busy/);
 controller.abort();
 runner.close();
 await active;
 await assert.rejects(runner.run(run,'{}'),/team_plugin_changed/);
});
