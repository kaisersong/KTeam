import {createHash, randomUUID} from 'node:crypto';
import {setTimeout as wait} from 'node:timers/promises';
import {z} from 'zod';
import {KTeamError} from '../../errors.js';
import {githubCommand, memberQuery, repository, type GitHubReadResult, type GitHubView, type GitHubWrite, type GitHubWriteReceipt} from './contract.js';
import {GITHUB_OAUTH_SCOPE} from './official-app.js';
import type {GitHubAccount, GitHubStore} from './store.js';

const deviceResponse = z.object({
  device_code: z.string().min(1), user_code: z.string().regex(/^[A-Z0-9-]{1,32}$/i),
  verification_uri: z.string(), verification_uri_complete: z.string().optional(),
  interval: z.number().int().positive().max(900), expires_in: z.number().int().positive().max(900),
});
const tokenResponse = z.object({
  access_token: z.string().min(1).max(4096), scope: z.string(), expires_in: z.number().int().positive().optional(),
});
const identity = z.object({id: z.number().int().positive(), login: z.string().min(1)});
const repoIdentity = z.object({id: z.number().int().positive(), full_name: repository});
const defaultBranch = repoIdentity.extend({
  default_branch: z.string().min(1).max(255).refine(branch =>
    !/[\\\x00-\x20\x7f]/.test(branch) && branch.split('/').every(part => part && part !== '.' && part !== '..')),
});
const commitSha = z.string().regex(/^[0-9a-f]{40}$/);
const refHead = z.object({ref: z.string(), object: z.object({type: z.literal('commit'), sha: commitSha})});
const checkPage = z.object({
  total_count: z.number().int().nonnegative(),
  check_runs: z.array(z.object({
    head_sha: commitSha, status: z.string(), conclusion: z.string().nullable(),
  })).max(100),
});
const issue = z.object({
  number: z.number().int().positive(), title: z.string(), state: z.string(),
  body: z.string().nullable().optional(), user: z.object({login: z.string()}).nullable().optional(),
  pull_request: z.unknown().optional(),
});
const file = z.object({type: z.literal('file'), path: z.string(), sha: z.string().regex(/^[0-9a-f]{40}$/), encoding: z.literal('base64'), content: z.string()});
const directory = z.array(z.object({path: z.string(), type: z.string()}));
const apiOrigin = 'https://api.github.com';
const oauthOrigin = 'https://github.com';
const encodePath = (path: string) => path.split('/').map(encodeURIComponent).join('/');
const repoPath = (repo: string) => '/repos/' + encodePath(repo);
const fail = (code: string): never => {throw new KTeamError('github_' + code);};

interface Approval {
  login: string;
  repository: string;
  target: string;
  content: string;
}
interface Dependencies {
  store: GitHubStore;
  clientId: string;
  openExternal: (url: string) => Promise<void>;
  approve: (review: Approval, signal: AbortSignal) => Promise<boolean>;
  fetch?: typeof fetch;
  wait?: (ms: number, signal: AbortSignal) => Promise<void>;
}

export class GitHubConnector {
  private flow: GitHubView['flow'] = {phase: 'idle'};
  private authorization?: AbortController;
  private authority = new AbortController();
  private writing = false;

  constructor(private readonly deps: Dependencies) {}

  view(): GitHubView {
    const account = this.deps.store.load().account;
    return {
      configured: Boolean(this.deps.clientId), flow: {...this.flow},
      account: account && {
        login: account.login, revision: account.revision, repository: account.repo?.name, memberId: account.memberId,
        needsReconnect: !account.token || Boolean(account.expiresAt && account.expiresAt <= Date.now()),
      },
    };
  }

