import {test} from 'node:test';
import assert from 'node:assert/strict';
import {join,resolve} from 'node:path';
import {mkdirSync,writeFileSync} from 'node:fs';
import {createServer} from 'node:http';
import {realUpstreams} from './helpers/real-upstreams.js';
import {sharedRuntime,modelIdentity} from '../src/runtime/native.js';
import {TeamStore} from '../src/service/team-store.js';
import {TeamCoordinator} from '../src/service/coordination.js';
import {initConfig} from '../src/service/config.js';
import {startHost} from '../src/service/server.js';
import {hostRequest} from '../src/service/client.js';
import {createDesktopAPI} from '../desktop/semantic-api.js';
async function until<T>(read:()=>Promise<T|false|undefined>,timeoutMs=process.platform==='win32'?60000:20000){const end=Date.now()+timeoutMs;while(Date.now()<end){const value=await read();if(value)return value;await new Promise(resolve=>setTimeout(resolve,20));}throw Error('attachment_fixture_timeout');}
import {PointSession} from '../desktop/point-session.js';
test('随处问在独立私聊交付选区、拒绝越权成员和重复发送，追问继续原会话',async()=>{
 process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
 const f=await realUpstreams();
 const root=join(f.root,'host'),configRoot=join(f.root,'config'),previous=process.env.KTEAM_MODEL_CONFIG_DIR;
 mkdirSync(root,{mode:0o700});
 mkdirSync(configRoot,{mode:0o700});
 process.env.KTEAM_MODEL_CONFIG_DIR=configRoot;
 const {default:sharp}=await import('sharp');
 const requests:any[]=[];
 const provider=createServer(async(req,res)=>{
  let raw='';
  for await(const chunk of req)raw+=chunk;
  const request=JSON.parse(raw);
  requests.push(request);
  const delta={content:'合成回复 '+requests.length},terminal='stop';
  res.writeHead(200,{'content-type':'text/event-stream'});
  for(const choice of [{index:0,delta:{role:'assistant',...delta},finish_reason:null},{index:0,delta:{},finish_reason:terminal}]){
   res.write('data: '+JSON.stringify({id:'fixture',object:'chat.completion.chunk',model:request.model,choices:[choice]})+'\n\n');
  }
  res.end('data: [DONE]\n\n');
 });
 await new Promise<void>(resolve=>provider.listen(0,'127.0.0.1',resolve));
 let host:Awaited<ReturnType<typeof startHost>>|undefined;
 let session:PointSession|undefined;
 try{
  const core=await sharedRuntime();
  const config=await core.loadConfig();
  const endpoint='http://127.0.0.1:'+(provider.address() as any).port+'/v1';
  config.providers.fixture={protocol:'openai_legacy',apiKey:'fixture-key',baseUrl:endpoint};
  config.models.vision={provider:'fixture',model:'fixture-vision',capabilities:['image_in','tools']};
  config.defaultModelId='vision';
  writeFileSync(join(configRoot,'config.json'),JSON.stringify(config),{mode:0o600});
  const upstream=f.upstream.options;
  initConfig(root,{version:1,brokerUrl:upstream.brokerUrl,kswarmUrl:upstream.kswarmUrl,brokerTokenFile:join(root,'broker-token'),kswarmTokenFile:join(root,'kswarm-token')});
  writeFileSync(join(root,'broker-token'),upstream.brokerToken,{mode:0o600});
  writeFileSync(join(root,'kswarm-token'),upstream.kswarmToken,{mode:0o600});
  const store=new TeamStore(root),coordinator=new TeamCoordinator(f.upstream,store,1,{catalog:async()=>({defaultModelId:'vision'}),identity:modelIdentity});
  const vision=await coordinator.createMember({name:'看图验收员',modelId:'vision',requestId:'vision-attachment-runtime'},{requestSource:'user'});
  store.setState('assistant-proactivity',{enabled:false});
  store.close();
  host=await startHost({root,upstream});
  const api=createDesktopAPI((route,value)=>hostRequest(root,'kteam-main',route,value));
  const events:any[]=[];
  let room:string|undefined;
  session=new PointSession(api,e=>events.push(e),r=>room=r);
  await session.receive({type:'list'});
  assert.equal(events.at(-1).members[0].id,vision.bot.id);
  await session.receive({type:'ask',id:'bad',bot:'other',question:'越权'});
  assert.equal(events.at(-1).type,'error');
  assert.equal(requests.length,0);
  const image=await sharp({create:{width:80,height:100,channels:3,background:'green'}}).png().toBuffer();
  const input={type:'ask',id:'first',bot:vision.bot.id,question:'合成问题',focus:'ring',image:image.toString('base64')};
  await Promise.all([session.receive(input),session.receive(input)]);
  await session.receive({type:'open',room:'other'});
  assert(room&&room!==vision.roomId);
  const answer=async(n:number)=>until(async()=>events.filter(e=>e.type==='answer')[n-1]);
  assert.equal((await answer(1)).text,'合成回复 1');
  assert.match(JSON.stringify(requests[0].messages),/image_url/);
  assert.match(JSON.stringify(requests[0].messages),/绿色圆环/);
  await session.receive(input);
  assert.equal(requests.length,1);
  await session.receive({type:'ask',id:'next',bot:vision.bot.id,question:'继续分析'});
  assert.equal((await answer(2)).text,'合成回复 2');
  assert.match(JSON.stringify(requests[1].messages),/合成回复 1/);
  assert.equal((await api.work(room)).jobs.length,2);
 }finally{
  session?.close();
  await host?.close();
  provider.closeAllConnections();
  await new Promise<void>(resolve=>provider.close(()=>resolve()));
  if(previous===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=previous;
  await f.close();
 }
});
