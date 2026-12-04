import {spawnSync} from 'node:child_process';
import {basename} from 'node:path';
import type {FileMutation} from '../service/file-mutation-approval.js';

// Resolve the relative filename in the verified directory, with no shell.
const unlinkFile=`
const fs=require('node:fs');
const [dev,ino,name,version,force]=process.argv.slice(1);
const parent=fs.statSync('.',{bigint:true});
if(String(parent.dev)!==dev||String(parent.ino)!==ino)process.exit(2);
const file='./'+name;
try{
 const before=fs.lstatSync(file,{bigint:true});
 const current=[before.dev,before.ino,before.mtimeNs,before.ctimeNs,before.size].join(':');
 if(!before.isFile()||before.nlink!==1n||current!==version)process.exit(2);
 fs.unlinkSync(file);
}catch(error){
 if(error.code!=='ENOENT'||force!=='true')process.exit(1);
}
`;

export function removeOneWorkspaceFile(target:FileMutation){
 const result=spawnSync(process.execPath,['-e',unlinkFile,target.parent.dev,target.parent.ino,basename(target.path),target.version,String(!!target.force)],{
  cwd:target.parent.path,env:process.versions.electron?{ELECTRON_RUN_AS_NODE:'1'}:{},stdio:'ignore',timeout:10000,
 });
 if(result.status===0)return {code:0,text:''};
 if(result.status===2)return {code:1,text:'Error: 文件或其所在目录已变化，请重新确认目标。'};
 return {code:1,text:'Error: 无法删除指定文件。请检查文件权限和状态。'};
}