  async control(raw: unknown, source: string) {
    if (source !== 'user') fail('user_only');
    const parsed = githubCommand.safeParse(raw);
    if (!parsed.success) return fail('invalid_input');
    const command = parsed.data;
    switch (command.action) {
      case 'connect':
        this.connect();
        break;
      case 'cancel':
        this.cancel(command.operationId);
        break;
      case 'disconnect': {
        this.cancel();
        this.invalidate();
        const state = this.deps.store.load();
        if (state.account) this.deps.store.save({...state, account: undefined});
        this.flow = {phase: 'idle'};
        break;
      }
      case 'grantMember': {
        const account = this.current(command.revision);
        if (!account.repo) return fail('repository_required');
        this.deps.store.save({...this.deps.store.load(), account: {
          ...account, memberId: command.memberId ?? undefined, revision: randomUUID(),
        }});
        this.invalidate();
        break;
      }
      case 'select':
        await this.select(command.revision, command.repository);
        break;
      case 'read':
        return {result: await this.readIssues(command.revision, command.kind, command.number)};
      case 'contents':
        return {result: await this.readContents(command.revision, command.path, command.ref)};
      default:
        return {receipt: await this.write(command)};
    }
    return this.view();
  }

  async readForMember(memberId: string, raw: unknown) {
    const query = memberQuery.safeParse(raw);
    if (!query.success) return fail('invalid_input');
    const account = this.view().account;
    if (!account || account.needsReconnect || account.memberId !== memberId ||
      account.repository !== query.data.repository) return fail('member_denied');
    const input = query.data;
    const {text} = input.kind === 'default-branch-checks'
      ? await this.readDefaultBranchChecks(account.revision)
      : input.kind === 'contents'
        ? await this.readContents(account.revision, input.path, input.ref)
        : await this.readIssues(account.revision, input.kind, input.number);
    this.current(account.revision);
    return text.length > 24000 ? text.slice(0, 24000) + '\n（结果已截断）' : text;
  }

  cancel(operationId?: string): void {
    if (!this.authorization || (operationId && operationId !== this.flow.operationId)) return;
    this.authorization.abort();
    this.authorization = undefined;
    this.flow = {phase: 'cancelled'};
  }

  close(): void {
    this.cancel();
    this.invalidate();
  }

  private invalidate(): void {
    this.authority.abort();
    this.authority = new AbortController();
  }

  private connect(): void {
    if (!this.deps.clientId) fail('app_unconfigured');
    if (this.authorization) fail('authorization_busy');
    this.deps.store.requireEncryption();
    const account = this.view().account;
    if (account && !account.needsReconnect) fail('already_connected');
    const controller = new AbortController();
    const operationId = randomUUID();
    this.authorization = controller;
    this.flow = {phase: 'waiting', operationId};
    void this.authorize(controller, operationId);
  }

  private async authorize(controller: AbortController, operationId: string): Promise<void> {
    let expiry: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    const signal = controller.signal;
    const client_id = this.deps.clientId;
    try {
      const data = deviceResponse.parse(await this.oauth('/login/device/code', {client_id, scope: GITHUB_OAUTH_SCOPE}, signal));
      signal.throwIfAborted();
      expiry = setTimeout(() => {
        timedOut = true;
        controller.abort();
        if (this.authorization === controller) {
          this.authorization = undefined;
          this.flow = {phase: 'timed_out'};
        }
      }, data.expires_in * 1000);
      const url = new URL(data.verification_uri_complete ?? data.verification_uri);
      if (url.origin !== oauthOrigin || url.username || url.password || url.pathname !== '/login/device') {
        fail('authorization_failed');
      }
      this.flow = {phase: 'waiting', operationId, userCode: data.user_code};
      await this.deps.openExternal(url.href);
      let interval = data.interval;
      for (;;) {
        signal.throwIfAborted();
        if (this.deps.wait) await this.deps.wait(interval * 1000, signal);
        else await wait(interval * 1000, undefined, {signal});
        signal.throwIfAborted();
        const token = await this.oauth('/login/oauth/access_token', {
          client_id, device_code: data.device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
        }, signal);
        signal.throwIfAborted();
        if (token.error === 'authorization_pending') continue;
        if (token.error === 'slow_down') {
          interval = Math.max(interval + 5, Number.isSafeInteger(token.interval) ? token.interval as number : 0);
          continue;
        }
        if (token.error === 'expired_token' || token.error === 'token_expired') {
          this.flow = {phase: 'timed_out'};
          return;
        }
        if (token.error === 'access_denied') {
          this.flow = {phase: 'cancelled'};
          return;
        }
        const grant = tokenResponse.parse(token);
        if (!grant.scope.split(/[ ,]+/).includes(GITHUB_OAUTH_SCOPE)) fail('scope_missing');
        const user = identity.parse(await this.api('/user', grant.access_token, signal));
        signal.throwIfAborted();
        const state = this.deps.store.load();
        this.deps.store.save({...state, account: {
          login: user.login, userId: user.id, revision: randomUUID(), token: grant.access_token,
          expiresAt: grant.expires_in && Date.now() + grant.expires_in * 1000,
          repo: state.account?.userId === user.id ? state.account.repo : undefined,
          memberId: state.account?.userId === user.id ? state.account.memberId : undefined,
        }});
        this.invalidate();
        this.flow = {phase: 'idle'};
        return;
      }
    } catch (error) {
      if (this.authorization === controller && !timedOut && !signal.aborted) {
        this.flow = {phase: 'failed', error: error instanceof KTeamError ? error.code : 'github_authorization_failed'};
      }
    } finally {
      clearTimeout(expiry);
      if (this.authorization === controller) this.authorization = undefined;
    }
  }

