// Gold-set evaluation runner (slice R-1).
// Usage: npm run build && node scripts/ontology-gold-eval.mjs [--out <file>]
//        [--gold <file>] [--seed <file>] [--gates <file>]
// Default adapter is the offline extractive stub: it proves the pipeline and
// retrieval path, not model quality. A real model adapter implements the
// ModelAdapter interface in src/ontology/gold-eval.ts and is wired in here;
// both arms must use the same adapter, questions and order.
import {readFile, writeFile, mkdir} from 'node:fs/promises';
import {dirname, join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {runGoldEval, stubAdapter} from '../dist/src/ontology/gold-eval.js';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const args = process.argv.slice(2);
const option = (name, fallback) => {
  const index = args.indexOf('--' + name);
  return index >= 0 && args[index + 1] ? args[index + 1] : fallback;
};
const readJson = async path => JSON.parse(await readFile(path, 'utf8'));

const gold = await readJson(option('gold', join(root, 'eval/ontology-gold/gold-set.fictional.json')));
const seed = await readJson(option('seed', join(root, 'eval/ontology-gold/seed.fictional.json')));
const gate = await readJson(option('gates', join(root, 'eval/ontology-gold/gates.json')));

const result = await runGoldEval({gold, seed, gate, adapter: stubAdapter()});
const out = option('out', join(root, 'eval/ontology-gold/results', `run-${result.runId}.json`));
await mkdir(dirname(out), {recursive: true});
await writeFile(out, JSON.stringify(result, null, 2) + '\n');

for (const arm of result.arms) {
  console.log(`${arm.arm}: accuracy=${arm.accuracy.toFixed(3)} pointRecall=${arm.pointRecall.toFixed(3)} ` +
    `forbiddenHitRate=${arm.forbiddenHitRate.toFixed(3)} toolCalls=${arm.toolCallsTotal} ` +
    `inputBytes=${arm.inputBytesTotal} tokenEstimateUpperBound=${arm.tokenEstimateUpperBoundTotal} (estimate)`);
}
console.log(`delta accuracy=${result.delta.accuracy.toFixed(3)} gate=${result.gateVerdict.passed ? 'PASS' : 'FAIL'}`);
console.log(`adapter=${result.adapter} (stub run proves pipeline only, not model quality)`);
console.log(`result written to ${out}`);
if (!result.gateVerdict.passed) process.exitCode = 1;
