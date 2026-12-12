import assert from 'node:assert/strict';
import {test} from 'node:test';
import {execFileSync} from 'node:child_process';
import {existsSync,mkdtempSync,mkdirSync,realpathSync,rmSync,symlinkSync,writeFileSync,linkSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createHarness} from '../src/runtime/harness.js';
import {sharedRuntime} from '../src/runtime/native.js';
import {workspaceJsonQuery} from '../src/service/workspace-json-query.js';
import {directoryGrantAccess} from '../src/service/directory-access.js';
import {pythonDocumentDisplayFacts} from '../src/protocol/operation-inspection.js';
import {pythonJsonQuery} from '../src/protocol/python-json-query.js';

const query=(path:string)=>[
 "python3 - <<'EOF'",'import json','p="'+path+'"','d=json.load(open(p))',
 'print("cwd:",d.get("cwd"))','msgs=d.get("messages",[])','print("msgs:",len(msgs))',
 'for i,m in enumerate(msgs):','    s=json.dumps(m,ensure_ascii=False)',
 '    if "示例" in s:','        print(i,m.get("role"))','        print(s[:3000])','EOF',
].join('\n');

test('literal JSON input is visible in a Python review, dynamic or mixed scripts remain unclassified',()=>{
 const path='/example/other/snapshot.json',command=query(path);
 assert.equal(pythonDocumentDisplayFacts({command},'/work')?.[0]?.target,path);
 for(const bad of [command+'\ntouch other',command.replace('open(p)','open(p,"w")'),command.replace('open(p)','open(prefix+p)'),command.replace('import json','import json,os'),command.replace('msgs=','open("other")\nmsgs='),query('../snapshot.json')])
  assert.equal(pythonJsonQuery(bad,'/work'),undefined);
});

test('managed workspace JSON reads run in isolation without prompts; sibling sessions, links and mutations stay out',
 {skip:process.platform!=='darwin'||!existsSync('/usr/bin/sandbox-exec')},async t=>{
 const root=realpathSync(mkdtempSync(join(tmpdir(),'kteam-json-'))),space=join(root,'space'),workspace=join(space,'member');
 const old=process.env.KTEAM_RUNTIME_ENTRY;
 let registry:any;
 try{
  process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
  mkdirSync(workspace,{recursive:true});
  const path=join(space,'sample.json'),other=join(root,'other.json');
  writeFileSync(path,JSON.stringify({messages:[{role:'user',text:'示例'}]}));
  writeFileSync(other,'{"private":true}');
  symlinkSync(other,join(workspace,'alias.json'));linkSync(other,join(workspace,'linked.json'));
  writeFileSync(join(workspace,'json.py'),'raise Exception("shadow import")');
  const core=await sharedRuntime(),access=directoryGrantAccess(core,space);
  const command=query(path);
  const plan=workspaceJsonQuery(command,workspace,access,undefined,()=>true);
  if(!['/Library/Developer/CommandLineTools','/Applications/Xcode.app/Contents/Developer'].some(base=>existsSync(join(base,'Library/Frameworks/Python3.framework/Versions/Current/Resources/Python.app/Contents/MacOS/Python')))){t.skip('Apple Python not installed');return;}
  assert(plan);
  for(const target of [other,'alias.json','linked.json'])
   assert.equal(workspaceJsonQuery(query(target),workspace,access,undefined,()=>true),undefined);
  const result=execFileSync(plan.command,plan.args,{cwd:workspace,env:plan.env,encoding:'utf8',input:[
   'import os,socket','for op in [lambda: open("'+other+'"),lambda: open("escaped","w"),lambda: socket.socket().bind(("127.0.0.1",0))]:',
   '    try: op()','    except OSError: continue','    raise Exception("unconfined")','print("confined")',
  ].join('\n')});
  assert.match(result,/confined/);
  let prompts=0;
  const harness=await createHarness({workspace,defaultWorkspaceRoot:space,signal:AbortSignal.timeout(20000),assertCurrent:async()=>{},onPrompt:async()=>{prompts++;return false;}});
  registry=new core.ToolRegistry(harness.registryOptions,harness.tools);
  for(const denied of [other,'alias.json','linked.json'])
   assert.notEqual(await harness.registryOptions.permissionManager.check('bash',{command:query(denied),workdir:workspace}),'allow');
  assert.equal(await harness.registryOptions.permissionManager.check('bash',{command,workdir:workspace}),'allow');
  for(let i=0;i<2;i++){
   const output=await registry.executeTool('bash',{command,workdir:workspace});
   assert.match(output,/示例/);
  }
  assert.equal(prompts,0);
 }finally{
  registry?.dispose();
  if(old===undefined)delete process.env.KTEAM_RUNTIME_ENTRY;else process.env.KTEAM_RUNTIME_ENTRY=old;
  rmSync(root,{force:true,recursive:true});
 }
});
