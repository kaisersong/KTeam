import {test} from 'node:test';
import assert from 'node:assert/strict';
import {collaborationSummary} from '../src/service/aimp-synthesis.js';

const left={address:'left@example.test',draft:'过时的主张',review:'对方建议完全禁止',revision:'我建议小范围试行。条件是全程留痕。'};
const right={address:'right@example.test',draft:'曾建议自动处理',review:'对方建议直接扩大',revision:'先完成评估。仅供复核，暂不同意试行。'};
const example=()=>collaborationSummary({goal:'评估试行条件',members:[left,right]});

test('only final positions inform synthesis, excerpts are author-bound and in original order',()=>{
 const {input,render}=example();
 assert.deepEqual(JSON.parse(input).finalPositions,[
  {slot:'A',lines:['我建议小范围试行。','条件是全程留痕。']},
  {slot:'B',lines:['先完成评估。','仅供复核，暂不同意试行。']},
 ]);
 for(const m of [left,right])for(const v of [m.address,m.draft,m.review])assert(!input.includes(v));
 const s=render(JSON.stringify({A:[2,1],B:[2],decision:'先复核。',tradeoff:'A 允许试行，B 要求先复核。',deliverable:'两稿核心一致。证据与记录一致。',limits:'尚未覆盖全量。'}));
 assert(s.includes('A · '+left.address+'\n「我建议小范围试行。 […] 条件是全程留痕。」'));
 assert(s.includes('B · '+right.address+'\n「仅供复核，暂不同意试行。」'));
 assert.match(s,/小K建议\n先复核。/);
 assert.match(s,/A 允许试行，B 要求先复核。/);
 assert.doesNotMatch(s,/两稿核心一致/);
 assert.match(s,/证据与记录一致。/);
});
test('does not turn model claims into agreement across different scopes or let the model substitute a quote',()=>{
 for(const decision of ['双方均同意试行。','互评后双方均将方案改为复核。','两方达成共识。','两份修订稿已经完全一致。','两人已无分歧。','A 和 B 的意见一致。','**两 稿 核 心 一 致**。','Both agree.']){
  const s=example().render(JSON.stringify({A:0,B:['冒名引用'],decision,tradeoff:'两稿意见不一致。'}));
  assert(!s.includes(decision));
  assert(!s.includes('冒名引用'));
  assert(s.includes('两稿意见不一致。'));
  assert(s.includes('条件是全程留痕。')&&s.includes('暂不同意试行。'));
 }
});
test('missing or malformed fields retain both independent sources without attributing an endorsement',()=>{
 for(const result of ['意见一致','{"A":1,"B":2','{}','[]','{"decision":" ","A":[999],"B":[-1]}']){
  const text=example().render(result);
  assert.match(text,/未能给出可核对/);
  assert.doesNotMatch(text,/意见一致/);
  assert.match(text,/我建议小范围试行。/);
  assert.match(text,/仅供复核，暂不同意试行。/);
 }
});
test('historical wording in a revision is preserved as a quote and never promoted to a global fact',()=>{
 const m={...right,revision:'两人一致同意，这是我的理解。'};
 const s=collaborationSummary({goal:'review',members:[m,left]}).render(JSON.stringify({A:[1],B:[1],decision:'意见一致。优先核查范围。'}));
 assert.ok(s.startsWith('小K建议\n优先核查范围。'));
 assert.equal(s.split('一致').length,2);
 assert.ok(s.includes('「'+m.revision+'」'));
});
