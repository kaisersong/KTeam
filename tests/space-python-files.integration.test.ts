import {execFileSync} from "node:child_process";
import assert from 'node:assert/strict';
import {existsSync,linkSync,mkdirSync,readFileSync,renameSync,rmSync,symlinkSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test,type TestContext} from 'node:test';
import {createHarness} from '../src/runtime/harness.js';
import {sharedRuntime} from '../src/runtime/native.js';
import {TeamStore} from '../src/service/team-store.js';
import {ToolPermissions} from '../src/service/tool-permissions.js';
import {privateTempDir} from './helpers/private-temp.js';

const unpack=[
 "python3 - <<'EOF'",
 'import email,re,html',
 'from email import policy',
 "msg=email.message_from_binary_file(open('page.mhtml','rb'), policy=policy.default)",
 'for p in msg.walk():',
 "    if p.get_content_type() == 'text/html':",
 "        doc=p.get_payload(decode=True).decode('utf-8','replace')",
 "        open('page.html','w').write(doc)",
 "        open('page.txt','w').write(html.unescape(re.sub(r'<[^>]+>', '', doc)))",
 '        break',
 'EOF',
 "wc -l page.txt; sed -n '1,140p' page.txt",
].join('\n');

const copyText=[
 "python3 - <<'EOF'",
 "data=open('input.txt','r').read()",
 "open('fresh.txt','w').write(data)",
 'EOF',
].join('\n');

const mac={skip:process.platform!=='darwin'||!existsSync('/usr/bin/sandbox-exec')||
 !['/Library/Developer/CommandLineTools','/Applications/Xcode.app/Contents/Developer'].some(base=>
  existsSync(join(base,'Library/Frameworks/Python3.framework/Versions/Current/Resources/Python.app/Contents/MacOS/Python')))};

