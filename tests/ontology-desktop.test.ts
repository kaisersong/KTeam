import assert from 'node:assert/strict';
import {test} from 'node:test';
import {build} from 'esbuild';
import {createElement} from 'react';
import {renderToStaticMarkup} from 'react-dom/server';
import {createDesktopAPI,DESKTOP_METHODS,dispatchDesktop} from '../desktop/semantic-api.js';
import type {EvidenceTimeline} from '../src/ontology/types.js';

const scope = {domain:'demo',previewId:'preview-a'};
const topic = {...scope,term:'云 朵计划'};
const timeline:EvidenceTimeline = {
  term:topic.term, omitted:2, partial:true, warnings:['核对会议安排。'],
  entries:[
    {ref:'G1',stage:'提出',source:'message',occurredAt:Date.parse('2026-10-06T21:10:00Z'),excerpt:'请核对 <img src=x>'},
    {ref:'H2',stage:'安排',source:'meeting',occurredAt:Date.parse('2026-10-07T21:10:00Z'),excerpt:'计划讨论会'},
  ],
};

test('the desktop only forwards topic references, an explicit question or the preview to clear',async()=>{
  const sent:unknown[]=[];
  const api=createDesktopAPI(async(route,input)=>{
    assert.equal(route,'/v1/ontology');
    sent.push(input);
    return {ok:true,result:timeline};
  });
  const extra={action:'publish',modelId:'untrusted',entries:timeline.entries};
  const request=(method:string,input:unknown)=>dispatchDesktop(api,method,[input]);
  assert.equal(await request('ontologyTimeline',{...topic,...extra}),timeline);
  assert.deepEqual(sent,[{action:'timeline',...topic}]);
  for(const question of ['  ','a'.repeat(1001)])
    await assert.rejects(request('askOntology',{...topic,question}),/invalid_question/);
  await assert.rejects(request('askOntology',{...scope,question:'最新进展'}),/invalid_input/);
  await assert.rejects(request('ontologyTimeline',{...topic,previewId:''}),/invalid_input/);
  await assert.rejects(request('changeOntology',{...topic,action:'ask'}),/desktop_method_forbidden/);
  const selection={domain:topic.domain,term:topic.term,since:'active-version'};
  await request('reviewOntology',{...selection,...extra,groupIds:['untrusted'],from:'2020-01-01'});
  assert.deepEqual(sent.pop(),{action:'review-topic',...selection});
  await assert.rejects(request('reviewOntology',{...selection,term:''}),/invalid_input/);
  assert.ok(DESKTOP_METHODS.includes('reviewOntology'));
  await request('askOntology',{...topic,...extra,question:' 最新进展 '});
  await request('clearOntologyPreview',{...topic,...extra});
  assert.deepEqual(sent,[{action:'timeline',...topic},{action:'ask',...topic,question:'最新进展'},{action:'clear',...scope}]);
  for(const method of ['ontologyTimeline','askOntology','clearOntologyPreview'] as const)assert.ok(DESKTOP_METHODS.includes(method));
});

test('the topic component labels Beijing time, flags incomplete evidence and escapes answer text',async()=>{
  const output = await build({
    entryPoints:['desktop/renderer/src/ontology-topic.tsx'],bundle:true,platform:'browser',format:'esm',
    write:false,jsx:'automatic',define:{window:'{}'},
    plugins:[{name:'shared-react',setup(builder){
      builder.onResolve({filter:/^react($|\/)/},args=>({path:import.meta.resolve(args.path),external:true}));
    }}],
  });
  const ui = await import('data:text/javascript;base64,'+Buffer.from(output.outputFiles[0]!.contents).toString('base64'));
  assert.ok(ui.matchesTopic(topic.term,' 云朵 计 划 '));
  assert.ok(!ui.matchesTopic(topic.term,'云朵计划书'));
  assert.ok(ui.lostSource(Error('ontology_source_changed')));
  assert.ok(!ui.lostSource(Error('ontology_assistant_unavailable')));
  const html=renderToStaticMarkup(createElement(ui.Timeline,{timeline}));
  assert.doesNotMatch(html,/缩小范围|重新预览|选择工作群/);
  assert.match(html,/查看全部关系/);
  for(const expected of ['北京时间','05:10','提出','群消息 [G1]','会议日程 [H2]','2 条证据','仅覆盖部分来源','核对会议安排。'])
    assert.ok(html.includes(expected),expected);
  assert.ok(html.includes('&lt;img src=x&gt;'));
  const answer=renderToStaticMarkup(createElement(ui.TopicAnswer,{answer:'<script>ignore()</script>',invalidRefs:['G9']}));
  assert.ok(answer.includes('未能核对') && answer.includes('[G9]'));
  assert.match(renderToStaticMarkup(createElement(ui.TopicAnswer,{answer:'仅供参考',invalidRefs:[]})),/没有指明/);
  assert.ok(answer.includes('&lt;script&gt;') && !answer.includes('<script>'));
});
