import {KTeamError} from '../../errors.js';
import type {OfficialId,OfficialRelease} from '../../protocol/official-plugins.js';
import {officialVersion} from './workspace.js';

export const officialPackages={
 'kteam.brief':{slug:'brief',name:'简报',icon:'newspaper',summary:'查看今日消息、日程与邮件，管理盯办和简报安排。'},
 'kteam.nebula':{slug:'nebula',name:'本体星云',icon:'orbit',summary:'探索同事之间的协作关系、群消息和会议主题。'},
 'delivery.changes':{slug:'review',name:'版本评审',icon:'review',summary:'在本机分析 KTeam 公开版本的文件变化，整理评审记录。'},
} as const satisfies Record<OfficialId,unknown>;
const base='https://github.com/kaisersong/KTeam-Plugins/releases/';
const blocked=():never=>{throw new KTeamError('official_download_failed',502);};
export const maxCatalogBytes=16*1024;
export function releaseAsset(release?:OfficialRelease){
 if(!release)return base+'latest/download/catalog.json';
 const {id,version}=release;
 if(!Object.hasOwn(officialPackages,id)||!officialVersion.safeParse(version).success)blocked();
 const {slug}=officialPackages[id];
 return base+'download/'+slug+'-v'+version+'/'+slug+'.kteam';
}
export function trustedRedirect(from:URL,location:string){
 const next=new URL(location,from);
 if(next.protocol!=='https:'||next.username||next.password||next.port||next.hash)blocked();
 if(next.hostname==='github.com'&&from.hostname==='github.com'&&
  next.pathname.startsWith('/kaisersong/KTeam-Plugins/releases/download/')&&!next.search)return next;
 if(next.hostname==='release-assets.githubusercontent.com'||next.hostname==='objects.githubusercontent.com')return next;
 return blocked();
}

// URLs and request headers are fixed by the host. Never forward credentials or client context.
export async function downloadOfficial(release?:OfficialRelease,cancel?:AbortSignal){
 const timeout=AbortSignal.timeout(11_000);
 const signal=cancel?AbortSignal.any([cancel,timeout]):timeout;
 const limit=release?.bytes??maxCatalogBytes;
 let url=new URL(releaseAsset(release));
 // Some caches retain the old "latest" redirect or an expired asset ticket despite no-store.
 // Use the same public time bucket for everyone. No installation identifier is sent.
 url.searchParams.set('check',String(Math.floor(Date.now()/30_000)));
 try{
  for(let hop=0;hop<=3;hop++){
   const response=await fetch(url,{signal,redirect:'manual',credentials:'omit',cache:'no-store'});
   const location=response.headers.get('location');
   if([301,302,303,307,308].includes(response.status)&&location){
    await response.body?.cancel();
    url=trustedRedirect(url,location);
    continue;
   }
   if(response.status!==200||Number(response.headers.get('content-length'))>limit||!response.body){
    await response.body?.cancel();return blocked();
   }
   const reader=response.body.getReader(),chunks:Uint8Array[]=[];
   let length=0;
   for(;;){
    const item=await reader.read();
    if(item.done)break;
    length+=item.value.byteLength;
    if(length>limit){await reader.cancel();blocked();}
    chunks.push(item.value);
   }
   return Buffer.concat(chunks,length);
  }
 }catch{return blocked();}
 return blocked();
}
