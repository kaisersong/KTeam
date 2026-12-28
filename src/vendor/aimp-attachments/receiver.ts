import {createPrivateKey,X509Certificate} from "node:crypto";
import {existsSync,lstatSync,mkdirSync,mkdtempSync,readFileSync,renameSync,rmSync,writeFileSync} from "node:fs";
import {join} from "node:path";
import {listenDirect} from "../file-direct.js";
import {listenAddresses,selectEndpoint} from "../file-network.js";
import {check,digest,hash,hex32,hex64,keys,maxBytes,policy,signedBy,type Card,type Intent,type Receipt,type Signed} from "./contract.js";

type Action="probe"|"status"|"put";
type Access={
  dir:string;
  active:()=>boolean;
  authorize:()=>Promise<void>;
  accept:(intent:Intent,action:Action)=>boolean;
  sign:(value:unknown)=>Promise<string>;
};

// The same narrow receiver runs in a Bridge process and in a desktop embedding
// an older sending SDK. It never offers general, peer-initiated file storage.
export async function listenAttachment(access:Access,card:Card,key:string,route:"lan"|"tailscale"){
  const c=card.value;
  signedBy(c.receiver,card);
  check(c.policy===policy(route)&&c.expires>Date.now()&&new X509Certificate(c.cert).checkPrivateKey(createPrivateKey(key)),"denied");
  const bound=digest(card);
  const addresses=await listenAddresses();
  const hosts=addresses[route].filter(ip=>c[route].includes(ip));
  check(hosts.length&&access.active(),"unavailable");
  const servers:Awaited<ReturnType<typeof listenDirect>>[]=[];
  try{
    for(const host of hosts)servers.push(await listenDirect({
      host,port:c.port,cert:c.cert,key,maxFileBytes:maxBytes,
      async handle(action,header,bytes,remote){
        const request:Signed<{intent:Intent;purpose:Action}>=JSON.parse(header);
        // AIMP file senders use JSON.stringify. Refuse duplicate keys and
        // non-canonical encodings before interpreting or signing anything.
        check(JSON.stringify(request)===header&&keys(request.value,"intent,purpose")&&
          request.value.purpose===action,"integrity_failed");
        signedBy(c.sender,request);
        const i=request.value.intent;
        check(keys(i,"card,expires,id,media,name,route,sha256,size,type,version")&&
          i.type==="aimp-file/1"&&i.version===1&&i.route===route&&i.card===bound&&hex32(i.id)&&hex64(i.sha256)&&
          Number.isSafeInteger(i.size)&&i.size>0&&i.size<=maxBytes&&Number.isSafeInteger(i.expires)&&
          i.expires<=c.expires&&typeof i.name==="string"&&i.name.length<=128&&
          i.media===(i.name.endsWith(".png")?"image/png":"application/octet-stream"),"integrity_failed");
        if(action==="put")check(bytes.length===i.size&&hash(bytes)===i.sha256,"integrity_failed");
        const current=()=>check(access.active()&&Date.now()<i.expires,"denied");
        current();
        const src=await selectEndpoint(route,remote,AbortSignal.timeout(5500));
        check(src.code==="ready"&&src.localAddress===host,"denied");
        await access.authorize();
        current();
        check(access.accept(i,action),"denied");
        const seal=async<T>(value:T)=>{
          const rec={value,signature:await access.sign(value)};
          current();signedBy(c.receiver,rec);return rec;
        };
        const fingerprint=digest(i);
        if(action==="probe")return JSON.stringify(await seal({type:"ready",digest:fingerprint}));
        const parent=join(access.dir,"received"),dir=join(parent,i.id);
        const prior=()=>{
          const content=join(dir,"content"),stat=lstatSync(content);
          check(stat.isFile()&&stat.size===i.size&&hash(readFileSync(content))===i.sha256,"integrity_failed");
          const receipt:Receipt=JSON.parse(readFileSync(join(dir,"receipt.json"),"utf8"));
          signedBy(c.receiver,receipt);
          check(receipt.value.type==="stored"&&receipt.value.id===i.id&&receipt.value.digest===fingerprint&&
            receipt.value.saved<=i.expires&&digest(JSON.parse(readFileSync(join(dir,"file.json"),"utf8")))===fingerprint,"integrity_failed");
          return JSON.stringify(receipt);
        };
        if(existsSync(dir))return prior();
        if(action==="status")return JSON.stringify(await seal({type:"pending",digest:fingerprint}));
        const receipt=await seal({type:"stored",id:i.id,digest:fingerprint,saved:Date.now()});
        // The async signature may race a duplicate or revocation. Publish the
        // bytes and both records together, with no awaits after the final gate.
        if(existsSync(dir))return prior();
        check(access.accept(i,action),"denied");
        mkdirSync(parent,{recursive:true,mode:0o700});
        const temp=mkdtempSync(join(parent,".incoming-"));
        try{
          for(const [name,data] of [["content",bytes],["file.json",JSON.stringify(i)],["receipt.json",JSON.stringify(receipt)]] as const)
            writeFileSync(join(temp,name),data,{flag:"wx",mode:0o600});
          current();renameSync(temp,dir);
        }finally{rmSync(temp,{force:true,recursive:true})}
        return JSON.stringify(receipt);
      },
    }));
    return servers;
  }catch(error){
    for(const server of servers){server.close();server.closeAllConnections?.()}
    throw error;
  }
}
