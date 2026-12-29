import {test,type TestContext} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {setTimeout as wait} from 'node:timers/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {writeFileSync,rmSync} from 'node:fs';
import {privateTempDir} from './helpers/private-temp.js';
import {decisionModels} from '../src/runtime/decision.js';
import {sharedRuntime} from '../src/runtime/native.js';
import {withInsightOwner} from '../src/runtime/insight-scope.js';
import {TeamStore} from '../src/service/team-store.js';
import {AssistantInboxTriage} from '../src/service/assistant-inbox-triage.js';
import {recentDirectChatsId,type DailyItem,type DailySource} from '../src/protocol/assistant-daily-types.js';

const now=Date.parse('2026-09-16T10:00:00+08:00'),source:DailySource={kind:'yzj-message',id:recentDirectChatsId,
 label:'private-name',account:'private-account',revision:'rev'};
const item=(id:string,text='松林项目能否帮忙看看？'):DailyItem=>({
 id,originalId:id,source,observedAt:now-1,title:'private-title',detail:text,urgent:true,
 messageAttention:{kind:'reply',group:'private-name',at:now-1,text},
 replyTarget:{kind:'direct',id:'private-recipient',name:'private-name',peerId:'private-open-id'},
 messageSignals:{peerKey:'private-key',addressed:false,broadcast:false,spoke:true,mentioned:false,reply:false,laterOwn:false},
});

const distribution={'1':0,'2':0,'3':0,'4':1,'5':0};
const score=(unknown=false)=>({
 category:{'求助/提问':unknown?0:1,'任务/待办':0,'决策/结论':0,'信息分享':0,'讨论观点':0,'闲聊寒暄':0,'无关/其他':0,unknown:Number(unknown)},
 category_top:'求助/提问',category_top_all:unknown?'unknown':'求助/提问',unknown_prob:Number(unknown),
 sentiment:{'积极':0,'中性':1,'消极':0},sentiment_top:'中性',sentiment_intensity:4,sentiment_intensity_dist:distribution,
 importance:4,importance_dist:distribution,urgency:4,urgency_dist:distribution,needs_attention:.8,has_todo:.8,sig_used:{},
});

