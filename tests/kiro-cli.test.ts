import {test} from 'node:test';
import assert from 'node:assert/strict';
import {kiroArgs,parseKiroOutput} from '../src/runtime/kiro-cli.js';
import {localArgs,localStdin,parseNativeOutput} from '../src/runtime/local-agents.js';

const sessionId='sess_fixture_kiro_0001';
const started={type:'runStarted',data:{payloadSchema:'acp',acpProtocolVersion:1,engine:'v3',workspaceTrust:{trust:'trusted',source:'default',workspaceConfig:[]}}};
const chunk=(text:string,id=sessionId)=>({type:'sessionUpdate',data:{sessionId:id,update:{sessionUpdate:'agent_message_chunk',content:{type:'text',text}}}});
const metadata=(id=sessionId)=>({type:'metadata',data:{sessionId:id,meteringUsage:[],turnDurationMs:2152,contextUsagePercentage:0.8856}});
const finished=(overrides:Record<string,unknown>={})=>({type:'runFinished',data:{sessionId,status:'success',stopReason:'end_turn',finalText:'OK',finalTextTruncated:false,...overrides}});
const ndjson=(frames:unknown[],extra='')=>frames.map(frame=>JSON.stringify(frame)).join('\n')+(extra?'\n'+extra:'');

test('Kiro conversation args trust tools, probes stay untrusted, and prompts stay on stdin',()=>{
 assert.deepEqual(kiroArgs(),['chat','--v3','--no-interactive','--output-format','stream-json','--trust-all-tools']);
 assert.deepEqual(kiroArgs({probe:true,readonly:true}),['chat','--v3','--no-interactive','--output-format','stream-json']);
 assert.deepEqual(kiroArgs({sessionId,model:'kiro-mini'}),['chat','--v3','--no-interactive','--output-format','stream-json','--trust-all-tools','--resume-id',sessionId,'--model','kiro-mini']);
 assert.deepEqual(localArgs('kiro','do not put this on argv',{sessionId}),kiroArgs({sessionId}));
 assert.equal(localStdin('kiro','prompt via stdin'),'prompt via stdin');
 assert.ok(!localArgs('kiro','prompt via stdin').includes('prompt via stdin'));
});

test('parseKiroOutput reads sampled stream-json events and ignores diagnostic lines',()=>{
 const output=parseKiroOutput(ndjson([started,chunk('O'),chunk('K'),metadata(),finished()],'native diagnostic'),'');
 assert.equal(output.text,'OK');
 assert.equal(output.sessionId,sessionId);
});

test('parseKiroOutput prefers concatenated chunks when finalText is truncated',()=>{
 const output=parseKiroOutput(ndjson([
  started,chunk('Hello '),chunk('world'),metadata(),
  finished({finalText:'Hell',finalTextTruncated:true}),
 ]),'');
 assert.equal(output.text,'Hello world');
});

test('parseKiroOutput maps runError, denied tools and login prompts',()=>{
 assert.throws(()=>parseKiroOutput(ndjson([
  started,{type:'runError',data:{sessionId,stage:'model',message:'synthetic kiro failure',errorType:'FixtureError'}},
 ]),''),{code:'native_execution_failed'});
 assert.throws(()=>parseKiroOutput(ndjson([
  started,chunk('[denied] tool permission approval is not supported in non-interactive mode. Use --trust-all-tools to auto-approve.'),
  finished({finalText:'[denied] tool permission approval is not supported in non-interactive mode. Use --trust-all-tools to auto-approve.'}),
 ]),''),{code:'native_approval_required'});
 assert.throws(()=>parseKiroOutput('','Please run kiro-cli login'),{code:'native_login_required'});
 assert.throws(()=>parseNativeOutput('kiro',{stdout:'',stderr:'authentication required',code:1}),{code:'native_login_required'});
 assert.throws(()=>parseKiroOutput(ndjson([started,chunk('OK'),finished({status:'error',finalText:''})]),''),{code:'native_execution_failed'});
});

test('parseKiroOutput rejects mixed session identifiers',()=>{
 assert.throws(()=>parseKiroOutput(ndjson([
  started,chunk('OK','sess_fixture_kiro_other01'),finished(),
 ]),''),{code:'native_session_invalid'});
});
