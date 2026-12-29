import {existsSync,lstatSync,readlinkSync,realpathSync} from 'node:fs';
import {homedir} from 'node:os';
import {basename,delimiter,dirname,isAbsolute,join,relative,resolve} from 'node:path';
import {isSensitivePath} from '../../runtime-core/src/ai/permissions/sensitive-paths.js';
import {KTeamError} from '../errors.js';
import type {ProcessResult} from '../runtime/local-process.js';
import {canonicalFile,insideDirectory} from './directory-access.js';
import {scanShell} from './shell-words.js';
import {boxedInvocation,runtime} from './space-data-box.js';
import {spaceFileVersion} from './space-python-files.js';

const prefixes=()=>[join(homedir(),'.local/node'),join(homedir(),'.npm-global'),'/opt/homebrew','/usr/local'];
const name=/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;
const subpath=(path:string)=>'(subpath '+JSON.stringify(path)+')';
function packageOf(path:string){
 for(const prefix of prefixes()){
  const modules=join(prefix,'lib/node_modules');
  if(!insideDirectory(modules,path))continue;
  const parts=relative(modules,path).split('/');
  const owner=parts[0]?.startsWith('@')?parts.shift():undefined;
  const pkg=parts.shift();
  if(!pkg||!name.test(pkg)||owner&&!name.test(owner.slice(1)))return;
  return join(modules,owner??'',pkg);
 }
}
function directory(path:string){
 if(canonicalFile(path)!==path)throw Error('unbound directory');
 const info=lstatSync(path,{bigint:true});
 if(!info.isDirectory())throw Error('not a directory');
 return {path,version:[info.dev,info.ino,info.mtimeNs,info.ctimeNs].map(String)};
}

// The first entry wins. A shadowing executable (including a broken symlink)
// must never be skipped in favour of a different installation.
function resolveProgram(token:string,search:()=>string|undefined){
 if(isAbsolute(token))return token;
 if(!name.test(token))return;
 for(const dir of search()?.split(delimiter)??[]){
  if(!isAbsolute(dir))return;
  const candidate=join(dir,token);
  try{lstatSync(candidate);return candidate;}
  catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')return;}
 }
}
function installedCommand(cli:string){
 if(!name.test(basename(cli))||!prefixes().some(root=>join(root,'bin',basename(cli))===cli))return;
 const bin=dirname(cli),prefix=dirname(bin);
 if(canonicalFile(bin)!==bin||!lstatSync(cli).isSymbolicLink())return;
 const entry=realpathSync(cli),pkg=packageOf(entry),version=spaceFileVersion(entry);
 if(!pkg||!insideDirectory(join(prefix,'lib/node_modules'),entry)||!version||!/\.[cm]?js$/.test(entry)||
    resolve(bin,readlinkSync(cli))!==entry||!relative(pkg,entry).split('/').every(part=>name.test(part)))return;
 const manifest=join(pkg,'package.json'),manifestVersion=spaceFileVersion(manifest);
 if(!manifestVersion)return;
 const link=lstatSync(cli,{bigint:true});
 const linkVersion=[link.dev,link.ino,link.ctimeNs].map(String);
 return {entry,pkg,reads:[directory(pkg),{path:cli,version:linkVersion},{path:entry,version},{path:manifest,version:manifestVersion}]};
}
function ancestors(...paths:string[]){
 const metadata=new Set<string>();
 for(let path of paths)for(;path!==dirname(path);path=dirname(path))metadata.add(path);
 return [...metadata];
}