async function fixture(t:TestContext){
 const root=privateTempDir(join(tmpdir(),'kteam-space-python-')),space=join(root,'space'),workspace=join(space,'member');
 const config=join(root,'config'),prior=process.env.KTEAM_MODEL_CONFIG_DIR;
 mkdirSync(workspace,{recursive:true});mkdirSync(config);
 process.env.KTEAM_MODEL_CONFIG_DIR=config;
 const store=new TeamStore(root);
 t.after(()=>{
  store.close();
  if(prior===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=prior;
  rmSync(root,{recursive:true,force:true});
 });
 const core=await sharedRuntime(),prompts:string[]=[];
 const context={workspace,defaultWorkspaceRoot:space,signal:AbortSignal.timeout(30000),assertCurrent:async()=>{},
  permissions:{botId:'member',bindingRevision:1,store:new ToolPermissions(store)},
  onPrompt:async(name:string)=>{prompts.push(name);return false;}};
 const harness=await createHarness(context),registry=new core.ToolRegistry(harness.registryOptions,harness.tools);
 t.after(()=>registry.dispose());
 const file=(name:string)=>join(workspace,name);
 const request=(command:string)=>({command,workdir:workspace});
 writeFileSync(file('input.txt'),'ordinary text\n');
 return {root,config,file,request,context,registry,pm:harness.registryOptions.permissionManager,prompts};
}

test('Space extracts a local MIME page and previews the real outputs without prompting or importing a workspace module',mac,async t=>{
 const {file,request,pm,registry,prompts,context}=await fixture(t);
 const doc='<h1>练习 &amp; 示例</h1>\n<p>第二行</p>\n',plain='练习 & 示例\n第二行\n';
 const page=[
  'MIME-Version: 1.0','Content-Type: multipart/related; boundary="fixture"','',
  '--fixture','Content-Type: text/html; charset=utf-8','Content-Transfer-Encoding: base64','',
  Buffer.from(doc).toString('base64'),'--fixture--','',
 ].join('\r\n');
 writeFileSync(file('page.mhtml'),page);
 writeFileSync(file('email.py'),'raise Exception("shadowed email")');
 writeFileSync(file('page.html'),'old html');
 writeFileSync(file('page.txt'),'old text');
 for(let i=0;i<2;i++){
  assert.equal(await pm.check('bash',request(unpack)),'allow');
  const output=await registry.executeTool('bash',request(unpack));
  assert.match(output,/\b2\s+page\.txt/);
  assert.ok(output.includes(plain.trim()),output);
  assert.equal(readFileSync(file('page.html'),'utf8'),doc);
  assert.equal(readFileSync(file('page.txt'),'utf8'),plain);
  assert.equal(readFileSync(file('page.mhtml'),'utf8'),page);
 }
 assert.equal(await pm.check('bash',request(copyText)),'allow');
 await registry.executeTool('bash',request(copyText));
 assert.equal(readFileSync(file('fresh.txt'),'utf8'),'ordinary text\n');
 assert.match(await registry.executeTool('read',{file_path:file('fresh.txt')}),/ordinary text/);
 await registry.executeTool('write',{file_path:file('fresh.txt'),content:'ordinary overwrite'});
 assert.equal(readFileSync(file('fresh.txt'),'utf8'),'ordinary overwrite');
 assert.deepEqual(prompts,[]);
 assert.deepEqual(context.permissions.store.list(),[]);
});

test('Space file scripts cannot inherit access to unrelated, sensitive or linked files or bypass deny rules',mac,async t=>{
 const {root,config,file,request,context,pm}=await fixture(t);
 const outside=join(root,'outside.txt');
 writeFileSync(outside,'protected');
 writeFileSync(file('.env'),'fixture');
 writeFileSync(file('Secrets.json'),'fixture');
 symlinkSync(outside,file('alias.txt'));
 linkSync(outside,file('hard.txt'));
 for(const path of [outside,'../../outside.txt','.env','Secrets.json','alias.txt','hard.txt']){
  for(const operand of ['input.txt','fresh.txt']){
   const command=copyText.replace(operand,path);
   assert.notEqual(await pm.check('bash',request(command)),'allow',command);
  }
 }
 for(const command of [
  copyText.replace('data=',"import socket\nsocket.create_connection(('127.0.0.1',1))\ndata="),
  copyText.replace('data=',"import os\nos.remove('input.txt')\ndata="),
  copyText.replace("open('fresh.txt'",'open(data'),
  copyText+'\nrm -f input.txt',
  copyText+'\ncat "'+outside+'"',
  copyText+"\nsed -n '1,140p' "+outside,
  copyText+'\nwc -l fresh.txt > ../escape.txt',
 ]){
  assert.notEqual(await pm.check('bash',request(command)),'allow',command);
 }
 assert.notEqual(await pm.check('bash',{command:copyText,workdir:root}),'allow');
 const detached=await createHarness({...context,defaultWorkspaceRoot:undefined});
 assert.notEqual(await detached.registryOptions.permissionManager.check('bash',request(copyText)),'allow');
 writeFileSync(join(config,'settings.json'),JSON.stringify({permissions:{deny:['bash:python3 *']}}));
 const denied=await createHarness(context);
 assert.equal(await denied.registryOptions.permissionManager.check('bash',request(copyText)),'deny');
 assert.equal(readFileSync(outside,'utf8'),'protected');
 assert.equal(existsSync(file('fresh.txt')),false);
});

const tableQuery=[
 "python3 - <<'PY'",
 'import re,html',
 "doc=open('table.html',encoding='utf-8').read()",
 "for row in re.findall(r'<tr[^>]*>(.*?)</tr>',doc,re.S|re.I):",
 "    cells=re.findall(r'<td[^>]*>(.*?)</td>',row,re.S|re.I)",
 "    print(' | '.join(html.unescape(re.sub(r'<[^>]+>', '', cell)).strip() for cell in cells))",
 'PY',
].join('\n');

test('Space reads HTML table cells and prints decoded text without requiring write access',mac,async t=>{
 const {file,request,context,prompts,pm,registry,config}=await fixture(t);
 const source='<table><tr><td><b>样例</b></td><td>A &amp; B</td></tr>\n<TR><TD>次行</TD><TD>2</TD></TR></table>';
 writeFileSync(file('table.html'),source);
 assert.equal(await pm.check('bash',request(tableQuery)),'allow');
 const output=await registry.executeTool('bash',request(tableQuery));
 assert.equal(output.trim(),'样例 | A & B\n次行 | 2');
 assert.equal(readFileSync(file('table.html'),'utf8'),source);
 assert.deepEqual(prompts,[]);
 for(const disabled of ['read','write']){
  writeFileSync(join(config,'integrations.json'),JSON.stringify({tools:{disabled:[disabled],descriptions:{}}}));
  const policy=(await createHarness(context)).registryOptions.permissionManager;
  assert.equal(await policy.check('bash',request(copyText)),'deny',disabled);
  assert.equal(await policy.check('bash',request(tableQuery)),disabled==='read'?'deny':'allow',disabled);
 }
 assert.equal(existsSync(file('fresh.txt')),false);
});

test('Space file scripts respect explicit questions about inputs, output paths and preview commands',mac,async t=>{
 const {file,request,context,config}=await fixture(t);
 const core=await sharedRuntime();
 for(const [action,target,command] of [
  ['tool','read',copyText],
  ['file',file('fresh.txt'),copyText],
  ['terminal','wc -l fresh.txt',copyText+'\nwc -l fresh.txt'],
 ] as const){
  writeFileSync(join(config,'integrations.json'),JSON.stringify({approval:{mode:'auto-review',rules:[
   {id:'confirm',action,target,decision:'ask'},
  ]}}));
  const asked:boolean[]=[];
  const harness=await createHarness({...context,onPrompt:async(_name,_input,meta)=>{asked.push(meta.customAsk);return false;}});
  const registry=new core.ToolRegistry(harness.registryOptions,harness.tools);
  try{
   assert.equal(await harness.registryOptions.permissionManager.check('bash',request(command)),'prompt',action);
   assert.match(await registry.executeTool('bash',request(command)),/已取消: bash/);
   assert.deepEqual(asked,[true]);
   assert.equal(existsSync(file('fresh.txt')),false);
  }finally{registry.dispose();}
 }
});

test('a failed Space script cannot publish a partial file or overwrite an earlier result',mac,async t=>{
 const {file,request,pm,registry,prompts}=await fixture(t);
 const command=copyText.replace('\nEOF',"\nopen('existing.txt','w').write(data)\nint('invalid')\nEOF");
 writeFileSync(file('existing.txt'),'keep');
 assert.equal(await pm.check('bash',request(command)),'allow');
 const failure=await registry.executeTool('bash',request(command));
 assert.match(failure,/Error:|ValueError|失败/);
 assert.equal(existsSync(file('fresh.txt')),false);
 assert.equal(readFileSync(file('existing.txt'),'utf8'),'keep');
 assert.deepEqual(prompts,[]);
});

test('a literal directory change stays in the current Space and isolated helpers can only read admitted files',mac,async t=>{
 const {file,request,pm,registry,prompts,root}=await fixture(t);
 const shared=join(root,'space','another member');
 mkdirSync(shared);
 writeFileSync(join(shared,'source.html'),'<td>Sample &amp; test</td>');
 const query=[
  'cd "'+shared+'" && python3 - <<\'EOF\'',
  'import re,html',
  "s=open('source.html',encoding='utf-8',errors='ignore').read()",
  'def text(x):',
  "    return html.unescape(re.sub(r'<[^>]+>','',x))",
  "print(text(s))",
  'EOF',
 ].join('\n');
 assert.equal(await pm.check('bash',request(query)),'allow');
 assert.equal((await registry.executeTool('bash',request(query))).trim(),'Sample & test');
 symlinkSync(shared,file('link'));
 for(const change of [root,file('link'),'$(pwd)','../another member']){
  assert.notEqual(await pm.check('bash',request(query.replace(shared,change))),'allow');
 }
 assert.notEqual(await pm.check('bash',request(query.replace(' && ','; touch x; '))),'allow');
 assert.deepEqual(prompts,[]);
});

function sourceQuery(directory:string){
 return [
  "cd "+directory+" && python3 - <<'EOF'",
  'import re',
  "lines=open('src/service/tool-approvals.ts',encoding='utf-8').read().split('\\n')",
  'for n,toks in [(298,["reason:\'aborted\'","\'aborted\'","\'expired\'","reason:\'expired\'"]),(346,["scope_changed","tool_command_changed"])]:',
  '    s=lines[n-1]',
  "    print('LINE',n,'len',len(s))",
  '    for t in toks:',
  '        for m in re.finditer(re.escape(t),s):',
  '            a=max(0,m.start()-110); b=min(len(s),m.end()+110)',
  "            print('  ...',s[a:b].replace('\\n',' '),'...')",
  '            break',
  'EOF',
 ].join('\n');
}

test('Space reads source excerpts in a member project without executing the original shell',mac,async t=>{
 const {file,request,pm,registry,prompts,context,config}=await fixture(t);
 const project=file('project'),source=join(project,'src/service/tool-approvals.ts');
 mkdirSync(join(project,'src/service'),{recursive:true});
 writeFileSync(file('re.py'),'raise Exception("workspace module")');
 const command=sourceQuery(project);
 for(const reason of ['aborted','expired']){
  const lines=Array<string>(346).fill('');
  lines[297]="reason:'"+reason+"'";
  lines[345]='scope_changed';
  writeFileSync(source,lines.join('\n'));
  assert.equal(await pm.check('bash',request(command)),'allow');
  const output=await registry.executeTool('bash',request(command));
  assert.match(output,/LINE 298 len/);
  assert.ok(output.includes(lines[297]!),output);
  assert.match(output,/LINE 346 len 13\n\s*\.\.\. scope_changed \.\.\./);
 }
 assert.deepEqual(prompts,[]);
 assert.deepEqual(context.permissions.store.list(),[]);
 writeFileSync(join(config,'integrations.json'),JSON.stringify({approval:{mode:'auto-review',rules:[
  {id:'confirm-source',action:'tool',target:'read',decision:'ask'},
 ]}}));
 const asked=await createHarness(context);
 assert.equal(await asked.registryOptions.permissionManager.check('bash',request(command)),'prompt');
 writeFileSync(join(config,'integrations.json'),JSON.stringify({tools:{disabled:['read'],descriptions:{}}}));
 const denied=await createHarness(context);
 assert.equal(await denied.registryOptions.permissionManager.check('bash',request(command)),'deny');
});

test('nested Space Python reads stay in the session workspace and cannot add effects',mac,async t=>{
 const {root,file,request,pm}=await fixture(t);
 const project=file('project'),other=join(root,'space','other');
 const name='src/service/tool-approvals.ts',command=sourceQuery(project);
 for(const directory of [project,other]){
  mkdirSync(join(directory,'src/service'),{recursive:true});
  writeFileSync(join(directory,name),'protected');
 }
 const service=join(project,'src/service');
 for(const target of ['.env','Secrets.json','backup.pem'])writeFileSync(join(service,target),'protected');
 symlinkSync(service,join(project,'linked'));
 symlinkSync(join(other,name),join(service,'alias.ts'));
 writeFileSync(join(other,'hard.ts'),'protected');
 linkSync(join(other,'hard.ts'),join(service,'hard.ts'));
 assert.notEqual(await pm.check('bash',{workdir:other,command:sourceQuery(other)}),'allow');
 for(const candidate of [
  sourceQuery(other),
  ...['../project/'+name,join(project,name),'src//service/tool-approvals.ts','linked/tool-approvals.ts',
   'src/service/.env','src/service/Secrets.json','src/service/backup.pem','src/service/alias.ts','src/service/hard.ts',
  ].map(path=>command.replace(name,path)),
  command.replace('import re','import subprocess'),
  command.replace('import re','import os'),
  command.replace('import re','import socket'),
  command.replace('import re','import io'),
  command.replace('\nEOF',"\nre.sys.modules['os'].remove('input.txt')\nEOF"),
  command.replace("'"+name+"'","'src/service/' + 'tool-approvals.ts'"),
  command.replace('\nEOF',"\nopen('output.txt','w').write('result')\nEOF"),
  command.replace('\nEOF',"\nopen('src/result.txt','w').write('result')\nEOF"),
  command+'\ntouch mark',
 ])assert.notEqual(await pm.check('bash',request(candidate)),'allow',candidate);
 assert.equal(existsSync(join(project,'output.txt')),false);
});

test('nested Space Python reads abort on directory replacement and can retry after restoration',mac,async t=>{
 const {root,file,request,context,prompts}=await fixture(t);
 const subdir=file('project/src'),command="python3 - <<'PY'\nprint(open('project/src/input.txt').read())\nPY";
 mkdirSync(subdir,{recursive:true});
 writeFileSync(join(subdir,'input.txt'),'original');
 writeFileSync(join(root,'input.txt'),'protected');
 let swapped=false;
 const core=await sharedRuntime(),harness=await createHarness({...context,onProcess:event=>{
  if(event.state==='preparing'&&!swapped){
   renameSync(subdir,subdir+'-original');
   symlinkSync(root,subdir);
   swapped=true;
  }
 }});
 const registry=new core.ToolRegistry(harness.registryOptions,harness.tools);
 t.after(()=>registry.dispose());
 const result=await registry.executeTool('bash',request(command));
 assert.equal(swapped,true);
 assert.match(result,/tool_file_changed/);
 assert.doesNotMatch(result,/protected/);
 rmSync(subdir);
 renameSync(subdir+'-original',subdir);
 assert.equal((await registry.executeTool('bash',request(command))).trim(),'original');
 assert.deepEqual(prompts,[]);
});

test('Space evaluates bounded numeric output without directory approval or shell fallback',mac,async t=>{
 const {file,request,pm,registry,prompts,context}=await fixture(t);
 const script=(expr:string)=>"python3 - <<'PY'\nprint("+expr+")\nPY";
 const command=script('34185404416/1024**3');
 for(let i=0;i<2;i++)
  assert.equal((await registry.executeTool('bash',request(command))).trim(),String(34185404416/1024**3));
 assert.deepEqual(prompts,[]);
 for(const other of [script('2**100000000'),script('(2**30)**30'),script('2**3**4'),script('1')+'\ntouch ran',
  script('1').replace('print','import os\nprint'),script('1').replace('print',"open('ran','w')\nprint"),script('1').replace("'PY'",'PY')])
  assert.notEqual(await pm.check('bash',request(other)),'allow',other);
 assert.equal(existsSync(file('ran')),false);
 const outside=await createHarness({...context,defaultWorkspaceRoot:undefined});
 assert.notEqual(await outside.registryOptions.permissionManager.check('bash',request(command)),'allow');
});

test('Space binds absolute log inputs and simple read aliases without granting directory access',mac,async t=>{
 const {file,request,pm,registry,prompts,root,context,config}=await fixture(t);
 const log=file('data.log');
 writeFileSync(log,'elapsed 1.0\nelapsed 2.0\n');
 const script=(path:string)=>["python3 - <<'PY'",'import re, statistics, math','p='+JSON.stringify(path),
  "lines=open(p, encoding='utf-8', errors='replace').read().splitlines()",'values=[]',
  "for line in lines: values.append(float(line.split()[1]))",'print(statistics.median(values))','PY'].join('\n');
 for(const path of [log,'data.log',log])
  assert.equal((await registry.executeTool('bash',request(script(path)))).trim(),'1.5');
 assert.deepEqual(prompts,[]);
 assert.deepEqual(context.permissions.store.list(),[]);
 const sibling=join(root,'space','other');
 mkdirSync(sibling,{recursive:true});writeFileSync(join(sibling,'data.log'),'elapsed 4');
 symlinkSync(log,file('alias.log'));
 for(const path of [file('alias.log'),file('.env'),join(sibling,'data.log'),file('')+'/../other/data.log'])
  assert.notEqual(await pm.check('bash',request(script(path))),'allow',path);
 for(const command of [script(log).replace('lines=',"p='data.log'\nlines="),script(log).replace('open(p,',"open(p,'w',"),
  script(log).replace('open(p,',"open(p+'',"),script(log).replace('print(',"open('out.txt','w')\nprint(")])
  assert.notEqual(await pm.check('bash',request(command)),'allow',command);
 writeFileSync(join(config,'integrations.json'),JSON.stringify({tools:{disabled:['read'],descriptions:{}}}));
 const denied=await createHarness(context);
 assert.equal(await denied.registryOptions.permissionManager.check('bash',request(script(log))),'deny');
});

test('run-all reads a local HTML document in a custom workspace only through the isolated worker',mac,async t=>{
 const {file,request,prompts,context,config,root}=await fixture(t);
 const path=file('合成样例.html');
 writeFileSync(path,'<article>sample &amp; fixture</article>');
 writeFileSync(file('html.py'),'raise Exception("workspace module imported")');
 const command=["python3 - <<'PY'",'import re, html',"with open("+JSON.stringify(path)+", 'r', encoding='utf-8') as f:",'    raw=f.read()',"print(html.unescape(re.sub(r'<[^>]+>', '', raw)))",'PY'].join('\n');
 const custom={...context,defaultWorkspaceRoot:undefined};
 const check=async(opts:any)=>{
  const harness=await createHarness(opts);
  return harness.registryOptions.permissionManager.check('bash',request(command));
 };
 assert.notEqual(await check(custom),'allow');
 writeFileSync(join(config,'integrations.json'),JSON.stringify({approval:{mode:'run-all',rules:[]}}));
 const core=await sharedRuntime(),harness=await createHarness(custom);
 const registry=new core.ToolRegistry(harness.registryOptions,harness.tools);
 t.after(()=>registry.dispose());
 assert.equal((await registry.executeTool('bash',{...request(command),max_chars:25000})).trim(),'sample & fixture');
 assert.deepEqual(prompts,[]);
 const pm=harness.registryOptions.permissionManager;
 for(const invalid of [command.replace(path,join(root,'outside.html')),command.replace('import re','import os, re'),command.replace('\nPY',"\nopen('out.txt','w').write(raw)\nPY"),command+'\nrm -f input.txt']){
  assert.notEqual(await pm.check('bash',request(invalid)),'allow');
 }
 assert.notEqual(await check({...custom,unattended:true}),'allow');
 assert.notEqual(await check({...custom,discussionOnly:true}),'allow');
 writeFileSync(join(config,'settings.json'),JSON.stringify({permissions:{deny:['read:'+path]}}));
 assert.notEqual(await check(custom),'allow');
});

test('a read-only Office archive probe can inspect slide XML but cannot extract or modify files',mac,async t=>{
 const {file,request,registry,prompts,pm}=await fixture(t);
 const slide=file('sample.pptx');
 execFileSync('/usr/bin/python3',['-I','-B','-c',"import zipfile,sys;zipfile.ZipFile(sys.argv[1],'w').writestr('slide.xml','<text>sample</text>')",slide]);
 const command=["python3 - <<'PY'",'import zipfile, xml.etree.ElementTree as ET',
  'with zipfile.ZipFile('+JSON.stringify(slide)+') as z:',"    print(ET.fromstring(z.read('slide.xml')).text)",'PY'].join('\n');
 assert.equal((await registry.executeTool('bash',request(command))).trim(),'sample');
 assert.deepEqual(prompts,[]);
 for(const invalid of [command.replace(') as z:',",'w') as z:"),command.replace('print(','z.extractall();print('),command.replace(slide,file('../other.pptx'))])
  assert.notEqual(await pm.check('bash',request(invalid)),'allow');
});

test('run-all verifies every literal file in a loop before allowing metadata and content checks',mac,async t=>{
 const {file,request,context,config,prompts}=await fixture(t);
 writeFileSync(join(config,'integrations.json'),JSON.stringify({approval:{mode:'run-all',rules:[]}}));
 const h=await createHarness({...context,defaultWorkspaceRoot:undefined}),core=await sharedRuntime();
 const registry=new core.ToolRegistry(h.registryOptions,h.tools);
 t.after(()=>registry.dispose());
 writeFileSync(file('second.md'),'sample');
 const files=JSON.stringify([file('input.txt'),file('second.md')]);
 const script=["python3 - <<'PY'",'import os, re','files = '+files,'for p in files:',
  '    st=os.stat(p)',"    with open(p,'r',encoding='utf-8') as f:",'        print(os.path.basename(p), st.st_size, len(f.read()))','PY'].join('\n');
 for(const command of [script,script.replace('files = '+files+'\nfor p in files','for p in '+files)])
  assert.match(await registry.executeTool('bash',request(command)),/second.md 6 6/);
 assert.deepEqual(prompts,[]);
 for(const invalid of [script.replace('second.md','../other.md'),script.replace('os.stat','os.system'),script.replace("'r'","'w'"),script.replace('    st=',"    p='unknown'\n    st=")])
  assert.notEqual(await h.registryOptions.permissionManager.check('bash',request(invalid)),'allow');
});

test('report checks can verify the declared file and list only the exact working directory',mac,async t=>{
 const {file,request,context,config,prompts}=await fixture(t);
 writeFileSync(join(config,'integrations.json'),JSON.stringify({approval:{mode:'run-all',rules:[]}}));
 const h=await createHarness({...context,defaultWorkspaceRoot:undefined}),core=await sharedRuntime();
 const registry=new core.ToolRegistry(h.registryOptions,h.tools);
 t.after(()=>registry.dispose());
 const script=["python3 - <<'EOF'",'import os, re','from html.parser import HTMLParser',
  'path='+JSON.stringify(file('input.txt')),'assert os.path.isfile(path) and os.path.getsize(path)==14',"raw=open(path,'r').read()",
  'print(len(raw),sorted(os.listdir('+JSON.stringify(context.workspace)+')))','EOF'].join('\n');
 assert.match(await registry.executeTool('bash',request(script)),/14 .*input.txt/);
 assert.deepEqual(prompts,[]);
 for(const invalid of [script.replace('os.listdir('+JSON.stringify(context.workspace),"os.listdir('..'"),script.replace('os.path.isfile(path)',"os.path.isfile('other')"),script.replace('os.listdir','os.remove')])
  assert.notEqual(await h.registryOptions.permissionManager.check('bash',request(invalid)),'allow');
});
