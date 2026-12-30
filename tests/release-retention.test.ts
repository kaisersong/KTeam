import {test} from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {createRequire} from 'node:module';

const {retainReleases} = await import(new URL('../../scripts/retain-releases.mjs', import.meta.url).href);
const repo = 'kaisersong/KTeam';
const tag = 'v1.0.7';

function release(id: number) {
  const stamp = new Date(Date.UTC(2026, 2, id)).toISOString();
  return {id, tag_name: 'v1.0.' + id, published_at: stamp as string | null, updated_at: stamp,
    draft: false, prerelease: false, immutable: false,
    assets: [{id, name: 'SHA256SUMS', size: 90, state: 'uploaded'}]};
}

function fixture(rows = [1, 5, 4, 2, 3, 7, 6].map(release)) {
  const deleted: string[] = [];
  const request = (path: string, ...args: string[]) => {
    if (path === '?per_page=100') {
      assert.deepEqual(args, ['--paginate', '--slurp']);
      return [rows.slice(0, 3), rows.slice(3)];
    }
    if (path === '/latest') return rows.find(r => r.tag_name === tag);
    const index = rows.findIndex(r => '/' + r.id === path);
    assert.ok(index >= 0);
    if (!args.length) return rows[index];
    assert.deepEqual(args, ['--method', 'DELETE', '--silent']);
    deleted.push(path);
    rows.splice(index, 1);
  };
  const run = (options = {}) => retainReleases({repo, tag, request, log: () => {}, args: ['--apply'], ...options});
  const row = (id: number) => {
    const result = rows.find(r => r.id === id);
    assert.ok(result);
    return result;
  };
  return {run, rows, row, deleted, request};
}

test('default retention is read only and sorts all pages by publication, separate from release ID', () => {
  const f = fixture();
  Object.assign(f.row(1), {id: 82, updated_at: release(10).updated_at});
  assert.deepEqual(f.run({args: []}).keep, [7, 6, 5, 4, 3].map(n => release(n).tag_name));
  assert.deepEqual(f.run({args: ['--dry-run']}).remove.map((r: {id: number}) => r.id), [2, 82]);
  assert.deepEqual(f.deleted, []);
  f.run();
  assert.deepEqual(f.deleted, ['/2', '/82']);
  assert.deepEqual(f.run().remove, []);
  assert.deepEqual(fixture([7, 6].map(release)).run().remove, []);
});

test('only stale drafts and previews older than the fifth stable release can be removed', () => {
  const draft = {...release(1), id: 31, tag_name: 'v0.9.9', draft: true, published_at: null};
  const preview = {...release(2), id: 32, tag_name: 'v1.0.2-rc.1', prerelease: true};
  const f = fixture([...Array.from({length: 5}, (_, i) => release(i + 3)), draft, preview,
    {...draft, id: 33, updated_at: release(3).updated_at}, {...draft, id: 34, tag_name: 'v1.0.10'},
    {...preview, id: 35, updated_at: release(6).updated_at}, {...release(1), id: 36, tag_name: 'archive'}]);
  f.run();
  assert.deepEqual(f.deleted, ['/31', '/32']);
});

test('wrong repo, invalid arguments, ambiguous metadata and incomplete release sets fail before deletion', () => {
  const f = fixture();
  for (const options of [{repo: 'other/KTeam'}, {tag: tag + '-test'}, {tag: 'v1.0.6'}, {args: ['--force']}]) {
    assert.throws(() => f.run(options));
  }
  f.rows.push(release(2));
  assert.throws(() => f.run(), /Repeated/);
  f.rows.pop();
  f.row(1).id = -1;
  assert.throws(() => f.run(), /Invalid/);
  f.row(-1).id = 1;
  f.row(5).assets = [];
  assert.throws(() => f.run(), /Incomplete/);
  f.row(7).assets = [];
  assert.throws(() => f.run(), /Latest/);
  assert.deepEqual(f.deleted, []);
});

test('concurrent publication, editing or asset replacement interrupts removal', () => {
  for (const change of ['latest', 'state', 'asset', 'immutable']) {
    const f = fixture();
    let reads = 0;
    assert.throws(() => f.run({request: (path: string, ...args: string[]) => {
      if (path === '/latest' && ++reads === 2 && change === 'latest') return release(8);
      if (path === '/2' && !args.length) {
        if (change === 'state') return {...release(2), draft: true, published_at: null};
        if (change === 'asset') return {...release(2), assets: release(9).assets};
        if (change === 'immutable') return {...release(2), immutable: true};
      }
      return f.request(path, ...args);
    }}), /changed/);
    assert.deepEqual(f.deleted, []);
  }
});

test('an uncertain deletion is not retried and a later run consults fresh state', () => {
  const f = fixture();
  assert.throws(() => f.run({request: (path: string, ...args: string[]) => {
    const result = f.request(path, ...args);
    if (args.includes('DELETE')) throw new Error('response interrupted');
    return result;
  }}), /interrupted/);
  assert.deepEqual(f.deleted, ['/2']);
  f.run();
  assert.deepEqual(f.deleted, ['/2', '/1']);
  const unchanged = fixture();
  assert.throws(() => unchanged.run({request: (path: string, ...args: string[]) =>
    args.includes('DELETE') ? null : unchanged.request(path, ...args)}), /Unexpected/);
});

test('retention runs separately after verified publication using the selected release commit', () => {
  const yaml = createRequire(import.meta.url)('js-yaml');
  const job = yaml.load(readFileSync(new URL('../../.github/workflows/release.yml', import.meta.url), 'utf8'))
    .jobs['retain-releases'];
  assert.deepEqual(job.needs, ['create-release', 'finalize-release']);
  assert.match(job.if, /success\(\).*github.repository == 'kaisersong\/KTeam'.*!contains\(needs.create-release.outputs.tag, '-'\)/);
  assert.equal(job.steps[0].with.ref, '${{ needs.create-release.outputs.sha }}');
  assert.equal(job.steps[0].with['persist-credentials'], false);
  assert.equal(job.steps[1].run, 'node scripts/retain-releases.mjs --apply');
});