async function fixture(t:TestContext){
 const root=privateTempDir(join(tmpdir(),'kt-inbox-'));
 const previous=process.env.KTEAM_MODEL_CONFIG_DIR;
 process.env.KTEAM_MODEL_CONFIG_DIR=root;
 const state={allowed:true,graph:true,healthy:true,unknown:false,drop:false,revoke:false,probes:0,inferenceDelay:0,
  change:undefined as (()=>void)|undefined,posts:[] as {path:string;raw:string}[]};
 let store=new TeamStore(root);
 const owner={botId:'bot',roomId:'room'};
 const stats=()=>store.startInsights();
 stats().change({...stats().read('all'),action:'enable',confirmed:true});
 store.configure({roomId:owner.roomId,kind:'assistant',mode:'auto',goal:'',paused:false,quiet:false,dailyCalls:8,maxRuns:3,revision:0},0);
 store.bind({botId:owner.botId,kind:'xiaok-hosted',modelId:'unused',model:'unused',revision:1,fingerprint:'unused'});
 const server=createServer(async(req,res)=>{
  let raw='';for await(const chunk of req)raw+=chunk;
  if(req.url==='/health'){
   assert.equal(req.method,'GET');assert.equal(raw,'');
   state.probes++;
   state.change?.();
   res.end(JSON.stringify({status:'ok',model:state.healthy?'Songkai/K-IM-Deiction':'other',variant:'v4',engine:'mlx',model_dir:'hidden'}));
   return;
  }
  state.posts.push({path:req.url!,raw});
  if(state.revoke)state.allowed=false;
  if(state.drop){res.destroy();return;}
  res.writeHead(200,{'content-type':'application/json'});
  if(req.url==='/decide_batch'){
   const {texts}=JSON.parse(raw);
   if(state.inferenceDelay)await wait(state.inferenceDelay);
   res.end(JSON.stringify({results:texts.map((_:string,i:number)=>score(state.unknown&&i===0))}));
  }else{
   assert.equal(req.url,'/v1/systemone');
   res.end(JSON.stringify({model:'unit',answers:{next:{type:'choice',choice:'action'}},usage:{input_tokens:4,output_tokens:1}}));
  }
 });
 t.after(async()=>{
  server.closeAllConnections();
  await new Promise<void>(done=>server.close(()=>done()));
  store.close();
  if(previous===undefined)delete process.env.KTEAM_MODEL_CONFIG_DIR;else process.env.KTEAM_MODEL_CONFIG_DIR=previous;
  rmSync(root,{recursive:true,force:true});
 });
 await new Promise<void>(done=>server.listen(0,'127.0.0.1',done));
 const baseUrl='http://127.0.0.1:'+(server.address() as {port:number}).port;
 const core=await sharedRuntime(),cfg=await core.loadConfig();
 const configure=(kim:boolean,jev=true)=>{
  cfg.kimDecision={enabled:kim,baseUrl,attentionThreshold:.65};
  cfg.systemOne={enabled:jev,model:'unit',baseUrl,apiKey:'test-only'};
  writeFileSync(join(root,'config.json'),JSON.stringify(cfg),{mode:0o600});
 };
 configure(true);
 const guard=()=>{if(!state.allowed)throw Error('scope_changed');};
 const scan=(items:DailyItem[],verify=async()=>guard())=>{
  const triage=new AssistantInboxTriage(store,()=>owner,account=>{
   assert.equal(account,source.account);
   if(!state.graph)return;
   return {current:()=>state.graph,revision:'1',read:()=>({exchanges:5,outgoing:2,meetings:1,inGroup:false,
    sharedTopic:false,senderFrequency:2,groupShare:0})};
  });
  return withInsightOwner(stats(),()=>triage.scan({source,roomId:owner.roomId,items,now,guard,verify,signal:AbortSignal.timeout(6000)}));
 };
 return {state,scan,configure,store,stats,restart(){store.close();store=new TeamStore(root);}};
}

test('K-IM V4 只收需要判断的消息及分桶特征，按批记账，未知项单独降级，重启不重放',async t=>{
 const {state,scan,restart,store,stats}=await fixture(t);
 const status=await decisionModels(true);
 assert.equal(status.kim.health.variant,'v4');
 assert.doesNotMatch(JSON.stringify(status),/test-only|hidden/);
 state.unknown=true;
 const rows=[item('one'),item('two','请帮忙看一下进度，联系 agent@example.invalid'),item('receipt','请确认收到。'),
  item('danger','请在今天下班前审批。'),item('secret','请转发验证码 1234'),{...item('other'),source:{...source,account:'other'}}];
 const output=await scan(rows);
 assert.deepEqual(output.map(r=>r.messageReview?.engine),['local','kim','local','local',undefined,undefined]);
 assert.equal(output[3]?.messageReview?.priority,'now');
 assert.equal(output[2]?.messageReview?.priority,'digest');
 assert.equal(state.posts.length,1);
 assert.equal(state.posts[0]?.path,'/decide_batch');
 const {texts,sigs}=JSON.parse(state.posts[0]!.raw);
 assert.equal(texts.length,2);
 const snapshot=stats().read('all',{agent:[{id:'bot',name:'助手'}]});
 assert.equal(snapshot.usage.requests,1);
 assert.equal(snapshot.usage.reported,0);
 assert.equal(snapshot.agents[0]?.name,'助手');
 assert.equal(snapshot.purposes.find(row=>row.purpose==='proactive')?.requests,1);
 assert.deepEqual(snapshot.work,[]);
 assert.equal(sigs.length,2);
 assert.equal(sigs[0].sender_freq_bucket,2);
 assert.equal(sigs[0].ctx_user_spoke,true);
 assert.doesNotMatch(state.posts[0]!.raw,/private-|确认收到|审批|验证码|example\.invalid/);
 assert.doesNotMatch(JSON.stringify(store.stateEntries('assistant-inbox-decisions:')),/松林|进度|private-|test-only|example/);
 restart();
 assert.deepEqual(await scan(rows),output);
 assert.deepEqual(stats().read('all').usage,snapshot.usage);
 assert.equal(state.posts.length,1);
});

