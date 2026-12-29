import {contextPack, normalize} from './context.js';
import type {PackItem} from './types.js';

// Gold-set evaluation harness (slice R-1). It measures whether giving the
// same model ontology context changes answer quality, tool calls and input
// size on a fixed question set. The question set, seed definitions and gate
// thresholds are data files (eval/ontology-gold/); this module only defines
// their shape, scoring and the two-arm runner, so a steward can later swap
// in real questions without touching the pipeline.
//
// Honesty rules baked in:
// - A gold set must declare `fictional: true` or carry a steward sign-off
//   reference; unlabelled sets are rejected so real chat content cannot be
//   dropped in silently.
// - Token figures are a UTF-8 byte upper bound (same accounting as
//   contextPack), never a provider tokenizer count. They are estimates.
// - The offline stub adapter is extractive: it can only quote context it was
//   given. A stub run proves the pipeline and the retrieval path, not model
//   quality. Real verdicts require a real model adapter.

export type GoldQuestion = {
  id: string;
  question: string;
  // Substrings a correct answer must contain (scored after normalization).
  expectedPoints: string[];
  // Substrings that mark a wrong or superseded口径; any hit fails the item.
  forbiddenPoints?: string[];
  // Seed definition ids this question is grounded in (provenance, and the
  // retrieval target a reviewer can audit). Empty means "must abstain".
  sourceDefinitionIds: string[];
  category?: string;
};

export type GoldSet = {
  version: string;
  domain: string;
  fictional: boolean;
  stewardSignoff?: string;
  questions: GoldQuestion[];
};

export type SeedSet = {
  version: string;
  domain: string;
  fictional: boolean;
  definitions: PackItem[];
};

export type GoldGate = {
  version: string;
  frozenAt: string;
  provenance: string;
  thresholds: {
    withOntologyAccuracyMin: number;
    accuracyDeltaMin: number;
    forbiddenHitRateMax: number;
    toolCallsPerQuestionMax: number;
  };
};

export type ModelRequest = {question: string; context: string};
export type ModelReply = {text: string; toolCalls?: number};
export interface ModelAdapter {
  name: string;
  answer(request: ModelRequest): Promise<ModelReply>;
}

// Retrieval is pluggable: the default searches the seed definitions; a real
// deployment can wrap ontology_search / ontology_context_pack instead. It
// returns candidate PackItems; contextPack still applies budget, status and
// provenance trimming exactly as in production.
export type GoldSearch = (question: string) => Promise<PackItem[]> | PackItem[];

function fail(message: string): never {
  throw new Error('gold_eval_invalid: ' + message);
}

export function validateGoldSet(gold: GoldSet, seed: SeedSet): void {
  if (!gold.version || !gold.domain) fail('gold set needs version and domain');
  if (gold.fictional !== true && !gold.stewardSignoff)
    fail('gold set must declare fictional:true or carry stewardSignoff');
  if (seed.fictional !== true && !gold.stewardSignoff)
    fail('seed set must declare fictional:true or carry stewardSignoff');
  if (gold.domain !== seed.domain) fail('gold and seed domain mismatch');
  if (!gold.questions.length) fail('gold set has no questions');
  const seedIds = new Set(seed.definitions.map(item => item.id));
  if (seedIds.size !== seed.definitions.length) fail('duplicate seed definition id');
  const seen = new Set<string>();
  for (const q of gold.questions) {
    if (!q.id || seen.has(q.id)) fail('duplicate or empty question id: ' + q.id);
    seen.add(q.id);
    if (!q.question.trim()) fail('empty question: ' + q.id);
    if (!q.expectedPoints.length) fail('question has no expected points: ' + q.id);
    for (const ref of q.sourceDefinitionIds)
      if (!seedIds.has(ref)) fail(`question ${q.id} references unknown definition ${ref}`);
  }
}

export function validateGate(gate: GoldGate): void {
  if (!gate.version || !gate.frozenAt || !gate.provenance)
    fail('gate needs version, frozenAt and provenance');
  const t = gate.thresholds;
  for (const [key, value] of Object.entries(t))
    if (typeof value !== 'number' || Number.isNaN(value) || value < 0)
      fail('gate threshold invalid: ' + key);
}

export type ItemScore = {
  id: string;
  passed: boolean;
  pointsHit: string[];
  pointsMissed: string[];
  forbiddenHit: string[];
};

