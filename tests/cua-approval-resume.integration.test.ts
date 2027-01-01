import assert from 'node:assert/strict';
import {mkdirSync,readFileSync,rmSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {test,type TestContext} from 'node:test';
import {createHarness} from '../src/runtime/harness.js';
import {sharedRuntime} from '../src/runtime/native.js';
import {IntegrationSettings} from '../src/service/integration-settings.js';
import {connectDriver,driver,guardTools} from '../desktop/assist-connection.js';
import {privateTempDir} from './helpers/private-temp.js';

function fixture(t:TestContext,native=false){
 const root=privateTempDir(join(tmpdir(),'kteam-window-resume-'));
 const config=join(root,'config'),workspace=join(root,'workspace'),calls=join(root,'calls');
 const previous=process.env.KTEAM_MODEL_CONFIG_DIR;
 t.after(()=>{
  if(previous===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=previous;
  rmSync(root,{recursive:true,force:true});
 });
 mkdirSync(config);mkdirSync(workspace);
 process.env.KTEAM_MODEL_CONFIG_DIR=config;
 const driver=native?{command:'/Applications/CuaDriver.app/Contents/MacOS/cua-driver',args:['mcp']}:
  {command:process.execPath,args:[resolve('tests/fixtures/cua-session-sentinel.mjs'),calls]};
 writeFileSync(join(config,'integrations.json'),JSON.stringify({memory:{enabled:false},cua:{enabled:true,...driver}}));
 const scope={root:join(root,'host'),roomId:'room',botId:'member',bindingRevision:1,fingerprint:'fixture',profileRevision:1};
 const signal=AbortSignal.timeout(60000),prompts:string[]=[];
 async function run(ownerId:string,input:Record<string,unknown>,override:Partial<typeof scope>={},approved=true){
  if(native)assert.equal(input.action,'capture');
  const harness=await createHarness({workspace,scope:{...scope,...override},signal,assertCurrent:async()=>{},
   toolApprovalPort:{ownerId},onPrompt:async(name,args)=>{
    assert.equal(name,'kteam_computer_use');
    assert.deepEqual(args,input);
    prompts.push(name);return approved;
   }});
  const owner=await harness.prepare!({getModelName:()=> 'fixture'},'fixture','fixture',[]);
  try{return await owner.runOwned(()=>owner.registry.executeTool('kteam_computer_use',input,{signal}));}
  finally{await owner.close();}
 }
 return {run,prompts,calls};
}

test('custom macOS drivers keep the original MCP transport without caller labels or replay',
 {skip:process.platform!=='darwin'},async t=>{
 const {run,prompts,calls}=fixture(t);
 const address={pid:1234,window_id:'88'},capture={action:'capture',...address,session:'caller'};
 assert.match(await run('job-one',capture),/s00000001:9/);
 const click={action:'click',...address,element_token:'s00000001:9',capture_after:true,session:'another'};
 assert.doesNotMatch(await run('job-one',click,{},false),/dispatched/);
 const raw=await run('job-one',click);
 assert.match(raw,/dispatched/);
 const receipt=JSON.parse(raw);
 assert.equal(receipt.effect,'blocked');
 assert.equal(receipt.code,'computer_effect_unknown');
 assert.equal(receipt.retryable,false);
 const rows=readFileSync(calls,'utf8').trim().split('\n').map(line=>JSON.parse(line));
 assert.deepEqual(rows.map(row=>row.name),['get_window_state','click','get_window_state']);
 assert.equal(prompts.length,3);
 assert.notEqual(rows[0].pid,rows[1].pid);
 assert.equal(rows[1].args.element_token,click.element_token);
 for(const row of rows)assert.equal(row.args.session,undefined);
});

// Opt-in with the PID and window ID of a designated test window. No input is sent.
const probe=process.platform==='darwin'&&process.env.KTEAM_CUA_SESSION_PROBE==='1';
test('原生驱动可在隔离设置开启、重复检查、重新连接和关闭，协作仅观察指定测试窗口',
 {skip:!probe},async t=>{
 const config=privateTempDir(join(tmpdir(),'kteam-window-settings-'));
 const previous=process.env.KTEAM_MODEL_CONFIG_DIR;
 const api=new IntegrationSettings();
 t.after(async()=>{
  await api.close();
  if(previous===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=previous;
  rmSync(config,{recursive:true,force:true});
 });
 process.env.KTEAM_MODEL_CONFIG_DIR=config;
 assert.equal((await sharedRuntime()).getConfigDir(),config);
 const initial=await api.view();
 assert.ok(initial.cuaDriver);
 assert.equal(initial.settings.cua.enabled,false);
 const expectedRevision=initial.revision;
 const check=await api.controlCua({action:'inspect',expectedRevision});
 assert.ok('cuaStatus' in check&&check.cuaStatus?.readiness==='ready');
 assert.equal(check.revision,expectedRevision);
 const enabled=await api.controlCua({action:'enable',expectedRevision});
 assert.ok('settings' in enabled&&enabled.settings.cua.enabled);
 assert.deepEqual(enabled.settings.cua.args,['mcp']);
 const revision=enabled.revision;
 await assert.rejects(api.controlCua({action:'disable',expectedRevision}),/integration_changed/);
 const again=await api.controlCua({action:'enable',expectedRevision:revision});
 assert.ok('revision' in again&&again.revision===revision);
 const report=await api.test({kind:'cua',expectedRevision:revision});
 assert.ok(report.ok&&report.tools.includes('get_window_state')&&report.tools.includes('click'));
 const pid=Number(process.env.KTEAM_CUA_PROBE_PID),window_id=Number(process.env.KTEAM_CUA_PROBE_WINDOW);
 assert.ok(Number.isSafeInteger(pid)&&pid>0&&Number.isSafeInteger(window_id)&&window_id>0);
 const signal=AbortSignal.timeout(16000);
 const {command,version}=await driver(signal);
 const connection=await connectDriver(command,signal,version,false);
 try{
  const call=await guardTools(connection.client,signal);
  const {data}=await call('get_window_state',{pid,window_id,tree_format:'elements',include_screenshot:false,max_elements:2000});
  assert.equal(data.pid,pid);
  assert.equal(data.window_id,window_id);
  assert.ok(Array.isArray(data.elements)&&data.elements.length>0);
  const image=await call('get_window_state',{pid,window_id,display_only:true,include_accessibility_tree:false,screenshot_format:'png',max_dimension:512});
  assert.equal(image.data.pid,pid);
  assert.equal(image.data.window_id,window_id);
  assert.ok(image.content.some(row=>row.type==='image'&&row.data));
  assert.equal((await call('get_recording_state',{})).data.enabled,false);
 }finally{await connection.close();}
 await api.controlCua({action:'disable',expectedRevision:revision});
 assert.equal((await api.view()).settings.cua.enabled,false);
});

test('a signed macOS driver retains only the current job and binding across approval reconnects',
 {skip:!probe},async t=>{
 const {run}=fixture(t,true);
 const pid=Number(process.env.KTEAM_CUA_PROBE_PID),window_id=process.env.KTEAM_CUA_PROBE_WINDOW;
 assert.ok(Number.isSafeInteger(pid)&&pid>0&&window_id&&/^[1-9]\d*$/.test(window_id));
 const capture={action:'capture',pid,window_id,query:'设置',max_depth:5,session:'caller'};
 async function observe(job:string,override={},session='caller'){
  const raw=await run(job,{...capture,session},override);
  assert.ok(!raw.includes('_b64')&&raw.length<20000);
  const data=JSON.parse(raw).result.structuredContent;
  assert.match(data.snapshot_id,/^s[0-9a-f]{8}$/);
  return data;
 }
 const first=await observe('one');
 for(const other of [await observe('two'),await observe('one',{bindingRevision:2}),await observe('one',{roomId:'elsewhere'}),
  await observe('one',{botId:'other'}),await observe('one',{profileRevision:2})]){
  assert.ok(!other.invalidated_snapshot_ids?.includes(first.snapshot_id));
 }
 // A matching tree diff is insufficient. Only the original session can retire its prior target.
 const last=await observe('one',{},'different');
 assert.deepEqual(last.invalidated_snapshot_ids,[first.snapshot_id]);
});