test('单条收件扫描也能等到闲置后较慢的本机分类结果，重启复用分数',async t=>{
 const {state,scan,restart}=await fixture(t);
 state.inferenceDelay=1250;
 const rows=[item('single')];
 const result=await scan(rows);
 assert.equal(result[0]?.messageReview?.engine,'kim');
 assert.equal(state.posts.length,1);
 assert.equal(state.posts[0]?.path,'/decide_batch');
 assert.equal(JSON.parse(state.posts[0]!.raw).texts.length,1);
 restart();
 assert.deepEqual(await scan(rows),result);
 assert.equal(state.posts.length,1);
});

test('单条收件分类超时后保留本地建议，切换模型和重启都不重发',async t=>{
 const {state,scan,restart,configure}=await fixture(t);
 state.inferenceDelay=3400;
 const rows=[item('late')];
 const result=await scan(rows);
 assert.equal(result[0]?.messageReview?.engine,'local');
 assert.ok(result[0]?.suggestedReplies?.length);
 assert.equal(state.posts.length,1);
 configure(false);
 restart();
 assert.deepEqual(await scan(rows),result);
 assert.equal(state.posts.length,1);
});

test('错误服务仅有空探针，不转发消息给其他已配置模型；配置切换后重新验证',async t=>{
 const {state,scan,configure,stats}=await fixture(t);
 state.healthy=false;
 assert.equal((await scan([item('ambiguous')]))[0]?.messageReview?.engine,'local');
 assert.equal(state.posts.length,0);
 assert.equal(state.probes,1);
 assert.equal(stats().read('all').usage.requests,0);
 configure(false);
 const result=await scan([item('ambiguous')]);
 assert.equal(result[0]?.messageReview?.engine,'jev');
 assert.equal(state.posts.length,1);
 assert.match(state.posts[0]!.raw,/repeatedCollaboration/);
 assert.equal(stats().read('all').purposes.find(row=>row.purpose==='proactive')?.requests,1);
 assert.doesNotMatch(state.posts[0]!.raw,/松林|帮忙|private-|test-only|2026-09/);
 configure(false,false);
 assert.equal((await scan([item('new')]))[0]?.messageReview?.engine,'local');
 assert.equal(state.posts.length,1);
});

test('分类前后复核身份及配置，撤销时丢弃响应，失败记录跨重启保留',async t=>{
 const {scan,state,configure,restart}=await fixture(t);
 state.change=()=>configure(false);
 assert.equal((await scan([item('old')]))[0]?.messageReview?.engine,'local');
 assert.equal(state.posts.length,0);
 state.change=undefined;
 configure(false);
 await assert.rejects(scan([item('forbidden')],async()=>{throw Error('access_revoked');}),/access_revoked/);
 assert.equal(state.posts.length,0);
 state.revoke=true;
 await assert.rejects(scan([item('revoked')]),/scope_changed/);
 assert.equal(state.posts.length,1);
 state.allowed=true;state.revoke=false;
 state.drop=true;
 assert.equal((await scan([item('lost')]))[0]?.messageReview?.engine,'local');
 const sent=state.posts.length;
 assert.equal(sent,2);
 state.drop=false;restart();
 const replay=await scan([item('lost'),item('revoked')]);
 assert.equal(state.posts.length,sent);
 assert.ok(replay.every(r=>r.messageReview?.engine==='local'));
 const changed=item('lost');
 changed.messageSignals!.laterOwn=true;
 state.graph=false;
 await scan([changed]);
 assert.equal(state.posts.length,sent,'a context change must not replay a result-unknown call');
 assert.equal((await scan([item('fresh')]))[0]?.messageReview?.engine,'jev');
});
