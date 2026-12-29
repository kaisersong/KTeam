import {fileURLToPath} from 'node:url';

// The second argument of read(fd, buffer, ...) can be uninitialized memory.
// Only file-to-file operations take a second path. Never inspect I/O payloads.
const twoPaths=/^(?:copyFile|cp|link|rename|symlink)(?:Sync)?$/;
export function fsPathArguments(fn:string,args:unknown[]):string[]{
 const name=fn.replace(/^promises\./,'');
 const paths:string[]=[];
 for(const arg of args.slice(0,twoPaths.test(name)?2:1)){
  const path=arg instanceof URL?fileURLToPath(arg):Buffer.isBuffer(arg)?arg.toString():arg;
  if(typeof path==='string'&&(path.includes('/')||path.includes('\\')))paths.push(path);
 }
 return paths;
}
