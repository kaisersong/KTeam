import {test} from 'node:test';
import assert from 'node:assert/strict';
import {unexecutedModelToolOutput} from '../src/protocol/model-tool-output.js';

const call='{"name":"bash","arguments":{"command":"ls"}}';
const fenced=(tag:string)=>'  \n```'+tag+'\n  '+call+'\n```\n ';

test('only tool-enabled turns reject whole JSON tool requests',()=>{
 for(const text of [
  call,'{"function":"bash","arguments":{"command":"ls"}}',
  '{"name":"mcp__slide-renderer__render_slide","arguments":{"brief_json":"{}"}}',
  '{"arguments":{},"name":"Update.shared_context:v1-2"}',
  JSON.stringify({name:'a'.repeat(128),arguments:{}}),
  JSON.stringify({name:'bash',arguments:'{"command":"pwd"}'}),
  ' \n'+call+'\t',fenced('json'),fenced('JSON'),fenced(''),
 ]){
  assert.equal(unexecutedModelToolOutput(text),true,text);
  assert.equal(unexecutedModelToolOutput(text,{toolsEnabled:true}),true,text);
  assert.equal(unexecutedModelToolOutput(text,{toolsEnabled:false}),false,text);
 }
});

test('prose, multiple examples and unrelated JSON are ordinary text',()=>{
 const block=fenced('json');
 for(const text of [
  '示例 '+call,call+' 仅为示例','示例'+block,block+'仅为示例',block+block,
  fenced('js'),call+call,'{bad}', '['+call+']',
  '{"name":"bash","arguments":{},"description":"example"}','{"name":"bash"}',
  '{"name":"bash","function":"read"}','{"tool":"bash","arguments":{}}',
  '{"notify":true,"text":"hi"}',
 ])assert.equal(unexecutedModelToolOutput(text),false,text);
});

test('names and object arguments must both be valid',()=>{
 for(const name of ['',null,1,'John Doe',' bash','bash ','1bash','a'.repeat(129)]){
  assert.equal(unexecutedModelToolOutput(JSON.stringify({name,arguments:{}})),false,String(name));
 }
 for(const args of [null,[],1,true,'invalid','[]','null','1','true','"text"']){
  const text=JSON.stringify({function:'bash',arguments:args});
  assert.equal(unexecutedModelToolOutput(text),false,text);
 }
});

test('explicit tool markup is rejected even on tool-free turns',()=>{
 for(const text of ['说明\n<｜｜DSML｜｜ invoke','<||DSML|| calls>','<tool_call>bad','</tool_calls>','<bash>{','<update_shared_context> {}']){
  assert.equal(unexecutedModelToolOutput(text),true,text);
  assert.equal(unexecutedModelToolOutput(text,{toolsEnabled:false}),true,text);
 }
});
