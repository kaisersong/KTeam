import {execFileSync} from 'node:child_process';
import {lstatSync,readdirSync,readFileSync,realpathSync,statSync} from 'node:fs';
import {homedir,tmpdir} from 'node:os';
import {basename,dirname,isAbsolute,join,matchesGlob,relative,resolve} from 'node:path';
import {getConfigDir} from '../runtime/connector-paths.js';
import {canonicalFile,insideDirectory} from './directory-access.js';
import {scanShell,type Token,type Word} from './shell-words.js';
import {publicDownloadWorker,signedCliDiagnosticWorker,yzjDiagnosticRequirement} from './terminal-diagnostic-workers.js';

const commands:Record<string,string>={
 ls:'/bin/ls', file:'/usr/bin/file', stat:'/usr/bin/stat', cat:'/bin/cat', grep:'/usr/bin/grep',
 head:'/usr/bin/head', tail:'/usr/bin/tail', sed:'/usr/bin/sed', tr:'/usr/bin/tr', sort:'/usr/bin/sort', uniq:'/usr/bin/uniq', shasum:'/usr/bin/shasum',
};
const quote=(value:string)=>"'"+value.replaceAll("'","'\\''")+"'";
const literal=(token:Token):token is Word=>token.kind==='word'&&!token.refs.length&&!token.subs.length&&!token.statusRef&&!/[\x00-\x1f\x7f]/.test(token.value);
const pathReferencePattern=/^(?:\$[A-Za-z_][A-Za-z0-9_]*|"\$[A-Za-z_][A-Za-z0-9_]*(\/[A-Za-z0-9_./-]*)?")$/;
const pathReference=(token:Token):token is Word&{refs:[string]}=>token.kind==='word'&&token.refs.length===1&&
 !token.subs.length&&!token.unquotedGlob&&pathReferencePattern.test(token.raw);
const connectorHelpGroups=new Set(['auth','doc','sheet','calendar','contact','im','chat','file','approval','attendance','lightcloud','workreport']);
function recentGroupsQuery(values:readonly string[]){
 const [area,resource,action,...options]=values;
 if((area!=='im'&&area!=='chat')||resource!=='group'||action!=='recent'||options.length%2!==0||options.length>4)return false;
 const seen=new Set<string>();
 for(let i=0;i<options.length;i+=2){
  const flag=options[i]!,value=options[i+1]!;
  const max=flag==='--limit'?100:flag==='--page'?10000:0;
  if(!max||seen.has(flag)||!/^[1-9]\d{0,4}$/.test(value)||Number(value)>max)return false;
  seen.add(flag);
 }
 return true;
}
function connectorQuery(name:string,args:Word[]){
 if(!isAbsolute(name)||basename(name)!=='yzj-cli')return;
 const values=args.map(word=>word.value);
 if(values.length===1&&['--version','--help','whoami'].includes(values[0]!))return values;
 if(values.length>=2&&values.length<=4&&values.at(-1)==='--help'&&connectorHelpGroups.has(values[0]!)&&
    values.slice(1,-1).every(value=>/^[a-z][a-z0-9.-]{0,31}$/.test(value)))return values;
 if(recentGroupsQuery(values))return values;
}
const echoPath=(name:string,args:Word[])=>name==='echo'&&args.length===1&&args[0]?.raw==='"$PATH"';
type Stage={words:Word[];redirect:string;next:string};
const separator=new Set([';','|','&&','||']);
const versionPattern=/^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const safeOutputFormat=/^(?:[a-zA-Z0-9 _=.,:/+-]|\\n|%%|%\{(?:http_code|response_code|time_total|size_download|content_type)\}){0,160}$/;

