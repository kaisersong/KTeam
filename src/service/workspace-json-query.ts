import {existsSync,realpathSync,statSync} from 'node:fs';
import {join} from 'node:path';
import {pythonJsonQuery} from '../protocol/python-json-query.js';
import {canonicalFile,directoryAccessCurrent,insideDirectory,type DirectoryAccess} from './directory-access.js';

const sandbox='/usr/bin/sandbox-exec';
const frameworks=['/Library/Developer/CommandLineTools','/Applications/Xcode.app/Contents/Developer']
 .map(base=>join(base,'Library/Frameworks/Python3.framework'));

// No shell, PATH lookup, user packages, local imports, network or writes. Apart
// from the OS and Apple Python runtime the profile exposes exactly one file.
export function workspaceJsonQuery(command:string,cwd:string,space:DirectoryAccess|undefined,privateRoot:string|undefined,permitted:(path:string)=>boolean){
 if(process.platform!=='darwin'||!space||!existsSync(sandbox))return;
 const query=pythonJsonQuery(command,cwd);
 if(!query)return;
 const {path,program}=query;
 if(!insideDirectory(space.directory,cwd)||!insideDirectory(space.directory,path)||privateRoot&&insideDirectory(privateRoot,path)||
    !directoryAccessCurrent(space)||canonicalFile(cwd)!==cwd||canonicalFile(path)!==path||!permitted(path))return;
 try{
  const file=statSync(path);
  if(!file.isFile()||file.nlink!==1||file.size>16*1024*1024)return;
  for(const framework of frameworks){
   const executable=join(framework,'Versions/Current/Resources/Python.app/Contents/MacOS/Python');
   if(!existsSync(executable))continue;
   const python=realpathSync(executable);
   if(!insideDirectory(framework,python)||statSync(python).uid!==0)continue;
   const profile=[
    '(version 1)','(deny default)','(allow sysctl-read)',
    '(allow process-exec (literal '+JSON.stringify(python)+'))',
    '(allow file-read* (literal "/") (subpath "/System/Library") (subpath "/usr/lib") (literal "/dev/null") (literal "/dev/urandom") (literal "/dev/random")',
    ' (subpath '+JSON.stringify(framework)+') (literal '+JSON.stringify(path)+'))',
   ].join('\n');
   return {profile,command:sandbox,args:['-p',profile,python,'-I','-B','-S','-'],stdin:program+'\n',env:{PATH:'/usr/bin:/bin'},path};
  }
 }catch{return;}
}
