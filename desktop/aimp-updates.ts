import {unwatchFile,watchFile} from 'node:fs';
import {join} from 'node:path';

// The host is detached and may outlive the renderer. Watch metadata only:
// the renderer must still request the main client's authenticated projection.
// Watching the path (not an open inode) survives atomic replacement of mail.
export function watchAimpUpdates(root:string,changed:()=>void,interval=2000){
 let closed=false,scheduled:NodeJS.Timeout|undefined;
 const notify=()=>{
  if(closed||scheduled)return;
  scheduled=setTimeout(()=>{
   scheduled=undefined;
   if(!closed)changed();
  },100);
  scheduled.unref();
 };
 const paths=['aimp-network.json','peer-inbox.sqlite','aimp-replies.sqlite','aimp-auto-reply.sqlite','aimp-collaboration.sqlite'].map(name=>join(root,name));
 for(const path of paths)watchFile(path,{persistent:false,interval},notify);
 return ()=>{
  closed=true;
  clearTimeout(scheduled);
  for(const path of paths)unwatchFile(path,notify);
 };
}
