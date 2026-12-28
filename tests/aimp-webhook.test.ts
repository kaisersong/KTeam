import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createHmac,randomBytes} from 'node:crypto';
import {createServer,type RequestListener} from 'node:http';
import {once} from 'node:events';
import {postTaskWebhook,publicWebhookAddress,validateAimpWebhook} from '../src/service/aimp-task-webhook.js';
import {dispatchAimpTask} from '../src/service/aimp-dispatch.js';

const secret=randomBytes(28).toString('hex');
const proposal={id:'p1',thread:'t1',from:'a@one.example',to:'b@two.example',body:'count 2+2',secret};
async function server(handler:RequestListener,run:(url:string)=>Promise<void>){
  const srv=createServer(handler);
  try{
    srv.listen(0,'127.0.0.1');
    await once(srv,'listening');
    const address=srv.address();
    assert.ok(address&&typeof address==='object');
    await run('http://127.0.0.1:'+address.port+'/tasks');
  }finally{srv.closeAllConnections();srv.close();}
}

test('signed task retries explicit throttling with the same event identifier',async()=>{
  const events:string[]=[];
  await server((req,res)=>{
    const chunks:Buffer[]=[];
    req.on('data',b=>chunks.push(b));
    req.on('end',()=>{
      const raw=Buffer.concat(chunks);
      const payload=JSON.parse(raw.toString());
      const sig=createHmac('sha256',secret).update(req.headers['x-aimp-timestamp']+'.').update(raw).digest('hex');
      events.push(payload.event_id);
      if(req.method!=='POST'||req.url!=='/tasks'||req.headers['x-aimp-signature']!=='v1='+sig||
        req.headers['idempotency-key']!==payload.event_id||payload.event!=='task.proposed'||
        payload.body!==proposal.body||payload.thread!==proposal.thread||raw.includes(secret)){
        res.writeHead(400).end();return;
      }
      if(events.length===1){res.writeHead(429).end();return;}
      res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify({answer:'4',event_id:payload.event_id}));
    });
  },async url=>{assert.equal(await dispatchAimpTask({...proposal,url,target:'webhook'}),'4');});
  assert.equal(events.length,2);
  assert.ok(events[0]&&events[0]===events[1]);
});

test('never follows redirects, repeats an ambiguous request or forwards malformed answers',async()=>{
  let calls=0;
  await server((req,res)=>{
    const n=++calls;
    if(n===1){res.writeHead(307,{location:'/redirected'}).end();return;}
    if(n===2){req.socket.destroy();return;}
    if(n===3){res.writeHead(503).end();return;}
    if(n===4){res.writeHead(200,{'content-type':'text/plain'}).end('{"answer":"no"}');return;}
    const body=[{answer:secret},{answer:'x',event_id:'mismatched'},{answer:'x'.repeat(26000)},{answer:42}][n-5];
    res.writeHead(200,{'content-type':'application/json'}).end(JSON.stringify(body));
  },async url=>{
    for(let i=1;i<=8;i++){
      await assert.rejects(postTaskWebhook({...proposal,url}));
      assert.equal(calls,i);
    }
  });
});

test('requires a configured public HTTPS host or an explicit local-only port',()=>{
  for(const url of ['http://example.org','http://127.0.0.1','http://127.1:9900','https://example.org/#secret',
    'https://user:pass@example.org/','https://example.org?key=a','https://192.168.1.1','https://[::1]/','https://intranet.local']){
    assert.throws(()=>validateAimpWebhook(url,secret));
  }
  for(const ip of ['::1','10.20.30.40','127.0.0.2','100.64.2.1','169.254.169.254','172.19.1.2','198.18.42.1','192.168.5.6','224.0.0.1'])
    assert.equal(publicWebhookAddress(ip),false);
  assert.equal(publicWebhookAddress('8.8.8.8'),true);
  assert.throws(()=>validateAimpWebhook('https://example.org/','short'));
  validateAimpWebhook('https://example.org/tasks',secret);
});
