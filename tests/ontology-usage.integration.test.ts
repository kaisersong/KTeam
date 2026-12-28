import {test} from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {join,resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {writeFileSync,rmSync} from 'node:fs';
import {sharedRuntime,modelIdentity,nativeTurn} from '../src/runtime/native.js';
import {assistantAnswer} from '../src/ontology/ask.js';
import {privateTempDir} from './helpers/private-temp.js';

test('单轮真实运行时保留用量回执、无回执时不冒充实测，授权变化丢弃答复且不补调',async t=>{
  const root=privateTempDir(join(tmpdir(),'kt-ontology-meter-'));
  const before=process.env.KTEAM_MODEL_CONFIG_DIR,entry=process.env.KTEAM_RUNTIME_ENTRY;
  process.env.KTEAM_MODEL_CONFIG_DIR=root;
  process.env.KTEAM_RUNTIME_ENTRY=resolve('build/shared/kteam-runtime.mjs');
  let calls=0,reservations=0,revision=1;
  const server=createServer(async(req,res)=>{
    calls++;
    let raw='';
    for await(const chunk of req)raw+=chunk;
    const body=JSON.parse(raw);
    assert.ok(!body.tools?.length);
    assert.equal(body.thinking,undefined);
    assert.equal(body.response_format,undefined);
    assert.match(raw,/\[E1\]/);
    assert.match(raw,/100字内/);
    assert.doesNotMatch(raw,/G768/);
    if(calls===3)revision++;
    const data={id:'meter-test',object:'chat.completion.chunk',model:'sample-model'};
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.write('data: '+JSON.stringify({...data,choices:[{index:0,delta:{role:'assistant',content:'待复核 [E1]'},finish_reason:null}]})+'\n\n');
    res.write('data: '+JSON.stringify({...data,choices:[{index:0,delta:{},finish_reason:'stop'}],
      ...(calls===2?{}:{usage:{prompt_tokens:177,completion_tokens:13}})})+'\n\n');
    res.end('data: [DONE]\n\n');
  });
  await new Promise<void>(r=>server.listen(0,'127.0.0.1',r));
  try {
    const address=server.address();
    assert.ok(address&&typeof address==='object');
    const core=await sharedRuntime(),config=await core.loadConfig();
    config.providers.openai={...config.providers.openai,protocol:'openai_legacy',apiKey:'fixture-key',baseUrl:'http://127.0.0.1:'+address.port+'/v1'};
    config.models.sample={provider:'openai',model:'sample-model'};
    config.defaultModelId='sample';
    writeFileSync(join(root,'config.json'),JSON.stringify(config),{mode:0o600});
    const {fingerprint,adapter}=await modelIdentity('sample');
    const streams=t.mock.method(Object.getPrototypeOf(adapter) as {stream:(...args:any[])=>unknown},'stream');
    const options=()=>streams.mock.calls.at(-1)!.arguments[3];
    const oneTurn:Parameters<typeof nativeTurn>[0]={
      modelId:'sample',fingerprint,requestKind:'routing',signal:AbortSignal.timeout(12000),
      prompt:'[E1] 资料',system:'100字内',tools:[],disallowToolCalls:true,maxIterations:1,
      onRequest:()=>{reservations++;},
    };
    const invalid:Partial<typeof oneTurn>[]=[
      {requestKind:'chat'},{fingerprint:''},{onRequest:undefined},{requestAccountingMode:'shadow'},
      {tools:[{}]},{maxIterations:2},{disallowToolCalls:false},{finalAnswerOnLimit:true},
      {images:[{type:'image'}]},{voiceVision:'answer'},{takePendingInput:()=>'新输入'},{onThinking:()=>{}},
    ];
    for(const change of invalid)
      await assert.rejects(nativeTurn({...oneTurn,...change,ontologyAnswer:true}),/ontology_invalid_input/);
    assert.equal(calls,0);
    assert.equal(reservations,0);
    const invoke=assistantAnswer(async()=>({roomId:'meter',revision,reserve:()=>{reservations++;},
      binding:{botId:'assistant',kind:'xiaok-hosted',model:'sample-model',modelId:'sample',fingerprint,revision:1}}));
    const run=()=>invoke({term:'彩排',warnings:[],omitted:0,partial:false,entries:[
      {source:'message',stage:'计划',ref:'G768',occurredAt:100,excerpt:'计划在场馆彩排。'}]},'进展？',AbortSignal.timeout(12000));
    const reply={answer:'待复核 [G768]',invalidRefs:[]};
    const metered={...reply,usage:{inputTokens:177,outputTokens:13}};
    assert.deepEqual(await run(),metered);
    assert.equal(options().reasoningMode,'disabled');
    assert.equal(options().responseFormat,undefined);
    // Inspect serialization without making any external requests.
    const official=core.createAdapter({schemaVersion:2,defaultModelId:'test',defaultProvider:'deepseek',
      models:{test:{provider:'deepseek',model:'deepseek-flash',capabilities:['thinking']}},
      providers:{deepseek:{type:'custom',protocol:'openai_legacy',baseUrl:'https://api.deepseek.com/v1',apiKey:'fixture-key'}}});
    const body=()=>JSON.parse(official.getObservationRequestPreview([],[],'资料',options()).serializedBody);
    assert.deepEqual(body().thinking,{type:'disabled'});
    assert.equal(body().reasoning_effort,undefined);
    assert.equal(body().response_format,undefined);
    assert.deepEqual(await run(),reply);
    await assert.rejects(run(),/assistant_scope_changed/);
    assert.deepEqual(await run(),metered);
    assert.equal(calls,4);
    assert.equal(reservations,4);
    await nativeTurn(oneTurn);
    assert.equal(options().reasoningMode,undefined);
    assert.equal(body().thinking,undefined);
    assert.equal(calls,5);
    assert.equal(reservations,5);
  } finally {
    await new Promise<void>(r=>server.close(()=>r()));
    if (before===undefined) delete process.env.KTEAM_MODEL_CONFIG_DIR; else process.env.KTEAM_MODEL_CONFIG_DIR=before;
    if (entry===undefined) delete process.env.KTEAM_RUNTIME_ENTRY; else process.env.KTEAM_RUNTIME_ENTRY=entry;
    rmSync(root,{recursive:true,force:true});
  }
});
