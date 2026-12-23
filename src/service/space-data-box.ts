import {existsSync,lstatSync,realpathSync} from 'node:fs';
import {relative,resolve} from 'node:path';
import {isSensitivePath} from '../../runtime-core/src/ai/permissions/sensitive-paths.js';
import {canonicalFile,insideDirectory} from './directory-access.js';
import {interpreter,spaceFileVersion} from './space-python-files.js';

const launcher='/usr/bin/sandbox-exec';
const safeName=/^[\p{L}\p{N}_-][\p{L}\p{N}_. -]{0,160}$/u;
const data=/\.(?:txt|log|html?|csv|tsv|jpeg|jpg|png|jsonl?|md|sha256|xml|mhtml)$/i;
const literal=(path:string)=>'(literal '+JSON.stringify(path)+')';
const subpath=(path:string)=>'(subpath '+JSON.stringify(path)+')';

export function runtime(language:string){
 if(language==='python3'){
  const py=interpreter();
  if(py)return {exe:py.python,libs:[subpath(py.framework)],flags:['-I','-B','-S','-']};
 }
 if(language==='bash')return {exe:'/bin/bash',libs:[],flags:['--noprofile','--norc','-s']};
 if(language==='node'){
  for(const entry of ['/opt/homebrew/bin/node','/usr/local/bin/node']){
   if(!existsSync(entry))continue;
   const exe=realpathSync(entry);
   if(exe!==entry&&!/^\/opt\/homebrew\/Cellar\/node[^/]*\/[\w.]+\/bin\/node$/.test(exe))continue;
   return {exe,libs:['(require-all (subpath "/opt/homebrew") (regex #"[/][^/]+[.]dylib$"))'],
    flags:['--max-old-space-size=128','--no-addons','-']};
  }
 }
}

// Paths only narrow the OS sandbox. Missing operands, dynamic imports and nested
// code never get the ambient filesystem, a login shell, network or child processes.
export function spaceDataBox(command:string,base:string,root:string){
 try{return compile(command,base,root);}catch{return;}
}

function compile(command:string,base:string,root:string){
 if(process.platform!=='darwin'||!existsSync(launcher)||command.length>32768||/[\0\r]/.test(command))return;
 const lines=command.trim().split('\n');
 const header=lines.shift()!;
 const match=/^(?:cd +([\w./-]+) *(?:&&|;) *)?(?:(kteam-box) +)?(python3|bash|node) *((?:[\w./-]+ +)*)<< *(['"])(\w+)\5 *$/.exec(header);
 if(!match||lines.pop()!==match[6]||lines.includes(match[6]!))return;
 const [,change,explicit,language,operands]=match;
 const script=lines.join('\n'),cwd=resolve(base,change??'.');
 const names=operands!.trim().split(/ +/).filter(s=>s&&s!=='-');
 if(!explicit){
  // Infer only plain data inputs. Other programs must declare their read set.
  if(names.length||!operands?.startsWith('- ')||!script.trim()||
    /(?:\.\.|__|\b(?:exec|eval|socket|subprocess|system|os|io|unlink|remove|spawn|fork|sudo|ssh|curl|rm|touch|write|writeFile|openSync|fetch)\b|open\([^\n)]*, *['"](?:w|a|x)[bt+]?['"]|\*\*)/.test(script))return;
  const bindings=new Map<string,string>();
  for(const m of script.matchAll(/^ *(\w+) *= *['"]([^'"\n]+\/)['"] *$/gm))bindings.set(m[1]!,m[2]!);
  for(const m of script.matchAll(/(?:(\w+) *\+ *)?['"]([\w./-]+)['"]/g)){
   if(data.test(m[2]!)){if(m[2]!.startsWith('/'))return;names.push((bindings.get(m[1]!)??'')+m[2]!);}
   else if(m[2]!.includes('/')&&!m[2]!.endsWith('/'))return;
  }
  if(!names.length)return;
 }
 if(names.length>48||!insideDirectory(root,cwd)||canonicalFile(cwd)!==cwd)return;
 try{
  const app=runtime(language!);
  if(!app)return;
  const reads:{path:string;version:string[]}[]=[];
  const add=(path:string)=>{
   if(!insideDirectory(root,path)||relative(root,path).split('/').some(part=>!safeName.test(part)||isSensitivePath(part.toLowerCase()))||
      canonicalFile(path)!==path||!data.test(path))throw Error('invalid data input');
   const version=spaceFileVersion(path);
   if(!version)throw Error('unavailable data input');
   reads.push({path,version});
  };
  for(const name of new Set(names)){
   if(name.includes('..')||name.includes('//'))return;
   add(resolve(cwd,name));
  }
  return boxedInvocation(app,language!,cwd,script,reads,[language+' -',header,...(change?['cd '+change]:[])]);
 }catch{return;}
}

export function boxedInvocation(app:NonNullable<ReturnType<typeof runtime>>,language:string,cwd:string,script:string,
 reads:{path:string;version:string[]}[],segments:string[]){
  const dir=lstatSync(cwd,{bigint:true});
  if(!dir.isDirectory())return;
  const profile=['(version 1)','(deny default)','(allow sysctl-read)',
   '(allow process-exec '+literal(app.exe)+')',
   '(allow file-read-metadata '+literal(cwd)+' (literal "/dev/null"))',
   ...(language==='node'?['(allow file-read-metadata (subpath "/opt/homebrew")) (allow file-read* (literal "/opt/homebrew/opt"))']:[]),
   '(allow file-read* (literal "/") (subpath "/System/Library") (subpath "/usr/lib") (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random")',
   literal(app.exe),...app.libs,...reads.map(f=>literal(f.path)),')'].join('\n');
  if(Buffer.byteLength(profile)>24000)return;
  const stdin=(language==='python3'?'import resource; resource.setrlimit(resource.RLIMIT_CPU,(6,6))\n':'')+script+'\n';
  return {boxed:true as const,command:launcher,profile,env:{PATH:'/usr/bin:/bin',LC_CTYPE:'UTF-8',OPENSSL_CONF:'/dev/null'},
   cwd,identity:String(dir.dev)+':'+String(dir.ino),args:['-p',profile,app.exe,...app.flags],stdin,
   segments,reads,writes:[]};
}