type HelpStep={argv:string[];merge:boolean;limit?:number;separator?:string};
// Treat help as code execution, even for a familiar executable name. Accept
// package links only, rebuild argv and keep each invocation in a fresh sandbox.
function help(command:string,base:string,search:()=>string|undefined){
 if(!/--(?:help|version)/.test(command)||/[\r\n\0]/.test(command))return;
 const steps:HelpStep[]=[],segments:string[]=[];
 let cli='',words:string[]=[],merge=false,filter=false,separator:string|undefined;
 for(const token of [...scanShell(command),{kind:'op',value:';'} as const]){
  if(token.kind==='word'){
   if(token.subs.length||token.refs.length||token.statusRef||token.unquotedGlob)return;
   words.push(token.value);continue;
  }
  if(token.value==='>&1'){
   if(filter||merge||words.pop()!=='2')return;
   merge=true;continue;
  }
  const [program,...argv]=words;
  if(!program||![';','|','&&'].includes(token.value))return;
  segments.push(words.join(' '));words=[];
  if(!steps.length&&segments.length===1&&program==='cd'&&argv.length===1&&argv[0]===base&&token.value!=='|'&&!merge)continue;
  if(token.value==='&&')return;
  if(filter){
   if(program!=='head'||token.value!==';'||merge)return;
   const limit=/^head(?: (?:-n |-)([1-9]\d{0,2}))?$/.exec(segments.at(-1)!);
   if(!limit)return;
   steps.at(-1)!.limit=Number(limit[1]??10);filter=false;continue;
  }
  if(program==='echo'&&token.value===';'&&steps.length&&!merge&&separator===undefined&&/^[= ._-]{0,60}$/.test(argv.join(' '))){
   separator=argv.join(' ');continue;
  }
  if(steps.length===6||cli&&program!==cli)return;
  if(!(argv.length===1&&argv[0]==='--version')&&!(argv.length<=5&&argv.at(-1)==='--help'&&
     argv.slice(0,-1).every(arg=>/^[a-z][a-z0-9-]{0,47}$/i.test(arg))))return;
  cli=program;steps.push({argv,merge,separator});
  filter=token.value==='|';merge=false;separator=undefined;
 }
 if(!steps.length||separator!==undefined||filter)return;
 const path=resolveProgram(cli,search);
 if(!path)return;
 const linked=installedCommand(path);
 if(!linked)return;
 for(const step of steps)segments.push([path,...step.argv].join(' '),['node',linked.entry,...step.argv].join(' '));
 const {entry,pkg,reads}=linked;
 const app=runtime('node');
 if(!app)return;
 // No inherited environment, user profile, native extensions, other packages,
 // data directories, write permission, network, or subprocess creation.
 const moduleFiles='(require-all '+subpath(pkg)+' (require-any (regex #"[.][cm]?js$|/package[.]json$") '+
  '(require-all '+subpath(join(pkg,'node_modules'))+' (regex #"[.]json$"))) '+
  '(require-not (regex #"/(config|credentials|secrets?|token|auth|settings)[.]json$")))';
 const box=boxedInvocation({...app,libs:[...app.libs,moduleFiles],flags:[...app.flags.slice(0,-1),entry]},
  'node','/','',[],[...segments,...steps.map(step=>[app.exe,entry,...step.argv].join(' '))],ancestors(pkg));
 if(!box)return;
 const profile=box.profile+'\n(allow file-read-metadata '+subpath(pkg)+')';
 return {...box,software:true as const,helpSteps:steps,profile,args:['-p',profile,...box.args.slice(2)],
  env:{...box.env,HOME:'/var/empty',NO_COLOR:'1'},reads};
}

export function hasHelpSteps(plan:object):plan is NonNullable<ReturnType<typeof help>>{
 return 'software' in plan&&'helpSteps' in plan;
}
export async function runHelpSteps(plan:NonNullable<ReturnType<typeof help>>,
 run:(args:string[],timeoutMs:number)=>Promise<ProcessResult>,timeoutMs:number){
 const end=Date.now()+timeoutMs;
 let stdout='',stderr='',code:number|null=0;
 for(const step of plan.helpSteps){
  const remaining=end-Date.now();
  if(remaining<=0)throw new KTeamError('native_timeout',503);
  const result=await run([...plan.args,...step.argv],remaining);
  if(step.separator!==undefined)stdout+=step.separator+'\n';
  const output=result.stdout+(step.merge?result.stderr:'');
  stdout+=step.limit?output.split(/(?<=\n)/).slice(0,step.limit).join(''):output;
  if(!step.merge)stderr+=result.stderr;
  code=result.code;
 }
 return {stdout,stderr,code};
}

