import assert from 'node:assert/strict';
import {randomBytes, randomUUID, createCipheriv, createDecipheriv} from 'node:crypto';
import {mkdtempSync, readFileSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';
import {test, type TestContext} from 'node:test';
import {GitHubConnector} from '../src/service/github/connector.js';
import {GitHubMemberReads} from '../src/service/github/member-reads.js';
import {githubOAuthClientId, GITHUB_OAUTH_SCOPE} from '../src/service/github/official-app.js';
import {GitHubStore} from '../src/service/github/store.js';

const device = {
  device_code: 'private-device-code', user_code: 'FAKE-CODE', verification_uri: 'https://github.com/login/device',
  verification_uri_complete: 'https://github.com/login/device?user_code=FAKE-CODE',
  interval: 5, expires_in: 900,
};
const repo = 'example/project';
const fakeToken = 'private-test-token';
const sha = 'a'.repeat(40);
type HttpCall = {url: string; init?: RequestInit};

async function until(condition: () => unknown) {
  for (let i = 0; i < 200; i++) {
    if (condition()) return;
    await delay(5);
  }
  assert.fail('condition did not complete');
}

function fixture(t: TestContext, clientId = 'fake-client') {
  const root = mkdtempSync(join(tmpdir(), 'kteam-github-test-'));
  const storageFile = join(root, 'github-connector', 'state.enc');
  const key = randomBytes(32);
  const store = new GitHubStore(root, {
    isEncryptionAvailable: () => true,
    encryptString(text) {
      const iv = randomBytes(12);
      const cipher = createCipheriv('aes-256-gcm', key, iv);
      const encrypted = Buffer.concat([cipher.update(text), cipher.final()]);
      return Buffer.concat([iv, cipher.getAuthTag(), encrypted]);
    },
    decryptString(bytes) {
      const cipher = createDecipheriv('aes-256-gcm', key, bytes.subarray(0, 12));
      cipher.setAuthTag(bytes.subarray(12, 28));
      return Buffer.concat([cipher.update(bytes.subarray(28)), cipher.final()]).toString();
    },
  });
  const calls: HttpCall[] = [];
  const opened: string[] = [];
  const intervals: number[] = [];
  const mock = {
    oauthDevice: device,
    token: () => ({access_token: fakeToken, scope: 'repo'}) as object,
    approve: async () => false,
    wait: async (_ms: number, _signal?: AbortSignal) => {},
    api: (url: URL, method: string): Response => {
      if (url.pathname === '/user') return Response.json({login: 'connected-user', id: 42});
      if (url.pathname === '/repos/' + repo) return Response.json({full_name: repo, id: 71});
      if (url.pathname.endsWith('/issues') || url.pathname.endsWith('/pulls')) {
        if (method === 'POST') return Response.json({number: 8}, {status: 201});
        return Response.json([{number: 1, title: 'A change', state: 'open'}]);
      }
      if (/\/(issues|pulls)\/1$/.test(url.pathname)) return Response.json({number: 1, title: 'A change', state: 'open'});
      if (url.pathname.endsWith('/comments')) return Response.json({id: 42}, {status: 201});
      if (url.pathname.endsWith('/contents/file.txt')) {
        if (method === 'PUT') return Response.json({content: {sha}, commit: {sha}}, {status: 200});
        return Response.json({type: 'file', path: 'file.txt', sha, encoding: 'base64', content: 'aGVsbG8='});
      }
      return Response.json({}, {status: 404});
    },
  };
  const connector = new GitHubConnector({
    store, clientId,
    openExternal: async url => {opened.push(url);},
    approve: async () => mock.approve(),
    wait: async (ms, signal) => {intervals.push(ms); await mock.wait(ms, signal);},
    fetch: async (input, init) => {
      const url = new URL(String(input));
      calls.push({url: url.href, init});
      assert.equal(init?.redirect, 'error');
      if (url.origin === 'https://github.com') {
        return Response.json(url.pathname.endsWith('/device/code') ? mock.oauthDevice : mock.token());
      }
      assert.equal(url.origin, 'https://api.github.com');
      assert.equal(new Headers(init?.headers).get('Authorization'), 'Bearer ' + fakeToken);
      return mock.api(url, init?.method ?? 'GET');
    },
  });
  t.after(() => {connector.close(); rmSync(root, {recursive: true, force: true});});
  const control = (input: unknown) => connector.control(input, 'user');
  const writes = () => calls.filter(call => call.url.startsWith('https://api.github.com') && call.init?.method !== 'GET');
  const revision = () => connector.view().account!.revision;
  async function connect() {
    await control({action: 'connect'});
    await until(() => connector.view().account?.login === 'connected-user' && connector.view().flow.phase === 'idle');
  }
  async function select() {
    await connect();
    await control({action: 'select', revision: revision(), repository: repo});
  }
  return {connector, control, revision, calls, writes, opened, intervals, mock, connect, select, store, storageFile};
}

test('official Client ID placeholder and empty override do not initiate authorization', async t => {
  assert.equal(githubOAuthClientId({}), '');
  assert.equal(githubOAuthClientId({KTEAM_GITHUB_OAUTH_CLIENT_ID: ''}), '');
  assert.equal(githubOAuthClientId({KTEAM_GITHUB_OAUTH_CLIENT_ID: 'fake-id'}), 'fake-id');
  const f = fixture(t, '');
  assert.equal(f.connector.view().configured, false);
  await assert.rejects(f.control({action: 'connect'}), /github_app_unconfigured/);
  await assert.rejects(f.connector.control({action: 'connect'}, 'agent'), /github_user_only/);
  assert.deepEqual(f.calls, []);
});

test('device flow requests repo, uses complete URL and polls at the official interval', async t => {
  const f = fixture(t);
  const responses = [{error: 'authorization_pending'}, {error: 'slow_down', interval: 12}, {access_token: fakeToken, scope: 'repo'}];
  f.mock.token = () => responses.shift()!;
  await f.connect();
  assert.deepEqual(f.opened, [device.verification_uri_complete]);
  assert.deepEqual(f.intervals, [5000, 5000, 12000]);
  assert.equal(GITHUB_OAUTH_SCOPE, 'repo');
  assert.deepEqual(Object.fromEntries(f.calls[0]!.init!.body as URLSearchParams), {client_id: 'fake-client', scope: 'repo'});
  assert.deepEqual(Object.fromEntries(f.calls[1]!.init!.body as URLSearchParams), {
    client_id: 'fake-client', device_code: device.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
  });
  assert.doesNotMatch(JSON.stringify(f.connector.view()), /private-test-token|private-device-code/);
  assert.equal(readFileSync(f.storageFile).includes(fakeToken), false);
});

test('cancellation, provider expiry, and local timeout discard pending credentials and permit retry', async t => {
  const f = fixture(t);
  f.mock.wait = async (_ms, signal) => {await delay(10000, undefined, {signal});};
  await f.control({action: 'connect'});
  await until(() => f.opened.length === 1);
  await assert.rejects(f.control({action: 'connect'}), /github_authorization_busy/);
  await f.control({action: 'cancel', operationId: f.connector.view().flow.operationId});
  assert.equal(f.connector.view().flow.phase, 'cancelled');
  assert.equal(f.store.load().account, undefined);
  assert.equal(f.calls.length, 1);

  f.mock.wait = async () => {};
  f.mock.token = () => ({error: 'expired_token'});
  await f.control({action: 'connect'});
  await until(() => f.connector.view().flow.phase === 'timed_out');
  assert.equal(f.store.load().account, undefined);

  f.mock.oauthDevice = {...device, expires_in: 1};
  f.mock.wait = async (_ms, signal) => {await delay(10000, undefined, {signal});};
  await f.control({action: 'connect'});
  await delay(1050);
  assert.equal(f.connector.view().flow.phase, 'timed_out');
  assert.equal(f.store.load().account, undefined);

  f.mock.wait = async () => {};
  f.mock.token = () => ({access_token: fakeToken, scope: 'repo'});
  await f.connect();
});

test('only the selected repository is read, including member grants and disconnect', async t => {
  const f = fixture(t);
  await f.connect();
  await assert.rejects(f.control({action: 'read', revision: f.revision(), kind: 'issues'}), /github_repository_required/);
  await f.control({action: 'select', revision: f.revision(), repository: repo});
  for (const kind of ['issues', 'pulls']) {
    const response = await f.control({action: 'read', revision: f.revision(), kind});
    assert.ok('result' in response && response.result);
    assert.match(response.result.text, /A change/);
  }
  const file = await f.control({action: 'contents', revision: f.revision(), path: 'file.txt', ref: 'main'});
  assert.ok('result' in file);
  assert.deepEqual(file.result?.file, {path: 'file.txt', ref: 'main', sha, content: 'hello'});
  await assert.rejects(f.control({action: 'contents', revision: f.revision(), path: '../file.txt'}), /github_invalid_input/);
  await assert.rejects(f.connector.readForMember('member', {kind: 'pulls', repository: repo}), /github_member_denied/);
  await f.control({action: 'grantMember', revision: f.revision(), memberId: 'member'});
  assert.match(await f.connector.readForMember('member', {kind: 'pulls', repository: repo}), /A change/);
  await assert.rejects(f.connector.readForMember('other', {kind: 'pulls', repository: repo}), /github_member_denied/);
  await assert.rejects(f.connector.readForMember('member', {kind: 'pulls', repository: 'other/project'}), /github_member_denied/);
  assert.equal(f.writes().length, 0);
  const revision = f.revision();
  await f.control({action: 'disconnect'});
  assert.equal(f.store.load().account, undefined);
  await assert.rejects(f.control({action: 'read', revision, kind: 'issues'}), /github_connection_changed/);
  await assert.rejects(f.connector.readForMember('member', {kind: 'pulls', repository: repo}), /github_member_denied/);
});

test('each supported write requires approval, sends reviewed content, and returns an idempotent receipt', async t => {
  const f = fixture(t);
  await f.select();
  const inputs = [
    {action: 'comment', kind: 'issues', number: 1, body: 'issue body\ncontinued'},
    {action: 'comment', kind: 'pulls', number: 1, body: 'PR body'},
    {action: 'replaceFile', path: 'file.txt', branch: 'main', sha, message: 'Update', content: 'hello & world'},
    {action: 'createPull', head: 'topic', base: 'main', title: 'Pull title', body: 'Pull body'},
  ].map(input => ({...input, revision: f.revision(), requestId: randomUUID()}));
  async function receiptStatus(input: unknown) {
    const outcome = await f.control(input);
    return 'receipt' in outcome ? outcome.receipt?.status : undefined;
  }
  for (const input of inputs) assert.equal(await receiptStatus(input), 'cancelled');
  assert.equal(f.writes().length, 0);
  assert.deepEqual(f.store.load().receipts, []);
  f.mock.approve = async () => true;
  for (const input of inputs) assert.equal(await receiptStatus(input), 'accepted');
  for (const input of inputs) assert.equal(await receiptStatus(input), 'accepted');
  assert.deepEqual(f.writes().map(call => [new URL(call.url).pathname, call.init?.method, JSON.parse(String(call.init?.body))]), [
    ['/repos/' + repo + '/issues/1/comments', 'POST', {body: 'issue body\ncontinued'}],
    ['/repos/' + repo + '/issues/1/comments', 'POST', {body: 'PR body'}],
    ['/repos/' + repo + '/contents/file.txt', 'PUT', {branch: 'main', sha, message: 'Update', content: Buffer.from('hello & world').toString('base64')}],
    ['/repos/' + repo + '/pulls', 'POST', {head: 'topic', base: 'main', title: 'Pull title', body: 'Pull body'}],
  ]);
});

test('disconnect invalidates a pending approval and an unknown write is never replayed', async t => {
  const f = fixture(t);
  await f.select();
  const input = {action: 'comment', kind: 'issues', number: 1, body: 'body', requestId: randomUUID(), revision: f.revision()};
  let approve!: (result: boolean) => void;
  f.mock.approve = () => new Promise(resolve => {approve = resolve;});
  const writing = f.control(input);
  await f.control({action: 'disconnect'});
  approve(true);
  await assert.rejects(writing, /github_connection_changed/);
  assert.equal(f.writes().length, 0);
  await f.select();
  f.mock.approve = async () => true;
  const api = f.mock.api;
  f.mock.api = (url, method) => method === 'POST' ? new Response(null, {status: 502}) : api(url, method);
  input.revision = f.revision();
  await assert.rejects(f.control(input), /github_write_unknown/);
  await assert.rejects(f.control(input), /github_write_unknown/);
  await assert.rejects(f.control({...input, requestId: randomUUID()}), /github_write_unknown/);
  assert.equal(f.writes().length, 1);
});

test('a GitHub 401 invalidates the token and the same device flow reconnects', async t => {
  const f = fixture(t);
  await f.select();
  const api = f.mock.api;
  f.mock.api = () => new Response(null, {status: 401});
  await assert.rejects(f.control({action: 'read', revision: f.revision(), kind: 'pulls'}), /github_needs_reconnect/);
  assert.equal(f.connector.view().account?.needsReconnect, true);
  assert.equal(f.store.load().account?.token, undefined);
  f.mock.api = api;
  await f.connect();
  assert.equal(f.connector.view().account?.repository, repo);
});

test('host member bridge claims only one read and drops revoked or cancelled results', async () => {
  const bridge = new GitHubMemberReads();
  const signal = new AbortController();
  const grant = {repository: repo, memberId: 'member', revision: randomUUID()};
  const guard = async () => {};
  assert.equal(bridge.tool('member', signal.signal, guard), undefined);
  bridge.exchange({grant});
  assert.equal(bridge.tool('other', signal.signal, guard), undefined);
  const tool = bridge.tool('member', signal.signal, guard)!;
  const result = tool.execute({kind: 'pulls'});
  await Promise.resolve();
  const request = bridge.exchange({grant}).request!;
  assert.deepEqual(request.query, {kind: 'pulls', repository: repo});
  assert.equal(bridge.exchange({grant}).request, undefined);
  bridge.exchange({grant, completed: {id: request.id, text: 'pull'}});
  assert.deepEqual(JSON.parse(await result), {repository: repo, text: 'pull'});
  const revoked = tool.execute({kind: 'issues'});
  await Promise.resolve();
  bridge.exchange({grant: null});
  await assert.rejects(revoked, /github_member_read_unavailable/);
  await assert.rejects(tool.execute({kind: 'issues'}), /github_member_denied/);
  bridge.exchange({grant});
  const cancelled = bridge.tool('member', signal.signal, guard)!.execute({kind: 'issues'});
  await Promise.resolve();
  signal.abort();
  await assert.rejects(cancelled, /github_member_read_unavailable/);
  assert.equal(bridge.exchange({grant}).request, undefined);
  bridge.close();
});

test('disconnect stops device authorization while waiting to poll', async t => {
  const f = fixture(t);
  f.mock.wait = async (_ms, signal) => {await delay(10000, undefined, {signal});};
  await f.control({action: 'connect'});
  await until(() => f.opened.length === 1);
  await f.control({action: 'disconnect'});
  assert.equal(f.connector.view().flow.phase, 'idle');
  assert.equal(f.store.load().account, undefined);
  assert.equal(f.calls.length, 1);
  f.mock.wait = async () => {};
  await f.connect();
});

test('member CI observation is bound to the authorized repository and a stable default-branch commit', async t => {
  const f = fixture(t);
  await f.select();
  await f.control({action: 'grantMember', revision: f.revision(), memberId: 'fixture-member'});
  const original = f.mock.api;
  let reads = 0;
  let moving = false;
  let total = 1;
  let status = 'completed';
  let conclusion: string | null = 'success';
  f.mock.api = (url, method) => {
    assert.equal(method, 'GET');
    if (url.pathname === '/repos/' + repo) return Response.json({full_name: repo, id: 71, default_branch: 'releases/main'});
    if (url.pathname.endsWith('/git/ref/heads/releases/main')) {
      return Response.json({ref: 'refs/heads/releases/main', object: {
        type: 'commit', sha: moving && ++reads === 2 ? '2'.repeat(40) : sha,
      }});
    }
    if (url.pathname.endsWith('/commits/' + sha + '/check-runs')) {
      assert.equal(url.searchParams.get('filter'), 'latest');
      return Response.json({total_count: total, check_runs: total ? [{head_sha: sha, status, conclusion}] : []});
    }
    return original(url, method);
  };
  const query = {kind: 'default-branch-checks', repository: repo};
  const read = async () => JSON.parse(await f.connector.readForMember('fixture-member', query));
  await assert.rejects(f.connector.readForMember('other-member', query), /github_member_denied/);
  await assert.rejects(f.connector.readForMember('fixture-member', {...query, ref: 'other'}), /github_invalid_input/);
  assert.deepEqual(await read(), {
    kind: query.kind, branch: 'releases/main', sha, totalChecks: 1, coverage: 'complete', allSuccessful: true,
  });
  status = 'in_progress';
  conclusion = null;
  assert.equal((await read()).allSuccessful, false);
  status = 'completed';
  conclusion = 'failure';
  assert.equal((await read()).allSuccessful, false);
  conclusion = 'success';
  total = 101;
  assert.equal((await read()).coverage, 'partial');
  assert.equal((await read()).allSuccessful, false);
  total = 0;
  assert.equal((await read()).allSuccessful, false);
  moving = true;
  await assert.rejects(read(), /github_branch_changed/);
});
