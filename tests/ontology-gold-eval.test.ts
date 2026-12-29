import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {join} from 'node:path';
import {runGoldEval, scoreAnswer, stubAdapter, validateGoldSet} from '../src/ontology/gold-eval.js';
import type {GoldGate, GoldSet, SeedSet} from '../src/ontology/gold-eval.js';

const dir = join(process.cwd(), 'eval/ontology-gold');
const read = <T>(name: string) => JSON.parse(readFileSync(join(dir, name), 'utf8')) as T;
const gold = read<GoldSet>('gold-set.fictional.json');
const seed = read<SeedSet>('seed.fictional.json');
const gate = read<GoldGate>('gates.json');

test('虚构金标集通过校验，未标注或引用不存在定义时拒绝', () => {
  validateGoldSet(gold, seed);
  assert.equal(gold.fictional, true);
  assert.throws(() => validateGoldSet({...gold, fictional: false}, seed), /gold_eval_invalid/);
  const broken = structuredClone(gold);
  broken.questions[0]!.sourceDefinitionIds = ['def-does-not-exist'];
  assert.throws(() => validateGoldSet(broken, seed), /unknown definition/);
  const duplicate = structuredClone(gold);
  duplicate.questions[1]!.id = duplicate.questions[0]!.id;
  assert.throws(() => validateGoldSet(duplicate, seed), /duplicate/);
});

test('判分要求全部要点命中且无禁用口径', () => {
  const question = gold.questions.find(q => q.id === 'q10')!;
  assert.equal(scoreAnswer(question,
    '已核销团购券数除以已售团购券数；过期未核销券在到期次月计入分母。').passed, true);
  const wrong = scoreAnswer(question,
    '已核销团购券数除以发放团购券数，含赠券；过期未核销券在到期次月计入分母。');
  assert.equal(wrong.passed, false);
  assert.ok(wrong.forbiddenHit.length > 0);
});

test('stub 对照跑通：有本体显著高于无本体，草稿与被替代决策不进答案', async () => {
  const result = await runGoldEval({gold, seed, gate, adapter: stubAdapter(),
    runId: 'test-run', now: () => new Date('2026-12-29T00:00:00Z')});
  const [withOntology, withoutOntology] = result.arms;
  assert.ok(withOntology && withoutOntology);
  assert.equal(withOntology.accuracy, 1);
  assert.ok(withoutOntology.accuracy < withOntology.accuracy);
  // Only the abstain question can pass without context.
  assert.equal(withoutOntology.items.filter(item => item.passed).length, 1);
  assert.equal(withOntology.toolCallsTotal, gold.questions.length);
  assert.equal(withoutOntology.toolCallsTotal, 0);
  assert.equal(withOntology.forbiddenHitRate, 0);
  assert.equal(result.gateVerdict.passed, true);
  assert.ok(result.notes.some(note => note.includes('not model quality')));
  // Draft conflict definition is trimmed by contextPack, never retrieved.
  for (const item of withOntology.items)
    assert.ok(!item.retrievedDefinitionIds.includes('def-groupbuy-draft'));
  // Token figures are labelled estimates (byte upper bound).
  assert.equal(withOntology.tokenEstimateUpperBoundTotal, withOntology.inputBytesTotal);
});

test('真实适配器接口：同一适配器两臂只差上下文', async () => {
  const contexts: string[] = [];
  const adapter = {name: 'fake-real', async answer({context}: {question: string; context: string}) {
    contexts.push(context);
    return {text: context ? '营业 20 天，闭店超过 10 天不计入。' : '不知道。', toolCalls: 0};
  }};
  const single: GoldSet = {...gold, questions: [gold.questions[0]!]};
  const result = await runGoldEval({gold: single, seed, gate, adapter});
  assert.equal(contexts.length, 2);
  assert.ok(contexts[0]!.length > 0);
  assert.equal(contexts[1], '');
  assert.equal(result.arms[0]!.accuracy, 1);
  assert.equal(result.arms[1]!.accuracy, 0);
});