export function scoreAnswer(question: GoldQuestion, answer: string): ItemScore {
  const text = normalize(answer);
  const hit = (point: string) => text.includes(normalize(point));
  const pointsHit = question.expectedPoints.filter(hit);
  const pointsMissed = question.expectedPoints.filter(point => !hit(point));
  const forbiddenHit = (question.forbiddenPoints ?? []).filter(hit);
  return {id: question.id, passed: pointsMissed.length === 0 && forbiddenHit.length === 0,
    pointsHit, pointsMissed, forbiddenHit};
}

// Deterministic seed search: term overlap weighs most, definition overlap
// breaks ties. Mirrors the production substring-search character closely
// enough for a fictional regression set; it is not the production ranker.
export function seedSearch(seed: SeedSet, limit = 3): GoldSearch {
  return question => {
    const q = normalize(question);
    return seed.definitions
      .map(item => {
        let score = 0;
        if (q.includes(normalize(item.term))) score += 10;
        for (const word of normalize(item.term).split(' '))
          if (word.length >= 2 && q.includes(word)) score += 2;
        // Adjacent Han pairs from the term, so 活跃门店数 still matches 活跃门店.
        const term = normalize(item.term);
        for (let i = 0; i + 2 <= term.length; i++)
          if (q.includes(term.slice(i, i + 2))) score += 1;
        return {item, score};
      })
      .filter(row => row.score > 0)
      .sort((a, b) => b.score - a.score || a.item.id.localeCompare(b.item.id))
      .slice(0, limit)
      .map(row => row.item);
  };
}

// Offline extractive stub. With context it quotes the current (non-superseded)
// definitions it was handed; without context it abstains. It never invents
// facts, so any with/without delta in a stub run is attributable to the
// retrieval+pack path alone.
export function stubAdapter(): ModelAdapter {
  return {
    name: 'offline-stub-extractive',
    async answer({context}) {
      const items = parseContextItems(context)
        .filter(item => item.status !== 'superseded');
      if (!items.length)
        return {text: '无法确认：没有已发布的定义可依据。', toolCalls: 0};
      return {text: items.map(item => `${item.term}：${item.definition}`).join('\n'),
        toolCalls: 0};
    },
  };
}

function parseContextItems(context: string): PackItem[] {
  if (!context) return [];
  try {
    const pack = JSON.parse(context) as {items?: PackItem[]};
    return Array.isArray(pack.items) ? pack.items : [];
  } catch {
    return [];
  }
}

export type ArmItemResult = ItemScore & {
  answer: string;
  toolCalls: number;
  inputBytes: number;
  // Estimate only: UTF-8 byte upper bound, not a tokenizer count.
  tokenEstimateUpperBound: number;
  latencyMs: number;
  retrievedDefinitionIds: string[];
};

export type ArmResult = {
  arm: 'with-ontology' | 'without-ontology';
  accuracy: number;
  pointRecall: number;
  forbiddenHitRate: number;
  toolCallsTotal: number;
  toolCallsPerQuestion: number;
  inputBytesTotal: number;
  tokenEstimateUpperBoundTotal: number;
  items: ArmItemResult[];
};

export type GoldRunResult = {
  formatVersion: '1';
  runId: string;
  startedAt: string;
  adapter: string;
  goldSet: {version: string; domain: string; fictional: boolean; questions: number};
  seedSet: {version: string; definitions: number};
  gate: {version: string; frozenAt: string};
  arms: ArmResult[];
  delta: {accuracy: number; toolCallsPerQuestion: number; inputBytesTotal: number};
  gateVerdict: {passed: boolean; checks: {name: string; actual: number; threshold: number; passed: boolean}[]};
  notes: string[];
};