  private async request(url: string, init: RequestInit, signal: AbortSignal) {
    signal.throwIfAborted();
    return (this.deps.fetch ?? fetch)(url, {
      ...init, redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(15000)]),
    });
  }

  private async oauth(path: string, params: Record<string, string>, signal: AbortSignal): Promise<Record<string, unknown>> {
    const response = await this.request(oauthOrigin + path, {
      method: 'POST', headers: {Accept: 'application/json'}, body: new URLSearchParams(params),
    }, signal);
    if (!response.ok) fail('authorization_failed');
    return z.record(z.string(), z.unknown()).parse(await response.json());
  }

  private async api(path: string, token: string, signal: AbortSignal, options?: {method: string; body: object}) {
    const response = await this.request(apiOrigin + path, {
      method: options?.method ?? 'GET',
      headers: {
        Authorization: 'Bearer ' + token, Accept: 'application/vnd.github+json',
        'Content-Type': 'application/json', 'X-GitHub-Api-Version': '2022-11-28',
      },
      body: options && JSON.stringify(options.body),
    }, signal);
    if (response.status === 401) fail('needs_reconnect');
    if (!response.ok) {
      if (response.status >= 500 || response.status === 408) fail('api_unavailable');
      fail(response.status === 404 ? 'not_found' : 'api_rejected');
    }
    return response.json() as Promise<unknown>;
  }

  private current(revision: string) {
    const account = this.deps.store.load().account;
    if (!account || account.revision !== revision) return fail('connection_changed');
    if (!account.token || (account.expiresAt && account.expiresAt <= Date.now())) return fail('needs_reconnect');
    return {...account, token: account.token};
  }

  private async accountApi(account: GitHubAccount & {token: string}, path: string, signal: AbortSignal, options?: {method: string; body: object}) {
    try {
      const value = await this.api(path, account.token, signal, options);
      signal.throwIfAborted();
      return value;
    } catch (error) {
      if (signal.aborted) return fail('connection_changed');
      if (error instanceof KTeamError && error.code === 'github_needs_reconnect') {
        const state = this.deps.store.load();
        if (state.account?.revision === account.revision) {
          this.invalidate();
          this.deps.store.save({...state, account: {...account, token: undefined, revision: randomUUID()}});
        }
      }
      if (error instanceof KTeamError) throw error;
      return fail('api_unavailable');
    }
  }

  private async select(revision: string, name: string) {
    const account = this.current(revision);
    const signal = this.authority.signal;
    const repo = repoIdentity.parse(await this.accountApi(account, repoPath(name), signal));
    this.current(revision);
    if (repo.full_name.toLowerCase() !== name.toLowerCase()) return fail('repository_changed');
    const state = this.deps.store.load();
    this.deps.store.save({...state, account: {...account, repo: {id: repo.id, name: repo.full_name}, memberId: account.repo?.id === repo.id ? account.memberId : undefined, revision: randomUUID()}});
    this.invalidate();
  }

  private async verifyRepo(account: GitHubAccount & {token: string}, signal: AbortSignal) {
    if (!account.repo) return fail('repository_required');
    const path = repoPath(account.repo.name);
    const actual = repoIdentity.parse(await this.accountApi(account, path, signal));
    if (actual.id !== account.repo.id || actual.full_name !== account.repo.name) return fail('repository_changed');
    return path;
  }

  private async read(revision: string, endpoint: string) {
    const account = this.current(revision);
    const signal = this.authority.signal;
    const path = await this.verifyRepo(account, signal);
    return this.accountApi(account, path + endpoint, signal);
  }

  private async readDefaultBranchChecks(revision: string): Promise<GitHubReadResult> {
    const account = this.current(revision);
    const repo = account.repo;
    if (!repo) return fail('repository_required');
    const signal = this.authority.signal;
    const path = repoPath(repo.name);
    const metadata = async () => {
      const actual = defaultBranch.parse(await this.accountApi(account, path, signal));
      if (actual.id !== repo.id || actual.full_name !== repo.name) return fail('repository_changed');
      return actual.default_branch;
    };
    const branch = await metadata();
    const ref = 'refs/heads/' + branch;
    const head = async () => {
      const actual = refHead.parse(await this.accountApi(account, path + '/git/ref/heads/' + encodePath(branch), signal));
      if (actual.ref !== ref) return fail('branch_changed');
      return actual.object.sha;
    };
    const sha = await head();
    const checks = checkPage.parse(await this.accountApi(
      account, path + '/commits/' + sha + '/check-runs?filter=latest&per_page=100', signal,
    ));
    if (checks.check_runs.some(check => check.head_sha !== sha)) return fail('branch_changed');
    if (await metadata() !== branch || await head() !== sha) return fail('branch_changed');
    const complete = checks.total_count === checks.check_runs.length;
    const allSuccessful = complete && checks.total_count > 0 && checks.check_runs.every(
      check => check.status === 'completed' && check.conclusion === 'success',
    );
    return {text: JSON.stringify({
      kind: 'default-branch-checks', branch, sha, totalChecks: checks.total_count,
      coverage: complete ? 'complete' : 'partial', allSuccessful,
    })};
  }

  private async readIssues(revision: string, kind: 'issues' | 'pulls', number?: number): Promise<GitHubReadResult> {
    const value = await this.read(revision, '/' + kind + (number ? '/' + number : '?per_page=30'));
    const rows = number ? [issue.parse(value)] : z.array(issue).parse(value);
    const text = rows.filter(row => kind !== 'issues' || !row.pull_request).map(row =>
      `#${row.number} ${row.title} · ${row.state}${row.user ? ' · @' + row.user.login : ''}` +
      (number && row.body ? '\n\n' + row.body : ''),
    ).join('\n');
    return {text};
  }

  private async readContents(revision: string, path: string, ref?: string): Promise<GitHubReadResult> {
    const value = await this.read(revision, '/contents' + (path ? '/' + encodePath(path) : '') +
      (ref ? '?ref=' + encodeURIComponent(ref) : ''));
    if (Array.isArray(value)) {
      return {text: directory.parse(value).map(entry => entry.type + '  ' + entry.path).join('\n')};
    }
    const entry = file.safeParse(value);
    if (!entry.success || entry.data.path !== path) return fail('unsupported_file');
    const bytes = Buffer.from(entry.data.content, 'base64');
    if (bytes.length > 256 * 1024) return fail('unsupported_file');
    let content: string;
    try {
      content = new TextDecoder('utf-8', {fatal: true, ignoreBOM: true}).decode(bytes);
    } catch {
      return fail('unsupported_file');
    }
    if (content.includes('\0')) return fail('unsupported_file');
    return {text: content, file: ref ? {path, ref, sha: entry.data.sha, content} : undefined};
  }

  private async write(command: GitHubWrite): Promise<GitHubWriteReceipt> {
    if (this.writing) return fail('write_busy');
    const account = this.current(command.revision);
    if (!account.repo) return fail('repository_required');
    const signal = this.authority.signal;
    const {requestId, revision, ...payload} = command;
    const hash = createHash('sha256').update(JSON.stringify([account.userId, account.repo.id, payload])).digest('hex');
    const previous = this.deps.store.load().receipts.find(receipt => receipt.requestId === requestId);
    if (previous) {
      if (previous.hash !== hash) return fail('write_conflict');
      if (previous.status === 'accepted') return {status: previous.status, reference: previous.reference};
      return fail(previous.status === 'rejected' ? 'write_rejected' : 'write_unknown');
    }
    if (this.deps.store.load().receipts.some(receipt => receipt.hash === hash &&
      ['pending', 'unknown'].includes(receipt.status))) return fail('write_unknown');

    this.writing = true;
    try {
      const review = this.prepareWrite(command);
      if (!await this.deps.approve({
        login: account.login, repository: account.repo.name, target: review.target, content: review.content,
      }, signal)) return {status: 'cancelled' as const};
      this.current(revision);
      const path = await this.verifyRepo(account, signal);
      if (command.action === 'comment') {
        const object = issue.parse(await this.accountApi(account, path + '/' + command.kind + '/' + command.number, signal));
        if (object.number !== command.number || (command.kind === 'issues' && object.pull_request)) return fail('object_changed');
      }
      this.current(revision);
      signal.throwIfAborted();
      const state = this.deps.store.load();
      if (state.receipts.length >= 1000) return fail('receipt_limit');
      this.deps.store.save({...state, receipts: [...state.receipts, {requestId, hash, status: 'pending'}]});
      let reference: string;
      try {
        const result = await this.accountApi(account, path + review.endpoint, signal, review);
        switch (command.action) {
          case 'comment':
            reference = '评论 ID ' + z.object({id: z.number().int().positive()}).parse(result).id;
            break;
          case 'replaceFile':
            reference = '提交 ' + z.object({commit: z.object({sha: z.string().regex(/^[0-9a-f]{40}$/)})}).parse(result).commit.sha;
            break;
          case 'createPull':
            reference = 'PR #' + z.object({number: z.number().int().positive()}).parse(result).number;
            break;
        }
      } catch (error) {
        const rejected = error instanceof KTeamError && ['github_api_rejected', 'github_not_found', 'github_needs_reconnect'].includes(error.code);
        this.finish(requestId, rejected ? 'rejected' : 'unknown');
        if (rejected) throw error;
        return fail('write_unknown');
      }
      this.finish(requestId, 'accepted', reference);
      return {status: 'accepted', reference};
    } finally {
      this.writing = false;
    }
  }

  private finish(requestId: string, status: 'accepted' | 'unknown' | 'rejected', reference?: string) {
    try {
      const state = this.deps.store.load();
      this.deps.store.save({...state, receipts: state.receipts.map(receipt =>
        receipt.requestId === requestId ? {...receipt, status, reference} : receipt,
      )});
    } catch {
      fail('write_unknown');
    }
  }

  private prepareWrite(command: GitHubWrite) {
    switch (command.action) {
      case 'comment':
        return {
          target: `${command.kind === 'issues' ? 'Issue' : 'PR'} #${command.number} · 发表评论`,
          content: command.body, endpoint: '/issues/' + command.number + '/comments',
          method: 'POST', body: {body: command.body},
        };
      case 'replaceFile':
        return {
          target: `分支 ${command.branch} · 替换 ${command.path}\n原文件 SHA ${command.sha}`,
          content: `提交说明\n${command.message}\n\n完整替换内容\n${command.content}`,
          endpoint: '/contents/' + encodePath(command.path), method: 'PUT',
          body: {branch: command.branch, sha: command.sha, message: command.message, content: Buffer.from(command.content).toString('base64')},
        };
      case 'createPull':
        // Same-repository branches only. A fork head would authorize another repository.
        if (command.head.includes(':') || command.base.includes(':')) return fail('invalid_input');
        return {
          target: `创建 PR · ${command.head} → ${command.base}`,
          content: `标题\n${command.title}\n\n正文\n${command.body}`, endpoint: '/pulls', method: 'POST',
          body: {head: command.head, base: command.base, title: command.title, body: command.body},
        };
    }
  }
}
