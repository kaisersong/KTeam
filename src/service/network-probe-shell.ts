import {lookup} from 'node:dns/promises';
import {BlockList,isIP} from 'node:net';

const statusFormat=/^(?:[a-zA-Z0-9 _=.,:/+-]|\\n|%\{(?:http_code|response_code|time_total)\}){1,120}$/;
const dnsName=(value:string)=>value.length<=253&&value.split('.').every(label=>/^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(label));
export type NetworkProbe={executable:string;host:string;url?:string};

function probeUrl(value:string){
 if(value.length>512||!/^https?:\/\/[a-z\d./:?=%&_+~-]+$/i.test(value))return false;
 try{
  const url=new URL(value);
  if(!dnsName(url.hostname)||url.username||url.password||url.hash)return false;
  if(url.protocol==='http:'&&url.hostname!=='127.0.0.1'&&url.hostname!=='localhost')return false;
  return [...url.searchParams].every(([name,value])=>/^[\w.-]{1,64}$/.test(name)&&/^[\w.-]{0,100}$/.test(value)&&!/(?:token|secret|pass|auth|signature|(?:^|_)key)/i.test(name));
 }catch{return false;}
}

function curlStatus(args:string[]){
 let nullOutput=false,format=false,timeout=false,url=false;
 for(let i=args[0]==='-q'?1:0;i<args.length;i++){
  const arg=args[i]!;
  if(['-sS','-s','-S','-I'].includes(arg))continue;
  if(arg==='-o'&&!nullOutput&&args[i+1]==='/dev/null'){nullOutput=true;i++;continue;}
  if(arg==='-w'&&!format&&statusFormat.test(args[i+1]??'')){format=true;i++;continue;}
  if(arg==='-m'&&!timeout&&/^(?:[1-9]|[12]\d|30)$/.test(args[i+1]??'')){timeout=true;i++;continue;}
  if(!url&&probeUrl(arg)){url=true;continue;}
  return false;
 }
 return nullOutput&&format&&timeout&&url?args.find(arg=>probeUrl(arg)):undefined;
}

/** The inspection recognizes only these literal calls. Execution substitutes
 * system binaries and disables curl's per-user configuration before any option. */
export function networkProbe(name:string,args:string[]):NetworkProbe|undefined{
 if(name==='curl'){
  const url=curlStatus(args);
  if(url)return {executable:args[0]==='-q'?'/usr/bin/curl':'/usr/bin/curl -q',host:new URL(url).hostname,url:new URL(url).href};
 }
 if(name==='nslookup'&&args.length===1&&dnsName(args[0]!))return {executable:'/usr/bin/nslookup',host:args[0]!.toLowerCase()};
 if(name==='dscacheutil'&&process.platform==='darwin'&&args.length===5&&
    args[0]==='-q'&&args[1]==='host'&&args[2]==='-a'&&args[3]==='name'&&dnsName(args[4]!))return {executable:'/usr/bin/dscacheutil',host:args[4]!.toLowerCase()};
}

/** Only the authenticated task message supplies destinations, never a model tool argument. */
export function requestedProbeUrls(origin:{sender?:{kind?:string;userId?:string};sourceRef?:{kind?:string;envelope?:{act?:string}};text?:unknown}|undefined):string[]{
 if(origin?.sender?.kind!=='user'||origin.sender.userId!=='user.local'||origin.sourceRef?.kind!=='aimp_l0'||origin.sourceRef.envelope?.act!=='chat'||typeof origin.text!=='string')return [];
 return [...new Set((origin.text.match(/https?:\/\/[^\s<>"'`，。；、！？）】]+/gi)??[]).slice(0,16)
  .map(value=>value.replace(/[.]+$/,''))
  .filter(probeUrl).map(value=>new URL(value).href))];
}

export function probeWithinRequest(probe:NetworkProbe,urls:readonly string[]):boolean{
 return probe.url?urls.includes(probe.url):urls.some(url=>new URL(url).hostname===probe.host);
}

const prohibited=new BlockList();
prohibited.addSubnet('0.0.0.0',8);
prohibited.addSubnet('169.254.0.0',16);
prohibited.addSubnet('224.0.0.0',4);
prohibited.addSubnet('240.0.0.0',4);
const globalIpv6=new BlockList();globalIpv6.addSubnet('2000::',3,'ipv6');

/** Keep TLS hostname verification while pinning the socket destination and ignoring inherited proxies. */
export async function bindProbeAddress(probe:NetworkProbe):Promise<string>{
 if(!probe.url)return probe.executable;
 const url=new URL(probe.url),explicitLoopback=url.protocol==='http:'&&['localhost','127.0.0.1'].includes(probe.host);
 const family=isIP(probe.host);
 const addresses=family?[{address:probe.host,family}]:await lookup(probe.host,{all:true});
 const permitted=addresses.find(({address,family})=>family===4&&
  !prohibited.check(address)&&(!address.startsWith('127.')||explicitLoopback))??
  addresses.find(({address,family})=>family===6&&(globalIpv6.check(address,'ipv6')||explicitLoopback&&address==='::1'));
 if(!permitted)throw Error('network_probe_target_unavailable');
 const port=url.port||(url.protocol==='https:'?'443':'80');
 const address=permitted.family===6?'['+permitted.address+']':permitted.address;
 return probe.executable.replace(/ -q$/,'')+` -q --head --noproxy '*' --globoff --resolve '${probe.host}:${port}:${address}'`;
}
