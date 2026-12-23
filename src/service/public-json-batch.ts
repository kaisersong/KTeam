import {isIP} from 'node:net';
import {scanShell,type Word} from './shell-words.js';

export interface JsonReadReport {
 title:string;
 statusPrefix:string;
 errorPrefix:string;
 caption:string;
 filter:string;
 lines:number;
}

// Anonymous GETs to public JSON documents and public read API routes. Validate
// query semantics before DNS resolution. In particular, an embedded URL in an
// oEmbed request must itself identify a public post.
export function publicJsonUrl(raw:string){
 if(raw.length>2048||!/^[\x21-\x7e]+$/.test(raw)||/[\\#]/.test(raw))return;
 let url:URL;
 try{url=new URL(raw);}catch{return;}
 if(url.protocol!=='https:'||url.username||url.password||url.port||!url.hostname.includes('.')||
    isIP(url.hostname)||/(?:^|\.)(?:localhost|local|internal)$/.test(url.hostname)||url.href!==raw)return;
 const params=[...url.searchParams];
 const path=url.pathname;
 if(!url.search&&/^\/(?:[\w.-]+\/)*[\w.-]+\.json$/.test(path))return url.href;
 if(url.hostname==='api.fxtwitter.com'){
  if(/^\/2\/profile\/[A-Za-z0-9_]{1,15}\/statuses$/.test(path)&&
     (!params.length||params.length===1&&params[0]![0]==='count'&&/^(?:[1-9]\d?|100)$/.test(params[0]![1])))return url.href;
  if(/^\/(?:2\/)?status\/[1-9]\d{0,19}$/.test(path)&&!params.length)return url.href;
  if(path!=='/2/trends'&&path!=='/2/search')return;
  if(new Set(params.map(([key])=>key)).size!==params.length)return;
  for(const [key,value] of params){
   if(key==='count'&&/^(?:[1-9]\d?|100)$/.test(value))continue;
   if(path==='/2/search'&&(key==='q'&&/^[\p{L}\p{N} _-]{1,100}$/u.test(value)||key==='feed'&&['top','latest'].includes(value)))continue;
   return;
  }
  if(path==='/2/trends'||url.searchParams.has('q'))return url.href;
 }
 if((url.hostname==='publish.x.com'||url.hostname==='publish.twitter.com')&&path==='/oembed'&&params.length<=2&&url.searchParams.getAll('url').length===1&&
    params.every(([key,value])=>key==='url'?/^https:\/\/x\.com\/[\w]{1,15}\/status\/[1-9]\d{0,19}$/.test(value):key==='omit_script'&&value==='1'))return url.href;
}

function words(line:string){
 const tokens=scanShell(line);
 if(tokens.some(token=>token.kind!=='word'||token.unquotedGlob||token.subs.length||token.statusRef))return;
 return tokens as Word[];
}

const field='(?:\\.[A-Za-z_][A-Za-z_0-9]*|keys|null)';
const expression=field+'(?:\\s*//\\s*'+field+')*';
const entry='[A-Za-z_][A-Za-z_0-9]*\\s*:\\s*(?:'+expression+'|\\(\\s*'+expression+'\\s*\\))';
const objectProjection=new RegExp('^\\s*\\{\\s*'+entry+'(?:\\s*,\\s*'+entry+'){0,15}\\s*\\}\\s*$');

type DownloadParser<T>=(args:Word[],publicUrl:(raw:string)=>string|undefined)=>T|undefined;

/** Compile a finite table of literal calls. No function body or shell binding
 * from the caller is passed to an interpreter. Unrecognized statements fail
 * the whole batch before any requests or files are created. */
export function publicJsonBatch<T extends {url:string;destination:string}>(command:string,download:DownloadParser<T>){
 if(command.length>8192||!command.includes('()')||!command.includes('jq'))return;
 const lines=command.trim().split('\n').map(line=>line.trim()).filter(Boolean);
 const [assignment,definition,bindings,title,capture,status,caption,projection,end,...calls]=lines;
 if(end!=='}'||!calls.length||calls.length>16)return;
 const ua=/^([A-Za-z_][A-Za-z0-9_]*)="([A-Za-z][A-Za-z0-9.-]{0,40}\/[0-9][0-9.]{0,15})"$/.exec(assignment!);
 const fn=/^([a-z][a-z0-9_]*)\(\)\s*\{$/.exec(definition!);
 const vars=/^([a-z]\w*)="\$1";\s*([a-z]\w*)="\$2";\s*([a-z]\w*)="(\.tmp[-_][a-z0-9_-]*)\$(\w+)\.json"$/.exec(bindings!);
 const label=/^echo "([ A-Za-z0-9_.:=-]*)\$(\w+)"$/.exec(title!);
 const request=/^([a-z]\w*)=\$\((curl\s+.+)\s+2>&1\)\s*\|\|\s*echo "([ A-Za-z0-9_.:=-]*)\$(\w+)"$/.exec(capture!);
 const http=/^echo "([ A-Za-z0-9_.:=-]*)\$(\w+)"$/.exec(status!);
 const heading=/^echo "([ A-Za-z0-9_./:=-]*)"$/.exec(caption!);
 const jq=/^jq\s+-c\s+'([^']{1,512})'\s+"\$(\w+)"\s+2>&1\s*\|\s*head\s+-n\s+([1-9]\d?)$/.exec(projection!);
 if(!ua||!fn||!vars||!label||!request||!http||!heading||!jq||
    vars[1]!==vars[5]||vars[1]!==label[2]||request[1]!==request[4]||request[1]!==http[2]||
    vars[3]!==jq[2]||!objectProjection.test(jq[1]!)||new Set([ua[1],vars[1],vars[2],vars[3],request[1]]).size!==5)return;
 try{
  const curl=words(request[2]!);
  if(!curl)return;
  const rows=[];
  for(const call of calls){
   const args=words(call);
   if(args?.length!==3||args.some(word=>word.refs.length)||args[0]!.value!==fn[1])return;
   const name=args[1]!.value,url=args[2]!.value,destination=vars[4]+name+'.json';
   if(!/^[a-z0-9][a-z0-9_-]{0,62}$/i.test(name))return;
   const values=new Map([[ua[1],ua[2]!],[vars[2],url],[vars[3],destination]]);
   const resolved:Word[]=[];
   for(const word of curl.slice(1)){
    if(!word.refs.length){resolved.push(word);continue;}
    const value=values.get(word.refs[0]);
    if(value===undefined||word.refs.length!==1||word.raw!=='"$'+word.refs[0]+'"')return;
    resolved.push({...word,value,refs:[]});
   }
   const options=download(resolved,publicJsonUrl);
   if(!options||options.destination!==destination||options.url!==url)return;
   const report:JsonReadReport={title:label[1]+name,statusPrefix:http[1]!,errorPrefix:request[3]!,caption:heading[1]!,filter:jq[1]!,lines:Number(jq[3])};
   rows.push({options,report,curlArgs:resolved.map(word=>word.value)});
  }
  return rows;
 }catch{return;}
}
