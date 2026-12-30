import {execFileSync} from 'node:child_process';
import {realpathSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const repository = 'kaisersong/KTeam';
const stable = /^v\d+\.\d+\.\d+$/;
const version = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const limit = 5;

function api(suffix, ...options) {
  const result = execFileSync('gh', ['api', '--hostname', 'github.com',
    'repos/' + repository + '/releases' + suffix, ...options],
  {encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 60_000});
  return result ? JSON.parse(result) : null;
}

function snapshot(release) {
  const {id, tag_name: tag, draft, prerelease, immutable, published_at, updated_at, assets} = release;
  const published = draft ? null : Date.parse(published_at);
  const updated = Date.parse(updated_at);
  if (!Number.isSafeInteger(id) || id <= 0 || typeof tag !== 'string' ||
      typeof draft !== 'boolean' || typeof prerelease !== 'boolean' ||
      !Number.isFinite(updated) || (draft ? published_at !== null : !Number.isFinite(published)) ||
      !Array.isArray(assets)) throw new Error('Invalid release metadata');
  // Downloads change the counter without changing the actual release.
  const files = assets.map(({id, name, size, state, updated_at, digest}) =>
    ({id, name, size, state, updated_at, digest})).sort((a, b) => a.id - b.id);
  return {id, tag, draft, prerelease, immutable, published, updated, files};
}

function inventory(request) {
  const pages = request('?per_page=100', '--paginate', '--slurp');
  if (!Array.isArray(pages) || !pages.every(Array.isArray)) throw new Error('Invalid release pages');
  const rows = pages.flat().map(snapshot);
  if (new Set(rows.map(r => r.id)).size !== rows.length) throw new Error('Repeated release ID');
  return rows;
}

function hasChecksums(release) {
  return release.files.some(f => f.name === 'SHA256SUMS' && f.state === 'uploaded' && f.size > 0);
}

function verifyLatest(request, expected) {
  const latest = snapshot(request('/latest'));
  if (!expected || latest.id !== expected.id || latest.tag !== expected.tag || latest.draft ||
      latest.prerelease || !hasChecksums(latest)) {
    throw new Error('Latest verified release changed or is incomplete');
  }
}

export function retainReleases({repo, tag, args = [], request = api, log = console.log}) {
  if (repo !== repository || !stable.test(tag)) throw new Error('Expected a KTeam stable release');
  if (args.length > 1 || (args.length && !['--apply', '--dry-run'].includes(args[0]))) {
    throw new Error('Usage: node scripts/retain-releases.mjs [--dry-run|--apply]');
  }
  const rows = inventory(request);
  const releases = rows.filter(r => !r.draft && !r.prerelease && stable.test(r.tag))
    .sort((a, b) => b.published - a.published || b.id - a.id);
  if (releases[0]?.tag !== tag) throw new Error('Expected newest stable release ' + tag);
  verifyLatest(request, releases[0]);

  const keep = releases.slice(0, limit);
  const cutoff = keep[limit - 1];
  const old = releases.slice(limit);
  // Keep active drafts and previews, including ones prepared early for a future version.
  if (cutoff) {
    old.push(...rows.filter(r => (r.draft || r.prerelease) && version.test(r.tag) &&
      r.updated < cutoff.published && (r.published ?? 0) < cutoff.published &&
      r.tag.split('-')[0].localeCompare(cutoff.tag, 'en', {numeric: true}) < 0));
  }
  const apply = args[0] === '--apply';
  const plan = {apply, keep: keep.map(r => r.tag), remove: old.map(r => ({id: r.id, tag: r.tag})),
    assets: old.reduce((sum, r) => sum + r.files.length, 0)};
  log(JSON.stringify(plan));
  if (!apply || !old.length) return plan;

  if (!keep.every(hasChecksums)) throw new Error('Incomplete retained release');
  for (const item of old) {
    verifyLatest(request, releases[0]);
    const path = '/' + item.id;
    const current = snapshot(request(path));
    if (current.immutable !== false || JSON.stringify(current) !== JSON.stringify(item)) {
      throw new Error('Release changed or locked: ' + item.id);
    }
    // Only delete the release by ID. Never delete the underlying Git ref.
    request(path, '--method', 'DELETE', '--silent');
    log('Removed release ' + item.tag + ' (' + item.id + ')');
  }
  const remaining = new Map(inventory(request).map(r => [r.id, r.tag]));
  verifyLatest(request, releases[0]);
  if (keep.some(r => remaining.get(r.id) !== r.tag) || old.some(r => remaining.has(r.id))) {
    throw new Error('Unexpected release inventory after cleanup');
  }
  return plan;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1])) {
  retainReleases({repo: process.env.GH_REPO, tag: process.env.RELEASE_TAG, args: process.argv.slice(2)});
}