function stagesOf(command:string):Stage[]|undefined{
 let tokens:Token[];
 try{tokens=scanShell(command.trim());}catch{return;}
 const stages:Stage[]=[];
 let words:Word[]=[],redirect='';
 for(let i=0;i<tokens.length;i++){
  const token=tokens[i]!;
  if(literal(token)||pathReference(token)){if(redirect)return;words.push(token);continue;}
  if(token.kind!=='op')return;
  if(separator.has(token.value)){
   if(!words.length)return;
   stages.push({words,redirect,next:token.value});
   words=[];redirect='';continue;
  }
  const descriptor=words.at(-1);
  if(redirect||descriptor?.raw!=='2'||command.trim()[descriptor.start+1]!=='>')return;
  if(token.value==='>&1')redirect=' 2>&1';
  else if(token.value==='>'){
   const target=tokens[++i];
   if(!target||!literal(target)||target.value!=='/dev/null')return;
   redirect=' 2>/dev/null';
  }else return;
  words.pop();
 }
 if(words.length)stages.push({words,redirect,next:''});
 else if(stages.at(-1)?.next!==';')return;
 if(!stages.length||stages.length>32)return;
 const first=stages[0]!,assignment=first.words[0];
 const binding=first.words.length===1&&first.next===';'&&!first.redirect&&assignment&&literal(assignment)&&
  /^([A-Za-z_][A-Za-z0-9_]*)=(\/.+)$/.exec(assignment.value);
 if(!binding)return stages;
 const [,variable,path]=binding;
 if(!path||assignment.unquotedGlob||/^(?:PATH|IFS|ENV|SHELL|HOME|BASH_ENV|(?:DY)?LD_.*)$/i.test(variable!))return;
 stages.shift();
 // A binding is discarded rather than executed. Only the fixed CLI command
 // and actual filesystem operands may use its literal path.
 let used=false;
 for(let i=0;i<stages.length;i++){
  const stage=stages[i]!,[head,...args]=stage.words;
  if(!head)return;
  const referenced=stage.words.filter(pathReference);
  if(!referenced.length)continue;
  if(referenced.some(word=>word.refs[0]!==variable||!word.raw.startsWith('"')&&/\s/.test(path)))return;
  const resolved=(word:Word)=>{
   const value=path+(pathReferencePattern.exec(word.raw)?.[1]??'');
   return {...word,value,raw:quote(value),refs:[]};
  };
  if(pathReference(head)){
   const executable=resolved(head);
   if(referenced.length!==1||!connectorQuery(executable.value,args))return;
   stage.words[0]=executable;
  }else{
   const metadata=Object.hasOwn(commands,head.value)&&metadataArguments(head.value,args,stages[i-1]?.next==='|');
   if(!metadata||referenced.some(word=>!metadata.paths.includes(word)))return;
   stage.words=stage.words.map(word=>pathReference(word)?resolved(word):word);
  }
  used=true;
 }
 return used?stages:undefined;
}

