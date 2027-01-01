import {createHash,createHmac} from 'node:crypto';
import {lookup} from 'node:dns/promises';
import {request as https} from 'node:https';
import {request as http} from 'node:http';
import {isIP} from 'node:net';
import {setTimeout as delay} from 'node:timers/promises';

export interface WebhookTask {
  id:string;thread:string;from:string;to:string;body:string;
  url?:string;secret?:string;signal?:AbortSignal;
  // Host callback only. A sender cannot supply or renew an authorization.
  authorize?:()=>Promise<boolean>;
}

export class WebhookOutcomeUnknown extends Error {}
export class WebhookNotAuthorized extends Error {}

export function validateAimpWebhook(url:string,secret:string):void {
  if (typeof url!=='string'||url.length>2048||/[\s\\?#]/.test(url)||
      typeof secret!=='string'||!/^[!-~]{24,256}$/.test(secret)) throw Error('invalid_aimp_webhook');
  let u:URL;
  try { u=new URL(url); } catch {throw Error('invalid_aimp_webhook');}
  const local=/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}(?:\/|$)/.test(url)&&!!u.port;
  const remote=url.startsWith('https://')&&u.hostname.includes('.')&&!isIP(u.hostname)&&
    /^[a-z0-9.-]+$/.test(u.hostname)&&!/(?:^|\.)(?:local|localhost|internal)\.?$/.test(u.hostname);
  if (u.username||u.password||url.split('/')[2]?.includes('@')||!(local||remote)) throw Error('invalid_aimp_webhook');
}

// Select and connect to the same IPv4 address. Avoid a second resolver lookup,
// inherited proxies, redirects and private addresses behind public names.
export function publicWebhookAddress(ip:string):boolean {
  if (isIP(ip)!==4) return false;
  const [a,b,c]=ip.split('.').map(Number) as [number,number,number,number];
  return !(a===0||a===10||a===127||a>=224||(a===100&&b>=64&&b<=127)||(a===169&&b===254)||
    (a===172&&b>=16&&b<=31)||(a===192&&(b===168||(b===0&&(c===0||c===2))||(b===88&&c===99)))||
    (a===198&&(b===18||b===19||(b===51&&c===100)))||(a===203&&b===0&&c===113));
}

export async function postTaskWebhook(task:WebhookTask):Promise<string> {
  const {id,thread,from,to,body,url='',secret=''}=task;
  validateAimpWebhook(url,secret);
  const u=new URL(url);
  const local=u.protocol==='http:';
  const signal=AbortSignal.any([AbortSignal.timeout(30_000),...(task.signal?[task.signal]:[])]);
  signal.throwIfAborted();
  const ip=local?'127.0.0.1':(await lookup(u.hostname,{family:4})).address;
  if (!local&&!publicWebhookAddress(ip)) throw Error('blocked_webhook_address');
  const eventId=createHash('sha256').update(JSON.stringify([from,to,id])).digest('hex');
  const payload=Buffer.from(JSON.stringify({version:1,event:'task.proposed',event_id:eventId,id,thread,from,to,body}));
  async function attempt():Promise<string|null> {
    signal.throwIfAborted();
    if(task.authorize&&!await task.authorize())throw new WebhookNotAuthorized('webhook_not_authorized');
    signal.throwIfAborted();
    const at=String(Math.floor(Date.now()/1000));
    const signature=createHmac('sha256',secret).update(at+'.').update(payload).digest('hex');
    return new Promise((resolve,reject)=>{
      const fail=()=>reject(new WebhookOutcomeUnknown('webhook_result_unknown'));
      const req=(local?http:https)({
        hostname:ip,port:u.port||443,path:u.pathname,method:'POST',agent:false,signal,
        ...(local?{}:{servername:u.hostname,rejectUnauthorized:true}),
        headers:{host:u.host,'content-type':'application/json','content-length':payload.length,
          'idempotency-key':eventId,'x-aimp-timestamp':at,'x-aimp-signature':'v1='+signature},
      },res=>{
        res.once('error',fail);
        // Only retry explicit throttling before acceptance. A lost response,
        // 5xx or ambiguous acknowledgement must never replay an external action.
        if(res.statusCode===429){resolve(null);res.destroy();return;}
        if([400,401,403,404,405,410,413,415,422].includes(res.statusCode??0)){
          reject(Error('webhook_rejected'));res.destroy();return;
        }
        if(res.statusCode!==200||!/^application\/json(?:;|$)/i.test(res.headers['content-type']??'')){
          res.destroy();fail();return;
        }
        let size=0;
        const chunks:Buffer[]=[];
        res.on('data',(b:Buffer)=>{
          size+=b.length;
          if(size>24576){res.destroy();fail();}else chunks.push(b);
        });
        res.once('end',()=>{
          try{
            const result=JSON.parse(Buffer.concat(chunks).toString('utf8'));
            if(typeof result?.answer!=='string'||!result.answer.trim()||result.answer.length>4000||
              result.answer.includes(secret)||result.answer.includes(signature)||
              (result.event_id!==undefined&&result.event_id!==eventId)) return fail();
            resolve(result.answer.trim());
          }catch{fail();}
        });
      });
      req.once('error',fail);
      req.end(payload);
    });
  }
  const first=await attempt();
  if(first!==null)return first;
  await delay(1000,undefined,{signal});
  const retry=await attempt();
  if(retry===null)throw Error('webhook_rate_limited');
  return retry;
}