// A directory operand grants only its names, never the contents of a file or
// child directory. Paths in the script do not extend authority beyond a package.
function listings(command:string,base:string){
 if(/[\r\0]/.test(command)||!/(?:os\.listdir\(|^ls +-l |^readlink )/.test(command))return;
 const lines=command.trim().split('\n');
 const header=lines.shift()!;
 const start=/^(?:(ls +-l|readlink) +([~\w./@-]+) *; *)?python3 +- *<< *(['"])(\w+)\3 *$/.exec(header);
 const single=/^(ls +-l|readlink) +([~\w./@-]+)$/.exec(header);
 if(start?lines.pop()!==start[4]||lines.includes(start[4]!):!single||lines.length)return;
 const body=lines.join('\n');
 if(start&&(!/^import os$/m.test(body)||!body.includes('os.listdir(')||
    /\b(?:open|read|write|remove|rename|exec|eval|unlink|system|subprocess|popen|fork|socket|walk|scandir|environ|importlib)\b|\.\.|\\|\*\*/.test(body)))return;
 const paths=new Set<string>(),children=new Set<string>(),segments:string[]=[];
 const commandPaths=new Map<string,NonNullable<ReturnType<typeof installedCommand>>>();
 const expand=(value:string)=>{
  if(value.split('/').includes('..'))throw Error('ambiguous path');
  return value.startsWith('~/')?join(homedir(),value.slice(2)):value;
 };
 const bind=(path:string)=>{
  const link=installedCommand(path);
  if(!link)throw Error('unrecognized executable');
  commandPaths.set(path,link);
  return link;
 };
 let prelude='';
 const prefix=start??single;
 if(prefix?.[1]&&prefix[2]){
  const path=expand(prefix[2]);
  bind(path);
  segments.push(prefix[1]+' '+prefix[2]);
  prelude='import os,stat\nlink='+JSON.stringify(path)+'\n';
  prelude+=prefix[1]==='readlink'?'print(os.readlink(link))\n':
   "s=os.lstat(link)\nprint(stat.filemode(s.st_mode),s.st_nlink,s.st_uid,s.st_gid,s.st_size,link,'->',os.readlink(link))\n";
 }
 if(start)segments.push('python3 -');
 for(const match of body.matchAll(/(['"])([^'"\n]+)\1/g)){
  const value=match[2]!;
  if(!value.includes('/')){if(name.test(value))children.add(value);continue;}
  const path=expand(value);
  if(prefixes().some(root=>join(root,'bin')===dirname(path))){
   paths.add(dirname(bind(path).entry));
   continue;
  }
  const root=/^\/Applications\/[^/]+\.app\/Contents(?=\/|$)/.exec(path)?.[0]??packageOf(path);
  if(!root||!insideDirectory(root,path)||relative(root,path).split('/').some(s=>s&&(!name.test(s)||isSensitivePath(s))))return;
  paths.add(path);
 }
 if(start&&!paths.size||paths.size>8||children.size>24||commandPaths.size>4)return;
 if(body.includes('os.path.join(')){
  for(const parent of [...paths])for(const child of children){
   const path=join(parent,child);
   if(!isSensitivePath(child)&&existsSync(path)&&lstatSync(path).isDirectory())paths.add(path);
  }
 }
 const app=runtime('python3');
 if(!app||paths.size>32)return;
 const reads=[...paths].map(directory);
 const namesOnly=reads.map(({path})=>'(require-all (literal '+JSON.stringify(path)+') (vnode-type DIRECTORY))');
 const metadata=[...commandPaths].flatMap(([path,link])=>ancestors(path,link.entry));
 const box=boxedInvocation({...app,libs:[...app.libs,...namesOnly]},'python3',base,prelude+body,[],[...segments,app.exe+' -'],metadata);
 if(box)return {...box,software:true as const,env:{...box.env,HOME:homedir()},
  reads:[...reads,...[...commandPaths.values()].flatMap(link=>link.reads)]};
}

export function installedSoftwareQuery(command:string,base:string,search:()=>string|undefined){
 if(process.platform!=='darwin'||command.length>8192||!existsSync('/usr/bin/sandbox-exec'))return;
 try{return help(command,base,search)??listings(command,base);}catch{return;}
}