function downloadOptions(words:Word[]){
 const args=words.map(word=>word.value);
 if(words.some(word=>word.unquotedGlob))return;
 const options={url:'',destination:'',redirect:false,fail:false,timeout:30,format:''};
 for(let i=0;i<args.length;i++){
  const value=args[i]!;
  if(/^-[fsSL]+$/.test(value)){options.fail ||= value.includes('f');options.redirect ||= value.includes('L');continue;}
  if(['--fail','--silent','--show-error','--location'].includes(value)){options.fail ||= value==='--fail';options.redirect ||= value==='--location';continue;}
  if(['-o','--output'].includes(value)&&!options.destination){options.destination=args[++i]??'';continue;}
  if(['-w','--write-out'].includes(value)&&!options.format){options.format=args[++i]??'';if(!safeOutputFormat.test(options.format))return;continue;}
  if(['-m','--max-time'].includes(value)){
   const time=args[++i]??'';
   if(!/^(?:[1-9]|[1-5][0-9]|60)$/.test(time))return;
   options.timeout=Number(time);continue;
  }
  if(options.url||!/^https?:\/\/[A-Za-z0-9.-]+(?:\/[A-Za-z0-9._~!$&'()*+,;=:@%/-]*)?$/i.test(value))return;
  try{
   const url=new URL(value);
   if(!url.hostname.includes('.')||url.port||url.username||url.password)return;
   options.url=url.href;
  }catch{return;}
 }
 if(options.url&&options.destination&&options.destination!=='/dev/null'&&options.destination!=='-')return options;
}

function metadataArguments(name:string,args:Word[],piped:boolean):{flags:string[];paths:Word[]}|undefined{
 const flags:string[]=[];
 if(name==='ls'){
  while(args[0]?.value.startsWith('-')&&args[0].value!=='--'){
   const option=args.shift()!.value;
   if(!/^-[1aAbcCdfFgGhiklmnopqrsStTuUvwx]+$/.test(option))return;
   flags.push(option);
  }
 }else if(name==='stat'&&args[0]?.value==='-f'){
  const [option,pattern]=args.splice(0,2);
  if(process.platform!=='darwin'||!pattern||!/^(?:%[ildNpsz]|\s){1,64}$/.test(pattern.value))return;
  flags.push(option!.value,pattern.value);
 }else if(name==='head'||name==='tail'){
  const first=args[0]?.value;
  if(first&&/^-[0-9]{1,5}$/.test(first))flags.push(args.shift()!.value);
  else if(first==='-n'||first==='-c'){
   const [option,n]=args.splice(0,2);
   if(!n||!/^\d{1,5}$/.test(n.value))return;
   flags.push(option!.value,n.value);
  }
  if(!args.length&&!piped)return;
 }else if(name==='grep'){
  const [mode,pattern]=args.splice(0,2);
  if(!mode||!pattern||!['-ho','-oh','-v','-Fv','-vF','-c','-Fc','-n'].includes(mode.value)||(!args.length&&!piped))return;
  if(['-c','-Fc','-n'].includes(mode.value)&&(!piped||args.length))return;
  flags.push(mode.value,'-e',pattern.value);
 }else if(name==='tr'){
  if(!piped||args.length!==2||args.some(word=>!word.value||word.value.startsWith('-')))return;
  return {flags:args.map(word=>word.value),paths:[]};
 }else if(name==='sed'){
  const [quiet,script]=args;
  if(!piped||args.length!==2||quiet?.value!=='-n'||!script||!/^\d{1,4}(?:,\d{1,4})?p$/.test(script.value))return;
  return {flags:[quiet.value,script.value],paths:[]};
 }else if(name==='sort'||name==='uniq'){
  if(!piped||args.length&&!(name==='uniq'&&args.length===1&&args[0]?.value==='-c'))return;
  return {flags:args.map(word=>word.value),paths:[]};
 }else if(name==='shasum'){
  if(args.shift()?.value!=='-a'||args.shift()?.value!=='256')return;
  flags.push('-a','256');
 }
 if(args[0]?.value==='--')args.shift();
 if(args.some(word=>!word.value||word.value.startsWith('-'))||!args.length&&['file','stat','cat','shasum'].includes(name))return;
 return {flags,paths:args};
}

export function diagnosticShell(command:string){
 if(process.platform==='win32'||!/(?:\bls\b|\bfile\b|\bstat\b|\bshasum\b|\byzj-cli\b|\bcurl\b)/.test(command))return;
 const stages=stagesOf(command);
 if(!stages)return;
 let download=false,diagnostic=false;
 for(let i=0;i<stages.length;i++){
  const [head,...args]=stages[i]!.words,piped=stages[i-1]?.next==='|';
  if(!head||!literal(head)||head.unquotedGlob)return;
  const name=head.value;
  if(!echoPath(name,args)&&args.some(word=>!literal(word)))return;
  if(name==='curl'){if(piped||!downloadOptions(args))return;download=true;}
  else if(name==='cd'){if(piped||stages[i]!.next!=='&&'||args.length!==1||args[0]?.unquotedGlob||!args[0]?.value)return;}
  else if(name==='echo'){if(args.some(word=>word.unquotedGlob))return;}
  else if(name==='true'){if(args.length)return;}
  else if(connectorQuery(name,args)){diagnostic=true;}
  else if(Object.hasOwn(commands,name)&&metadataArguments(name,args,piped)){
   diagnostic ||= ['ls','file','stat','shasum'].includes(name)||['cat','grep'].includes(name)&&args.some(word=>word.value.includes('/tools/yzj-cli/'));
  }
  else return;
 }
 if(download||diagnostic)return {stages,download};
}

type Diagnostics=NonNullable<ReturnType<typeof diagnosticShell>>;
const runtimeLauncher=/^launchers\/[a-f\d]{16}\/yzj-cli$/;
const visibleRuntimePath=/^(?:yzj-cli(?:\.old)?|backups(?:\/[\w.-]+)?|launchers(?:\/[a-f\d]{16}(?:\/yzj-cli)?)?)?$/;
function resolveGlobs(raw:string,allowed:(path:string)=>boolean):string[]{
 const characters=/[*?\[]/;
 if(!characters.test(raw))return [raw];
 const parent=dirname(raw),pattern=basename(raw);
 const bases=characters.test(parent)?resolveGlobs(parent,allowed):[parent];
 const output:string[]=[];
 for(const base of bases){
  if(!allowed(base))throw Error('diagnostic_path_denied');
  const matches=readdirSync(base).filter(name=>!name.startsWith('.')&&matchesGlob(name,pattern)).sort();
  for(const name of matches)output.push(join(base,name));
  if(output.length>128)throw Error('diagnostic_glob_limit');
 }
 return output.length?output:[raw];
}

export function prepareDiagnosticShell(plan:Diagnostics,cwd:string,workspace:string,permitted:(path:string)=>boolean,privateRoot?:string){
 try{
  const home=realpathSync(homedir()),tmpRoots=[canonicalFile('/tmp'),canonicalFile(tmpdir())].filter((p):p is string=>!!p);
  const runtime=resolve(getConfigDir(),'tools','yzj-cli',process.platform+'-'+process.arch);
  const localPackage=join(home,'.local','node','lib','node_modules','@yunzhijia','cli');
  const localBin=join(home,'.local','node','bin','yzj-cli'),npmNative=join(localPackage,'bin','yzj-cli');
  const privatePath=privateRoot&&canonicalFile(privateRoot);
  const touched=new Map<string,'read'|'write'>();
  const effective:string[]=[];
  const outputs=new Set<string>();
  const temp=(path:string)=>tmpRoots.some(root=>insideDirectory(root,path));
  const normalize=(raw:string,base:string)=>{
   if(raw.split('/').includes('..'))throw Error('diagnostic_path_traversal');
   const path=raw==='~'?home:raw.startsWith('~/')?join(home,raw.slice(2)):resolve(base,raw);
   return path==='/tmp'||path.startsWith('/tmp/')?join(tmpRoots[0]??'/tmp',relative('/tmp',path)):path;
  };
  const safePath=(path:string,name:string,kind:'file'|'directory'|'any')=>{
   const actual=canonicalFile(path);
   if(!actual)return false;
   const runtimePath=insideDirectory(runtime,path)&&visibleRuntimePath.test(relative(runtime,path));
   const localLink=name==='ls'&&path===localBin&&actual===join(localPackage,'scripts','run.js');
   if(!localLink&&actual!==path)return false;
   if(!runtimePath&&!localLink&&!(path===npmNative&&['version','ls','file','stat','shasum'].includes(name))){
    if(!permitted(path)||privatePath&&insideDirectory(privatePath,path))return false;
    const content=['cat','grep','head','tail'].includes(name);
    if(!temp(path)&&!insideDirectory(workspace,path)&&(content||!insideDirectory(home,path)))return false;
   }
   if(runtimePath&&['cat','grep','head','tail'].includes(name)&&kind!=='directory'&&!runtimeLauncher.test(relative(runtime,path)))return false;
   try{
    if(localLink)return kind==='any';
    const info=lstatSync(path);
    if(temp(path)&&info.uid!==process.getuid?.()&&kind!=='directory'&&!(info.isDirectory()&&tmpRoots.includes(path)))return false;
    if(info.isFile()&&['cat','grep','head','tail'].includes(name)&&info.nlink!==1)return false;
    return kind==='directory'?info.isDirectory():kind==='file'?info.isFile():info.isFile()||info.isDirectory();
   }catch(error){
    return (error as NodeJS.ErrnoException).code==='ENOENT'&&kind!=='directory'&&(name==='ls'||outputs.has(path));
   }
  };
  let base=cwd;
  const node='/usr/bin/env -i ELECTRON_RUN_AS_NODE=1 '+quote(process.execPath)+' -e ';
  const output:string[]=[];
  for(let i=0;i<plan.stages.length;i++){
   const {words,redirect,next}=plan.stages[i]!,{value:name}=words[0]!;
   const args=words.slice(1),piped=plan.stages[i-1]?.next==='|';
   let invocation:string;
   if(name==='cd'){
    const path=normalize(args[0]!.value,base);
    if(!safePath(path,'cd','directory'))return;
    base=path;invocation='cd '+quote(path);
   }else if(name==='curl'){
    const options=downloadOptions(args)!;
    const path=normalize(options.destination,base);
    if(!temp(dirname(path))||canonicalFile(dirname(path))!==dirname(path)||!permitted(path)||!statSync(dirname(path)).isDirectory())return;
    try{lstatSync(path);return;}catch(error){if((error as NodeJS.ErrnoException).code!=='ENOENT')return;}
    outputs.add(path);touched.set(path,'write');options.destination=path;
    invocation=node+quote(publicDownloadWorker)+' '+quote(JSON.stringify(options));
    effective.push('/usr/bin/curl '+args.map(word=>quote(word.value)).join(' '));
   }else if(name==='echo'){
    invocation=echoPath(name,args)?'/usr/bin/printf '+quote('%s\n')+' "$PATH"':'/bin/echo'+args.map(word=>' '+quote(word.value)).join('');
   }else if(name==='true'){
    invocation='/usr/bin/true';
   }else if(isAbsolute(name)&&basename(name)==='yzj-cli'){
    const path=normalize(name,base),query=connectorQuery(name,args);
    if(!query)return;
    const version=query.length===1&&query[0]==='--version';
    if(version&&path===localBin&&realpathSync(path)===join(localPackage,'scripts','run.js')){
     const manifest=join(localPackage,'package.json'),info=lstatSync(manifest);
     if(!info.isFile()||info.size>65536||realpathSync(manifest)!==manifest)return;
     const pkg=JSON.parse(readFileSync(manifest,'utf8'));
     if(pkg.name!=='@yunzhijia/cli'||typeof pkg.version!=='string'||!versionPattern.test(pkg.version))return;
     touched.set(manifest,'read');
     invocation='/usr/bin/printf '+quote('yzj-cli %s\n')+' '+quote(pkg.version);
    }else{
     if(process.platform!=='darwin'||path!==join(runtime,'yzj-cli')&&!(version&&(temp(path)||path===npmNative))||!safePath(path,'version','file'))return;
     execFileSync('/usr/bin/codesign',['--verify','--strict','-R='+yzjDiagnosticRequirement,path],{stdio:'ignore',timeout:3500});
     touched.set(path,'read');
     effective.push(path+' '+query.join(' '));
     const usesAccount=query[0]==='whoami'||recentGroupsQuery(query);
     invocation=node+quote(signedCliDiagnosticWorker)+' '+quote(JSON.stringify({source:path,requirement:yzjDiagnosticRequirement,query,home:usesAccount?home:undefined}));
    }
   }else{
    const {flags,paths}=metadataArguments(name,args,piped)!;
    const references=paths.length?paths:[...(name==='ls'?[{value:'.',unquotedGlob:false}]:[])];
    const files=references.flatMap(word=>{
     const path=normalize(word.value,base);
     return word.unquotedGlob?resolveGlobs(path,parent=>safePath(parent,name,'directory')):[path];
    });
    const kind=name==='ls'||name==='stat'?'any':'file';
    if(files.some(path=>!safePath(path,name,kind)))return;
    for(const path of files)if(!touched.has(path))touched.set(path,'read');
    const executable=commands[name]!;
    effective.push(executable+words.slice(1).map(word=>' '+word.raw).join(''));
    invocation=(name==='file'||name==='shasum'?'/usr/bin/env -i ':'')+executable+[...flags,...files].map(word=>' '+quote(word)).join('');
   }
   output.push(invocation+redirect+(next?' '+next:''));
   effective.push(words.map(word=>word.raw).join(' '));
  }
  return {command:output.join(' '),touched,effective};
 }catch{return;}
}