async function runArm(arm: ArmResult['arm'], gold: GoldSet, adapter: ModelAdapter,
  search: GoldSearch): Promise<ArmResult> {
  const items: ArmItemResult[] = [];
  for (const question of gold.questions) {
    let context = '';
    let toolCalls = 0;
    let retrieved: string[] = [];
    if (arm === 'with-ontology') {
      const matches = await search(question.question);
      toolCalls += 1; // one ontology_search/context_pack call per question
      const pack = contextPack(matches, 12000, 12000);
      retrieved = pack.items.map(item => item.id);
      context = JSON.stringify(pack);
    }
    const input = question.question + '\n' + context;
    const started = performance.now();
    const reply = await adapter.answer({question: question.question, context});
    const latencyMs = performance.now() - started;
    toolCalls += reply.toolCalls ?? 0;
    const inputBytes = Buffer.byteLength(input);
    items.push({...scoreAnswer(question, reply.text), answer: reply.text, toolCalls,
      inputBytes, tokenEstimateUpperBound: inputBytes, latencyMs,
      retrievedDefinitionIds: retrieved});
  }
  const totalPoints = gold.questions.reduce((n, q) => n + q.expectedPoints.length, 0);
  const hitPoints = items.reduce((n, item) => n + item.pointsHit.length, 0);
  const forbiddenItems = items.filter(item => item.forbiddenHit.length).length;
  const toolCallsTotal = items.reduce((n, item) => n + item.toolCalls, 0);
  return {
    arm,
    accuracy: items.filter(item => item.passed).length / items.length,
    pointRecall: totalPoints ? hitPoints / totalPoints : 0,
    forbiddenHitRate: forbiddenItems / items.length,
    toolCallsTotal,
    toolCallsPerQuestion: toolCallsTotal / items.length,
    inputBytesTotal: items.reduce((n, item) => n + item.inputBytes, 0),
    tokenEstimateUpperBoundTotal: items.reduce((n, item) => n + item.tokenEstimateUpperBound, 0),
    items,
  };
}

export async function runGoldEval(input: {
  gold: GoldSet;
  seed: SeedSet;
  gate: GoldGate;
  adapter: ModelAdapter;
  search?: GoldSearch;
  runId?: string;
  now?: () => Date;
}): Promise<GoldRunResult> {
  validateGoldSet(input.gold, input.seed);
  validateGate(input.gate);
  const search = input.search ?? seedSearch(input.seed);
  const startedAt = (input.now ?? (() => new Date()))();
  // Same adapter, same questions, same order: only the context differs.
  const withOntology = await runArm('with-ontology', input.gold, input.adapter, search);
  const withoutOntology = await runArm('without-ontology', input.gold, input.adapter, search);
  const t = input.gate.thresholds;
  const checks = [
    {name: 'withOntologyAccuracyMin', actual: withOntology.accuracy,
      threshold: t.withOntologyAccuracyMin, passed: withOntology.accuracy >= t.withOntologyAccuracyMin},
    {name: 'accuracyDeltaMin', actual: withOntology.accuracy - withoutOntology.accuracy,
      threshold: t.accuracyDeltaMin,
      passed: withOntology.accuracy - withoutOntology.accuracy >= t.accuracyDeltaMin},
    {name: 'forbiddenHitRateMax', actual: withOntology.forbiddenHitRate,
      threshold: t.forbiddenHitRateMax, passed: withOntology.forbiddenHitRate <= t.forbiddenHitRateMax},
    {name: 'toolCallsPerQuestionMax', actual: withOntology.toolCallsPerQuestion,
      threshold: t.toolCallsPerQuestionMax,
      passed: withOntology.toolCallsPerQuestion <= t.toolCallsPerQuestionMax},
  ];
  return {
    formatVersion: '1',
    runId: input.runId ?? startedAt.toISOString().replace(/[:.]/g, '-'),
    startedAt: startedAt.toISOString(),
    adapter: input.adapter.name,
    goldSet: {version: input.gold.version, domain: input.gold.domain,
      fictional: input.gold.fictional, questions: input.gold.questions.length},
    seedSet: {version: input.seed.version, definitions: input.seed.definitions.length},
    gate: {version: input.gate.version, frozenAt: input.gate.frozenAt},
    arms: [withOntology, withoutOntology],
    delta: {
      accuracy: withOntology.accuracy - withoutOntology.accuracy,
      toolCallsPerQuestion: withOntology.toolCallsPerQuestion - withoutOntology.toolCallsPerQuestion,
      inputBytesTotal: withOntology.inputBytesTotal - withoutOntology.inputBytesTotal,
    },
    gateVerdict: {passed: checks.every(check => check.passed), checks},
    notes: [
      'tokenEstimateUpperBound is a UTF-8 byte upper bound (estimate), not a tokenizer count.',
      'Accuracy = questions with all expected points and no forbidden point, over all questions.',
      input.adapter.name === 'offline-stub-extractive'
        ? 'Stub adapter run: proves pipeline and retrieval path only, not model quality.'
        : 'Real adapter run: same adapter and questions in both arms; only ontology context differs.',
    ],
  };
}
