import {AwsClient} from "aws4fetch";
import {randomBytes} from "node:crypto";
import {closeSync,constants,fstatSync,openSync,readFileSync} from "node:fs";
import {canonical,check,hash,hex64,keys,type Config,type Lease} from "./contract.js";

export function storage(file:string):Config{
  const fd=openSync(file,constants.O_RDONLY|(constants.O_NOFOLLOW??0)|(constants.O_NONBLOCK??0));
  try{
    const s=fstatSync(fd);
    check(s.isFile()&&s.size<4096&&(process.platform==="win32"||(!(s.mode&0o077)&&s.uid===process.getuid?.())),"storage_permissions");
    return decodeConfig(readFileSync(fd,"utf8"));
  }finally{closeSync(fd)}
}
export function decodeConfig(raw:string):Config{
  const c=JSON.parse(raw) as Config;
  check(keys(c,"accessKeyId,account,bucket,kind,secretAccessKey")&&c.kind==="s3"&&/^[a-f0-9]{32}$/.test(c.account)&&
    /^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(c.bucket)&&/^[A-Za-z0-9]{1,128}$/.test(c.accessKeyId)&&
    typeof c.secretAccessKey==="string"&&c.secretAccessKey.length>=16&&c.secretAccessKey.length<=256,"storage_invalid");
  return c;
}
function aws(c:Config){
  return new AwsClient({service:"s3",region:"auto",accessKeyId:c.accessKeyId,secretAccessKey:c.secretAccessKey,retries:0});
}
function url(c:Config,id:string){
  check(hex64(id));
  return "https://"+c.account+".r2.cloudflarestorage.com/"+c.bucket+"/aimp-v1/"+id;
}
export type Pair={object:string;receipt:string};
export function allocate():Pair{
  return {object:randomBytes(32).toString("hex"),receipt:randomBytes(32).toString("hex")};
}
// The sender receives no long-lived credential, bucket listing, or delete grant.
// Each pair is unique, bound to one ticket and provided in a sealed plan.
export async function lease(c:Config,pair:Pair,until:number):Promise<Lease>{
  const seconds=Math.floor((until-Date.now())/1000);
  check(seconds>0&&seconds<=3600&&pair.object!==pair.receipt,"expired");
  const client=aws(c);
  const sign=async(id:string,method:"GET"|"PUT")=>(await client.sign(url(c,id)+"?X-Amz-Expires="+seconds,{
    method,aws:{signQuery:true},headers:method==="PUT"?{"If-None-Match":"*"}:undefined,
  })).url;
  return {put:await sign(pair.object,"PUT"),get:await sign(pair.object,"GET"),
    ackPut:await sign(pair.receipt,"PUT"),ackGet:await sign(pair.receipt,"GET")};
}
export async function probe(c:Config){
  const req=await aws(c).sign(url(c,allocate().object),{method:"HEAD"});
  const r=await fetch(req,{redirect:"error",signal:AbortSignal.timeout(12000)});
  check(r.status===404,"storage_unavailable");
}
export type RemoteCheck={cipherBytes:number;cipherSha256:string;receiptMatched:boolean};
export async function inspectObjects(c:Config,pair:Pair,size:number,sha256:string,receipt:string):Promise<RemoteCheck>{
  const client=aws(c);
  async function get(id:string,n:number){
    const req=await client.sign(url(c,id),{method:"GET"});
    const r=await fetch(req,{redirect:"error",signal:AbortSignal.timeout(20000)});
    check(r.status===200&&Number(r.headers.get("Content-Length"))===n,"invalid_object");
    const raw=Buffer.from(await r.arrayBuffer());check(raw.length===n);return raw;
  }
  const body=await get(pair.object,size+28);
  const ack=await get(pair.receipt,Buffer.byteLength(receipt));
  check(hash(body)!==sha256&&canonical(JSON.parse(ack.toString("utf8")))===receipt,"invalid_object");
  return {cipherBytes:body.length,cipherSha256:hash(body),receiptMatched:true};
}
