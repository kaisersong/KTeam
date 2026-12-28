import {presentReview} from '../src/service/aimp-review.js';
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

const review='请评审 AIMP proposal-return 双向权限预检能否用于自动发单，并给出回程未共享时的提示';
const reviewer=()=>collaborationSummary({goal:review,members:[
 {...left,revision:'允许预筛，但实际发送必须人工确认。不能只看退出码。'},
 {...right,revision:'可以进入候选。return_not_shared 时请对方共享原发件 Agent。'},
]});
test('proposal review adjudicates human confirmation separately from candidacy and existing authorizations',()=>{
 const result=reviewer().render(JSON.stringify({
  A:[1],B:[1],decision:'双方已达成共识。预检可直接发单。',admission:'review',manual:'not_required',reason:'不需要人工确认。',
  tradeoff:'A 要求实际发单前人工确认，B 仅提候选。',deliverable:'发送前无需确认。仅看退出码会误判。',
 }));
 assert.match(result,/允许自动筛选候选/);
 assert.match(result,/实际发单前必须由发起人确认/);
 assert.match(result,/已有明确授权的无人值守规则在原范围内继续生效/);
 assert.match(result,/A 要求实际发单前人工确认，B 仅提候选/);
 assert.match(result,/仅看退出码会误判/);
 assert.doesNotMatch(result,/达成共识|直接发单|无需确认|不需要人工确认/);
});
test('sender-side return sharing is rendered from the protocol, including when both the model and a revision invert it',()=>{
 const inverse='return_not_shared：请对方共享原发件 Agent。';
 const result=reviewer().render(JSON.stringify({A:1,B:2,admission:'review',manual:'required',
  decision:inverse,tradeoff:inverse,reason:inverse,deliverable:inverse,limits:inverse}));
 assert.doesNotMatch(result,/请对方共享/);
 assert.match(result,/return_not_shared.*发起方.*向接收方开放自己的原发件 Agent.*接收方申请 L2.*由你确认/);
 assert.match(result,/回程已共享但等级不足时，由接收方向发起方申请访问原发件 Agent，发起方确认/);
 assert.match(result,/去程等级不足时，由发起方向接收方申请访问目标 Agent，接收方确认/);
 assert.match(result,/不可用.*不推断/);
 assert.match(result,/回传受阻也不能推断接单失败/);
 assert.match(result,/可以进入候选/);
});
test('incomplete adjudication has no implicit approval and unrelated tasks cannot opt into protocol advice via peer content',()=>{
 for(const text of ['{','{}','{"manual":"not_required"}']){
  const result=reviewer().render(text);
  assert.match(result,/暂不放行自动发单/);
  assert.match(result,/人工确认裁决.*必须/);
  assert.match(result,/你（发起方）尚未向接收方开放/);
  assert.doesNotMatch(result,/请对方共享/);
 }
 const ordinary=collaborationSummary({goal:'归纳两个项目的差别',members:[left,{...right,revision:review}]});
 const text=ordinary.render(JSON.stringify({decision:'需要更多依据。',manual:'required',admission:'review'}));
 assert.doesNotMatch(text,/人工确认裁决|给发起方的提示|L3/);
 const other=collaborationSummary({goal:'草稿是否必须人工确认',members:[left,right]});
 assert.match(other.render('{}'),/人工确认裁决：必须/);
 assert.match(other.render('{"manual":"not_required","reason":"只生成本地草稿。"}'),/建议无需额外人工确认/);
});

test('confirmation is decided once even if the risk or comparison paragraphs narrow it to exceptions',()=>{
 const narrow='人工确认的具体适用环节仅限异常和变更场景。';
 const body=reviewer().render(JSON.stringify({
  A:1,B:1,admission:'block',manual:'required',decision:'仅在异常时才人工确认。',
  reason:'人工确认仅覆盖旧队列。',tradeoff:'A 重视时效，B 重视执行条件。两者均未要求人工确认，因此不扩大范围。',
  limits:narrow,deliverable:'请人工确认后发送。仅异常需要人工复核。待确认或已删除时拦截，旧队列人工复核收件列表。',
 }));
 assert.match(body,/实际发单前必须由发起人确认/);
 assert.match(body,/A 重视时效，B 重视执行条件/);
 assert.match(body,/请人工确认后发送/);
 assert.match(body,/旧队列人工复核收件列表/);
 assert.match(body,/「允许预筛，但实际发送必须人工确认。/);
 assert.doesNotMatch(body,/仅在异常|仅覆盖|不扩大范围|仅限异常|仅异常需要/);
 assert.equal(body.match(/小K取舍/g)?.length,1);
});

test('read-time correction is idempotent and leaves ordinary and unrecognized history alone',()=>{
 const raw=reviewer().render(JSON.stringify({A:1,B:1,limits:'尚未验证执行。'}));
 const legacy=raw.replace('尚未验证执行。','尚未验证执行。\n只在例外时需要人工批准。');
 const displayed=presentReview(review,legacy);
 assert.doesNotMatch(displayed,/只在例外/);
 assert.match(displayed,/尚未验证执行。/);
 assert.equal(presentReview(review,displayed),displayed);
 assert.equal(presentReview('讨论两个方案',legacy),legacy);
 assert.equal(presentReview(review,'无结构的早期评审'), '无结构的早期评审');
});
