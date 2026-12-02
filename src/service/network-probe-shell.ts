const statusFormat=/^(?:[a-zA-Z0-9 _=.,:/+-]|\\n|%\{(?:http_code|response_code|time_total)\}){1,120}$/;
const dnsName=(value:string)=>value.length<=253&&value.split('.').every(label=>/^[a-z\d](?:[a-z\d-]{0,61}[a-z\d])?$/i.test(label));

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
 return nullOutput&&format&&timeout&&url;
}

/** The inspection recognizes only these literal calls. Execution substitutes
 * system binaries and disables curl's per-user configuration before any option. */
export function networkProbeExecutable(name:string,args:string[]){
 if(name==='curl'&&curlStatus(args))return args[0]==='-q'?'/usr/bin/curl':'/usr/bin/curl -q';
 if(name==='nslookup'&&args.length===1&&dnsName(args[0]!))return '/usr/bin/nslookup';
 if(name==='dscacheutil'&&process.platform==='darwin'&&args.length===5&&
    args[0]==='-q'&&args[1]==='host'&&args[2]==='-a'&&args[3]==='name'&&dnsName(args[4]!))return '/usr/bin/dscacheutil';
}
