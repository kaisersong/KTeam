import {spawnSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {existsSync,lstatSync,realpathSync,statSync} from 'node:fs';
import {isSensitivePath} from '../../runtime-core/src/ai/permissions/sensitive-paths.js';
import {KTeamError} from '../errors.js';
import {scanShell} from './shell-words.js';
import {join,resolve} from 'node:path';
import {canonicalFile,insideDirectory} from './directory-access.js';

const launcher='/usr/bin/sandbox-exec';
const env={PATH:'/usr/bin:/bin',LC_CTYPE:'UTF-8'};
const frameworks=['/Library/Developer/CommandLineTools','/Applications/Xcode.app/Contents/Developer']
 .map(base=>join(base,'Library/Frameworks/Python3.framework'));
export function interpreter(){
 for(const framework of frameworks){
  const executable=join(framework,'Versions/Current/Resources/Python.app/Contents/MacOS/Python');
  if(!existsSync(executable))continue;
  const python=realpathSync(executable);
  if(insideDirectory(framework,python)&&statSync(python).uid===0)return {framework,python};
 }
}
type Runtime=NonNullable<ReturnType<typeof interpreter>>;
function sandbox({python,framework}:Runtime,paths:string[]){
 const profile=['(version 1)','(deny default)','(allow sysctl-read)',
  '(allow process-exec (literal '+JSON.stringify(python)+'))',
  '(allow file-read* (literal "/") (subpath "/System/Library") (subpath "/usr/lib") (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random")',
  ' (subpath '+JSON.stringify(framework)+') '+paths.map(p=>'(literal '+JSON.stringify(p)+')').join(' ')+')'].join('\n');
 return {command:launcher,profile,args:['-p',profile,python,'-I','-B','-S'],env};
}

// Parsing never evaluates user code. Only constant file operands and data-processing imports are eligible.
// The second interpreter has no write, process creation or network permission, even if parsing misses a construct.
const inspect=String.raw`
import ast,json,sys
tree=ast.parse(sys.stdin.read())
allowed={'email','re','html','json','csv','io','math','collections','statistics','base64','datetime','itertools','string','textwrap','unicodedata'}
files={}
read_only=False
metadata_import=False
metadata_calls=[]
listings=set()
bindings={}
for stmt in tree.body:
    if isinstance(stmt,ast.Assign) and len(stmt.targets)==1 and isinstance(stmt.targets[0],ast.Name) and isinstance(stmt.value,(ast.Constant,ast.List,ast.Tuple)):
        bindings[stmt.targets[0].id]=stmt
stores=[n.id for n in ast.walk(tree) if isinstance(n,ast.Name) and isinstance(n.ctx,ast.Store)]
def literal(node):
    assert isinstance(node,ast.Constant) and isinstance(node.value,str)
    return node.value
# Bind only direct loops over finite literal lists; runtime access still checks
# each name against the original snapshot, regardless of later list mutations.
def resolve_operand(node):
    if not isinstance(node,ast.Name): return node
    stmt=bindings[node.id]
    assert stores.count(node.id)==1 and stmt.lineno<node.lineno
    return stmt.value
loops={}
for stmt in tree.body:
    if isinstance(stmt,ast.For) and isinstance(stmt.target,ast.Name):
        loops[stmt.target.id]=stmt
for n in ast.walk(tree):
    assert not isinstance(n,(ast.While,ast.ClassDef,ast.AsyncFunctionDef,ast.Lambda,ast.Global,ast.Nonlocal,ast.Delete,ast.Try))
    if isinstance(n,ast.FunctionDef):
        assert not n.decorator_list and not n.name.startswith('_') and not n.returns and not n.args.defaults
    if isinstance(n,ast.Import):
        assert all((a.name in allowed or a.name in ('zipfile','os')) and a.asname is None or
                   a.name=='xml.etree.ElementTree' and a.asname=='ET' for a in n.names)
        if any(a.name=='os' for a in n.names): metadata_import=True
        if any(a.name in ('os','zipfile','xml.etree.ElementTree') for a in n.names): read_only=True
    if isinstance(n,ast.ImportFrom):
        assert n.level==0 and n.module in ('email','html.parser')
        symbol='policy' if n.module=='email' else 'HTMLParser'
        assert all(a.name==symbol and not a.asname for a in n.names)
    if isinstance(n,ast.Name):
        assert not n.id.startswith('_') and n.id not in {'exec','eval','compile','globals','locals','vars','input','getattr','setattr','delattr','breakpoint','exit','quit','help','memoryview'}
    if isinstance(n,ast.Attribute):
        if isinstance(n.value,ast.Name) and n.value.id=='os':
            assert n.attr in ('stat','path','listdir')
        assert not n.attr.startswith('_') and n.attr not in {'open','system','popen','load_module','read_file','FileIO'}
    if not isinstance(n,ast.Call): continue
    assert isinstance(n.func,(ast.Name,ast.Attribute))
    if isinstance(n.func,ast.Attribute) and n.func.attr=='listdir':
        assert isinstance(n.func.value,ast.Name) and n.func.value.id=='os'
        assert len(n.args)<=1 and not n.keywords
        listings.add(literal(resolve_operand(n.args[0])) if n.args else '.')
    if isinstance(n.func,ast.Attribute) and n.func.attr in ('isfile','getsize'):
        assert len(n.args)==1 and not n.keywords
        metadata_calls.append(n.args[0])
    if isinstance(n.func,ast.Attribute) and n.func.attr=='stat':
        assert isinstance(n.func.value,ast.Name) and n.func.value.id=='os'
        assert len(n.args)==1 and not n.keywords
        metadata_calls.append(n.args[0])
    if isinstance(n.func,ast.Attribute) and n.func.attr=='ZipFile':
        assert isinstance(n.func.value,ast.Name) and n.func.value.id=='zipfile'
        assert len(n.args) in (1,2) and not n.keywords
        assert len(n.args)==1 or literal(n.args[1])=='r'
        name=literal(n.args[0])
        assert name.lower().endswith(('.pptx','.docx','.xlsx','.zip'))
        assert name not in files or files[name]=='rb'
        files[name]='rb'
        continue
    if not isinstance(n.func,ast.Name) or n.func.id!='open': continue
    assert 1<=len(n.args)<=2
    operand=n.args[0]
    mode=literal(n.args[1]) if len(n.args)>1 else 'r'
    if isinstance(operand,ast.Name) and operand.id in loops:
        loop=loops[operand.id]
        assert stores.count(operand.id)==1 and loop.lineno<n.lineno<=loop.end_lineno
        values=resolve_operand(loop.iter)
        assert isinstance(values,(ast.List,ast.Tuple)) and 1<=len(values.elts)<=8
        names=[literal(item) for item in values.elts]
        read_only=True
    else:
        names=[literal(resolve_operand(operand))]
    if isinstance(operand,ast.Name) or any(name.startswith('/') for name in names):
        assert mode.startswith('r')
    assert mode in ('r','rb','rt','w','wt','wb')
    assert all((kw.arg=='encoding' and literal(kw.value).lower() in ('utf8','utf-8')) or
               (kw.arg=='errors' and literal(kw.value) in ('ignore','strict','replace')) for kw in n.keywords)
    for name in names:
        assert name not in files or files[name]==mode
        files[name]=mode
if metadata_import:
    assert metadata_calls or listings
    for arg in metadata_calls:
        if isinstance(arg,ast.Name) and arg.id in loops:
            values=resolve_operand(loops[arg.id].iter)
            assert isinstance(values,(ast.List,ast.Tuple)) and all(literal(item) in files for item in values.elts)
        else:
            assert literal(resolve_operand(arg)) in files
if read_only:
    assert all(mode.startswith('r') for mode in files.values())
    assert not any(isinstance(n,ast.Attribute) and n.attr in ('extract','extractall','write','writestr','mkdir') for n in ast.walk(tree))
if files:
    assert len(files)<=8 and any(mode.startswith('r') for mode in files.values())
else:
    # Numeric output only. A power may not recursively amplify another power.
    assert len(tree.body)==1 and isinstance(tree.body[0],ast.Expr)
    call=tree.body[0].value
    assert isinstance(call,ast.Call) and isinstance(call.func,ast.Name) and call.func.id=='print'
    assert not call.keywords and 1<=len(call.args)<=8
    nodes=[n for arg in call.args for n in ast.walk(arg)]
    assert len(nodes)<=64
    for n in nodes:
        assert isinstance(n,(ast.Constant,ast.UnaryOp,ast.BinOp,ast.UAdd,ast.USub,ast.Add,ast.Sub,ast.Mult,ast.Div,ast.FloorDiv,ast.Mod,ast.Pow))
        if isinstance(n,ast.Constant):
            assert type(n.value) in (int,float) and abs(n.value)<=10**30
        if isinstance(n,ast.BinOp) and isinstance(n.op,ast.Pow):
            assert isinstance(n.left,ast.Constant) and isinstance(n.right,ast.Constant)
            assert type(n.right.value) is int and 0<=n.right.value<=32
if any('/' in name and not name.startswith('/') for name in files):
    # Nested inputs are for read-only text queries. Keep the broader single-directory
    # file conversion grammar (including write buffers) out of this path.
    methods={'read','readline','readlines','split','splitlines','strip','lstrip','rstrip','lower','upper','join',
             'find','rfind','count','startswith','endswith','replace','decode','escape','search','match','fullmatch',
             'finditer','findall','sub','start','end','span','group','groups'}
    for n in ast.walk(tree):
        assert not isinstance(n,ast.ImportFrom)
        if isinstance(n,ast.Import):
            assert all(a.name=='re' for a in n.names)
        if isinstance(n,ast.Attribute):
            assert isinstance(n.ctx,ast.Load) and n.attr in methods
print(json.dumps([files,sorted(listings)]))
`;
const worker=String.raw`
import sys,os,io,json,base64,builtins,contextlib,resource
resource.setrlimit(resource.RLIMIT_CPU,(8,8))
spec=json.load(sys.stdin)
files=spec['files']
outputs={}
class Text(io.StringIO):
    def close(self): pass
class Binary(io.BytesIO):
    def close(self): pass
def access(name,mode='r',encoding=None,errors=None):
    item=files[name]
    if item['mode']!=mode: raise PermissionError('file mode changed')
    if mode.startswith('w'):
        outputs[name]=Binary() if 'b' in mode else Text()
        return outputs[name]
    fd=os.open(item['path'],os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    st=os.fstat(fd)
    if st.st_nlink!=1 or [str(st.st_dev),str(st.st_ino),str(st.st_size),str(st.st_mtime_ns),str(st.st_ctime_ns)]!=item['version']:
        os.close(fd)
        raise PermissionError('input changed')
    return os.fdopen(fd,mode,encoding=encoding,errors=errors)
safe={name:getattr(builtins,name) for name in ('__import__','print','len','enumerate','range','zip','map','filter','sorted','min','max','sum','all','any','round','abs','ord','chr','repr','str','int','float','bool','bytes','list','dict','tuple','set','isinstance','reversed')}
# Never expose the os module to submitted code. Metadata uses the same
# verified descriptor and mode as open, never a second raw filesystem path.
import types
def metadata(name):
    with access(name,files[name]['mode']) as f: return os.fstat(f.fileno())
def listdir(path='.'):
    if path not in spec['listings']: raise PermissionError('directory not bound')
    return os.listdir(spec['cwd'])
def isfile(name):
    metadata(name)
    return True
metadata_only=types.SimpleNamespace(stat=metadata,listdir=listdir,path=types.SimpleNamespace(basename=os.path.basename,isfile=isfile,getsize=lambda name:metadata(name).st_size))
def scoped_import(name,*args,**kwargs):
    if name=='os': return metadata_only
    return builtins.__import__(name,*args,**kwargs)
safe['__import__']=scoped_import
safe['open']=access
captured=io.StringIO()
with contextlib.redirect_stdout(captured):
    exec(compile(spec['program'],'<workspace>','exec'),{'__builtins__':safe})
data={}
for name,stream in outputs.items():
    value=stream.getvalue()
    data[name]=value if isinstance(value,bytes) else value.encode('utf8')
for action,name,limit in spec['preview']:
    value=data[name]
    if action=='count': captured.write('%8d %s\n'%(value.count(b'\n'),name))
    else: captured.write(b''.join(value.splitlines(keepends=True)[:limit]).decode('utf8','replace'))
result=json.dumps([captured.getvalue(),{k:base64.b64encode(v).decode('ascii') for k,v in data.items()}],ensure_ascii=False)
if len(result.encode())>1400000: raise ValueError('workspace file result too large')
print(base64.encodebytes(result.encode()).decode('ascii'))
`;

const header=/^(?:\/usr\/bin\/)?python3?[ \t]+-[ \t]+<<[ \t]*(['"])([A-Za-z_]\w*)\1[ \t]*$/;
function invocationHeader(command:string){
 const line=command.trim().split('\n',1)[0]!;
 const start=line.search(/(?:^|(?<=&&))[ \t]*(?:\/usr\/bin\/)?python3?[ \t]/);
 if(start===-1)return;
 const program=line.slice(start).trim(),match=header.exec(program);
 if(!match)return;
 if(!start)return {delimiter:match[2]!,program};
 const change=line.slice(0,start).trim();
 try{
  const [cd,target,and,extra]=scanShell(change);
  if(cd?.kind!=='word'||cd.raw!=='cd'||target?.kind!=='word'||target.unquotedGlob||target.refs.length||
     target.subs.length||target.statusRef||!target.value||target.value.startsWith('-')||target.value.startsWith('~')||
     target.value.split('/').includes('..')||and?.kind!=='op'||and.value!=='&&'||extra)return;
  return {delimiter:match[2]!,program,directory:target.value,segment:change.slice(0,-2).trim()};
 }catch{return;}
}
export function spacePythonCandidate(command:string){
 return process.platform==='darwin'&&command.length<=32768&&!!invocationHeader(command)&&/\b(?:open|zipfile\.ZipFile)\s*\(/.test(command);
}
export function spaceArithmeticCandidate(command:string){
 return process.platform==='darwin'&&command.length<=512&&!!invocationHeader(command)&&
  /\n[ \t]*print\([\d.,+*/%() \t-]+\)[ \t]*\n/.test(command);
}
type File={name:string;path:string;mode:string;version:string[]|null};
export function spaceFileVersion(path:string){
 try{
  const item=lstatSync(path,{bigint:true});
  if(item.isFile()&&item.nlink===1n&&item.size<=16777216n)return [item.dev,item.ino,item.size,item.mtimeNs,item.ctimeNs].map(String);
 }catch(error){if((error as NodeJS.ErrnoException).code==='ENOENT')return null;}
 return undefined;
}

type PythonInputs=[Record<string,string>,string[]];
const parsed=new Map<string,PythonInputs|null>();
function analyze(runtime:Runtime,program:string){
 const key=createHash('sha256').update(runtime.python+'\0'+program).digest('hex');
 if(parsed.has(key))return parsed.get(key);
 const {command,args}=sandbox(runtime,[]);
 const result=spawnSync(command,[...args,'-c',inspect],{cwd:'/',input:program,encoding:'utf8',timeout:2500,maxBuffer:65536,env});
 if(result.error)return;
 const files:PythonInputs|null=result.status===0?JSON.parse(result.stdout):null;
 if(parsed.size>=64)parsed.delete(parsed.keys().next().value!);
 parsed.set(key,files);
 return files;
}

export function spacePythonFiles(command:string,base:string,root=base,workspace=base){
 if(!spacePythonCandidate(command)&&!spaceArithmeticCandidate(command)||!existsSync(launcher)||command.includes('\0'))return;
 const start=invocationHeader(command)!;
 const lines=command.trim().split('\n').slice(1),end=lines.indexOf(start.delimiter);
 const cwd=start.directory?resolve(base,start.directory):base;
 if(!insideDirectory(root,cwd))return;
 if(end<1)return;
 const program=lines.slice(0,end).join('\n');
 try{
  const runtime=interpreter();
  if(!runtime||canonicalFile(cwd)!==cwd||!statSync(cwd).isDirectory())return;
  const directory=statSync(cwd,{bigint:true});
  const parent={cwd,dev:String(directory.dev),ino:String(directory.ino)};
  const analysis=analyze(runtime,program);
  if(!analysis)return;
  const [parsed,listings]=analysis;
  if(listings.length&&(cwd!==base||base!==workspace||listings.some(name=>name!=='.'&&name!==cwd)))return;
  // A caller-supplied workdir or cd must not expand a nested query to another member's tree.
  const nested=Object.keys(parsed).some(name=>name.includes('/'));
  if(nested&&(!insideDirectory(workspace,base)||!insideDirectory(workspace,cwd)||
     Object.values(parsed).some(mode=>!mode.startsWith('r'))))return;
  const files:File[]=[],preview:[string,string,number][]=[],segments:string[]=['python3 -',start.program,...(start.segment?[start.segment]:[])];
  for(const [name,mode] of Object.entries(parsed)){
   // Absolute inputs are bound only to an immediate child of this exact cwd.
   // The sandbox uses the original operand as its lookup key, never as authority.
   const local=name.startsWith(cwd+'/')?name.slice(cwd.length+1):name;
   if(name.startsWith('/')&&(local.includes('/')||!mode.startsWith('r')))return;
   if(local.split('/').some(part=>isSensitivePath(part.toLowerCase())||!/^[\p{L}\p{N}_-][\p{L}\p{N}_. -]{0,160}$/u.test(part)))return;
   const path=join(cwd,local),version=spaceFileVersion(path);
   if(version===undefined||canonicalFile(path)!==path||mode.startsWith('r')&&!version)return;
   if(mode.startsWith('w')&&!/\.(?:txt|md|html?|csv|tsv|jsonl?|xml|log|sdef)$/i.test(name))return;
   files.push({name,path,mode,version});
  }
  const names=new Set(files.map(f=>f.name.normalize('NFD').toLowerCase()));
  const existing=files.flatMap(f=>f.version?[f.version.slice(0,2).join(':')]:[]);
  if(names.size!==files.length||new Set(existing).size!==existing.length)return;
  const writes=files.filter(f=>f.mode.startsWith('w')),reads=files.filter(f=>f.mode.startsWith('r'));
  for(const raw of lines.slice(end+1).join(';').split(';')){
   const segment=raw.trim();
   if(!segment)continue;
   const count=/^wc\s+-l\s+([\w.-]+)$/.exec(segment);
   const first=/^sed\s+-n\s+['"]1,([1-9]\d{0,3})p['"]\s+([\w.-]+)$/.exec(segment);
   const name=count?.[1]??first?.[2];
   if(!name||!writes.some(f=>f.name===name)||preview.length>=8)return;
   segments.push(segment);
   preview.push([count?'count':'first',name,Number(first?.[1]??0)]);
  }
  // The literal directory is a separate read subject. Never grant a subtree.
  if(listings.length)reads.push({name:cwd,path:cwd,mode:'list',version:null});
  const invocation=sandbox(runtime,reads.map(f=>f.path));
  return {...invocation,parent,args:[...invocation.args,'-c',worker],reads,writes,segments,
   stdin:JSON.stringify({program,cwd,listings,files:Object.fromEntries(files.map(file=>[file.name,file])),preview})};
 }catch{return;}
}
export type SpacePythonPlan=NonNullable<ReturnType<typeof spacePythonFiles>>;

// Publish relative to a pinned directory. Workers never receive filesystem write permission.
const publish=String.raw`
const fs=require('node:fs');
const {parent,inputs,outputs}=JSON.parse(fs.readFileSync(0,'utf8'));
const dir=fs.statSync('.',{bigint:true});
if(String(dir.dev)!==parent.dev||String(dir.ino)!==parent.ino)process.exit(2);
function check({name,version}){
 const s=fs.lstatSync(name,{bigint:true,throwIfNoEntry:false});
 if(!s&&!version)return;
 if(!s||!s.isFile()||s.nlink!==1n||
    JSON.stringify([s.dev,s.ino,s.size,s.mtimeNs,s.ctimeNs].map(String))!==JSON.stringify(version))
  throw Error('file changed');
}
const stage=fs.mkdtempSync('.kteam-output-');
try{
 for(const item of outputs)fs.writeFileSync(stage+'/'+item.name,Buffer.from(item.data,'base64'),{mode:0o600,flag:'wx'});
 for(const item of [...inputs,...outputs])check(item);
 for(const item of outputs){
  const source=stage+'/'+item.name;
  check(item);
  if(item.version)fs.renameSync(source,item.name);
  else fs.linkSync(source,item.name);
 }
}finally{
 for(const item of outputs)try{fs.unlinkSync(stage+'/'+item.name);}catch{}
 try{fs.rmdirSync(stage);}catch{}
}
`;

export function publishSpacePython(plan:SpacePythonPlan,stdout:string){
 const value=JSON.parse(Buffer.from(stdout,'base64').toString('utf8'));
 if(!Array.isArray(value)||value.length!==2||typeof value[0]!=='string'||!value[1]||
    typeof value[1]!=='object'||Array.isArray(value[1]))throw new KTeamError('native_output_invalid',502);
 const outputs=Object.entries(value[1]).map(([name,data])=>{
  const file=plan.writes.find(item=>item.name===name);
  if(!file||typeof data!=='string'||Buffer.from(data,'base64').toString('base64')!==data)throw new KTeamError('native_output_invalid',502);
  return {...file,data};
 });
 if(outputs.length){
  const result=spawnSync(process.execPath,['-e',publish],{cwd:plan.parent.cwd,
   input:JSON.stringify({parent:plan.parent,inputs:plan.reads,outputs}),stdio:['pipe','ignore','ignore'],
   env:process.versions.electron?{ELECTRON_RUN_AS_NODE:'1'}:{},timeout:10000});
  if(result.status!==0)throw new KTeamError('tool_file_changed',409);
 }
 return value[0] as string;
}
