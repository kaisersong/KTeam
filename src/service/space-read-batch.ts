import {existsSync,lstatSync,readdirSync} from 'node:fs';
import {join,relative,resolve} from 'node:path';
import {isSensitivePath} from '../../runtime-core/src/ai/permissions/sensitive-paths.js';
import {canonicalFile,insideDirectory} from './directory-access.js';
import {scanShell} from './shell-words.js';
import {boxedInvocation,runtime} from './space-data-box.js';
import {spaceFileVersion} from './space-python-files.js';

// Compile a sequence of inspections into a single read-only projection. There
// is no shell, PATH lookup, redirection or invocation of utilities from disk.
export function spaceReadBatch(command:string,base:string,root:string){
 if(process.platform!=='darwin'||!existsSync('/usr/bin/sandbox-exec')||command.length>16384||/[\r\0]/.test(command)||!/[;|\n]/.test(command)||!command.trim())return;
 try{
  const app=runtime('python3');
  if(!app)return;
  const segments:string[]=[],reads:{path:string;version:string[]}[]=[],program:string[]=[];
  const bind=(path:string,directory=false)=>{
   if(reads.length>=160||!insideDirectory(root,path)||canonicalFile(path)!==path||
      relative(root,path).split('/').some(p=>p.startsWith('.')||isSensitivePath(p.toLowerCase())))throw Error('unbound operand');
   const st=lstatSync(path,{bigint:true});
   const version=directory&&st.isDirectory()?[st.dev,st.ino,st.mtimeNs,st.ctimeNs].map(String):
    !directory?spaceFileVersion(path):undefined;
   if(!version)throw Error('unbound file');
   reads.push({path,version});
  };
  let cwd=base;
  const lines=command.trim().split('\n');
  const first=lines.shift()!;
  const doc=/python3 +- *<< *(['"])(\w+)\1 *$/.exec(first);
  if(!doc&&lines.length)return;
  const body=doc?lines.splice(0,lines.indexOf(doc[2]!)).join('\n'):'';
  if(doc&&(!body||lines.shift()!==doc[2]||!doc.index&&!lines.length))return;
  const head=doc?first.slice(0,doc.index):first;
  const script=()=>{
   if(!doc)return;
   segments.push('python3 -');
   if(/\b(?:socket|exec|eval|subprocess|unlink|remove|write|system|fork|spawn)\b|__|\*\*|, *['"][wax]/.test(body))throw Error('mutable');
   // Only explicitly listed directories can supply inputs for computed filenames.
   for(const m of body.matchAll(/\bos\.listdir\(['"]([\w./-]+)['"]\)/g)){
    const path=resolve(cwd,m[1]!);
    if(!reads.some(r=>r.path===path))throw Error('missing listing');
    for(const name of readdirSync(path).sort())bind(join(path,name));
   }
   program.push('exec('+JSON.stringify(body)+',{})');
  };
  // Project metadata from bounded, versioned entries. Never forward an -exec action.
  function manifest(path:string,depth:number){
   bind(path,true);
   for(const name of readdirSync(path).sort()){
    const child=join(path,name);
    const st=lstatSync(child);
    if(st.isDirectory()){
     if(depth>1)manifest(child,depth-1);
    }else{
     bind(child);
     const line=st.mtime.toISOString()+' '+st.size+' '+relative(cwd,child);
     program.push('print('+JSON.stringify(line)+')');
    }
   }
  }
  function sequence(source:string){
   if(!source.trim())return;
   const tokens=scanShell(source.trim().replace(/(?:;|&&)$/,''));
   let argv:string[]=[];
   for(const token of [...tokens,{kind:'op' as const,value:';'}]){
    if(token.kind==='word'){
     if(token.refs.length||token.subs.length||token.statusRef||token.unquotedGlob)throw Error('dynamic');
     argv.push(token.value);continue;
    }
    if(![';','&&','>&1'].includes(token.value))throw Error('operator');
    if(token.value==='>&1'){
     if(argv.pop()!=='2')throw Error('redirect');
     continue;
    }
    segments.push(argv.join(' '));
    const [op,...args]=argv;
    argv=[];
    if(op==='cd'&&args.length===1&&program.length===0){
     cwd=resolve(cwd,args[0]!);bind(cwd,true);
    }else if(op==='echo'){
     program.push('print('+JSON.stringify(args.join(' '))+')');
    }else if(op==='ls'){
     while(/^-[laA1]+$/.test(args[0]??''))args.shift();
     if(args.length>1)throw Error('listing');
     const path=resolve(cwd,args[0]??'.');bind(path,true);
     program.push('listing('+JSON.stringify(path)+','+limit+')');
    }else if((op==='cat'||op==='sha256sum')&&args.length){
     for(const name of args){
      if(name.startsWith('-'))throw Error('option');
      const path=resolve(cwd,name);bind(path);
      program.push('show('+JSON.stringify(path)+','+JSON.stringify(name)+','+(op==='cat'?'False':'True')+')');
     }
    }else throw Error('unsupported projection');
   }
  }
  let limit=256;
  function project(source:string){
   if(!doc&&/(?:^|&&) *find /.test(source)){
    const [prefix,query,extra]=source.split('&&');
    if(extra!==undefined)throw Error('unsupported prefix');
    if(query!==undefined)sequence(prefix!);
    const alternatives=(query??prefix!).split('||');
    if(alternatives.length>2)throw Error('ambiguous query');
    let rootPath='',depth=0;
    for(const alternative of alternatives){
     const match=/^find +([\w./-]+) +-maxdepth +([1-4]) +-type +f +(.+)$/.exec(alternative.trim());
     if(!match)throw Error('unbounded query');
     const path=resolve(cwd,match[1]!);
     if(rootPath&&(path!==rootPath||depth!==Number(match[2])))throw Error('changed scope');
     rootPath=path;depth=Number(match[2]);
     const action=match[3]!.replace(/ +2>\/dev\/null$/,'');
     if(/^-exec +ls +-[al]+ +\{\} +\\;$/.test(action))segments.push('ls -la');
     else if(!/^-printf +'[%TYmdHMsSp0-9 :\\n-]+'$/.test(action))throw Error('unknown action');
     segments.push(alternative.trim());
    }
    program.push('print("Space · UTC / bytes / path")');
    manifest(rootPath,depth);
    return;
   }
   const filter=/\| *(?:head +-(\d+)|sed +-n +'1,(\d+)p') *$/.exec(source);
   if(filter){
    limit=Math.min(256,Number(filter[1]??filter[2]));
    segments.push(filter[0].slice(1).trim());
    source=source.slice(0,filter.index);
    if(!/(?:^|;|&&) *ls +[^;|]+$/.test(source))throw Error('filter');
   }
   sequence(source);
  }
  project(head);
  script();
  if(lines.length)project(lines.join(';'));
  if(!reads.length||!program.length||segments.length>32||!insideDirectory(root,cwd))return;
  return boxedInvocation(app,'python3',cwd,worker+program.join('\n'),reads,segments);
 }catch{return;}
}

const worker=String.raw`
import hashlib,os,stat
def listing(path,limit):
    for name in sorted(os.listdir(path))[:limit]:
        print(name)
def show(path,name,digest):
    fd=os.open(path,os.O_RDONLY|os.O_NOFOLLOW|os.O_NONBLOCK)
    s=os.fstat(fd)
    if not stat.S_ISREG(s.st_mode) or s.st_nlink!=1 or s.st_size>16777216: raise PermissionError()
    with os.fdopen(fd,'rb') as stream: value=stream.read(16777217)
    if digest: print(hashlib.sha256(value).hexdigest(),name)
    else: print(value.decode('utf8','replace'),end='')
`;
