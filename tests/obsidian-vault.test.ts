import assert from 'node:assert/strict';
import {existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setImmediate} from 'node:timers/promises';
import {test, type TestContext} from 'node:test';
import {ObsidianVault, type VaultControl, type VaultGrant, type VaultReview} from '../src/service/obsidian-vault.js';
import {ObsidianMemberReads} from '../src/service/obsidian-member-reads.js';

function fixture(t: TestContext) {
  const base = mkdtempSync(join(tmpdir(), 'kteam-obsidian-'));
  t.after(() => rmSync(base, {recursive: true, force: true}));
  const root = join(base, 'vault');
  const outside = join(base, 'vault-other');
  mkdirSync(join(root, 'notes'), {recursive: true});
  mkdirSync(outside);
  const path = 'notes/inside.md';
  writeFileSync(join(root, path), '# 原文');
  writeFileSync(join(outside, 'outside.md'), 'private');
  writeFileSync(join(root, 'notes', 'other.md'), '# 另一篇');
  writeFileSync(join(root, 'notes', 'hidden.txt'), 'excluded');
  let saved: VaultGrant | undefined;
  let approve = async (_review: VaultReview, _signal: AbortSignal) => false;
  let selected: string | undefined = root;
  const deps = {
    load: () => saved,
    save: (value: VaultGrant | undefined) => {saved = value;},
    choose: async () => selected,
    approve: (review: VaultReview, signal: AbortSignal) => approve(review, signal),
  };
  const vault = new ObsidianVault(deps);
  const request = (input: VaultControl, source = 'user') => vault.control(input, source);
  return {root, outside, path, request, vault, reload: () => new ObsidianVault(deps),
    choose: (value?: string) => {selected = value;}, approve: (fn: typeof approve) => {approve = fn;}};
}

test('directory selection persists the grant and lists and reads only Markdown inside it', async t => {
  const f = fixture(t);
  await assert.rejects(f.request({action: 'read', revision: null, path: f.path}), /obsidian_denied/);
  await assert.rejects(f.request({action: 'write', revision: null, path: f.path, text: 'bad', expectedVersion: null}), /obsidian_denied/);
  await assert.rejects(f.request({action: 'connect', revision: null}, 'member'), /obsidian_denied/);
  f.choose();
  await f.request({action: 'connect', revision: null});
  assert.equal(f.vault.view().root, null);
  f.choose(f.root);
  await f.request({action: 'connect', revision: null});
  const {revision, root} = f.reload().view();
  assert.equal(root, realpathSync.native(f.root));
  assert.deepEqual(await f.request({action: 'list', revision}), {
    ok: true, notes: [f.path, 'notes/other.md'], truncated: false,
  });
  const result = await f.reload().control({action: 'read', revision, path: f.path}, 'user');
  assert.ok('text' in result && result.text === '# 原文');
  await assert.rejects(f.request({action: 'disconnect', revision}, 'member'), /obsidian_denied/);
  await f.request({action: 'disconnect', revision});
  assert.equal(f.reload().view().root, null);
  await assert.rejects(f.request({action: 'read', revision, path: f.path}), /obsidian_vault_changed/);
  await assert.rejects(f.request({action: 'write', revision: null, path: f.path, text: 'bad', expectedVersion: null}), /obsidian_denied/);
});

test('relative traversal, external absolute paths and symlink escape are refused', async t => {
  const f = fixture(t);
  symlinkSync(f.outside, join(f.root, 'escape'), process.platform === 'win32' ? 'junction' : 'dir');
  if (process.platform !== 'win32') symlinkSync(join(f.outside, 'outside.md'), join(f.root, 'alias.md'));
  await f.request({action: 'connect', revision: null});
  const {revision} = f.vault.view();
  const paths = ['../vault-other/outside.md', 'notes/../inside.md', join(f.outside, 'outside.md'),
    'C:/private/outside.md', 'notes\\inside.md', 'escape/outside.md', 'escape/new.md'];
  if (process.platform !== 'win32') paths.push('alias.md');
  for (const path of paths) {
    await assert.rejects(f.request({action: 'read', revision, path}), /obsidian_invalid/);
    await assert.rejects(f.request({action: 'write', revision, path, text: 'bad', expectedVersion: null}), /obsidian_invalid/);
  }
  assert.deepEqual(await f.request({action: 'list', revision}), {
    ok: true, notes: [f.path, 'notes/other.md'], truncated: false,
  });
  assert.equal(readFileSync(join(f.outside, 'outside.md'), 'utf8'), 'private');
  assert.equal(existsSync(join(f.outside, 'new.md')), false);
});

test('each write reviews the exact target and body, with version checks before and after approval', async t => {
  const f = fixture(t);
  await f.request({action: 'connect', revision: null});
  const {revision, root} = f.vault.view();
  const prior = await f.request({action: 'read', revision, path: f.path});
  assert.ok('version' in prior);
  const text = '# 完整正文\n\n<原始 Markdown>\n' + '多行\n'.repeat(500);
  const write = {action: 'write' as const, revision, path: f.path, text, expectedVersion: prior.version};
  f.approve(async review => {
    assert.deepEqual(review, {target: join(root!, f.path), text, overwrite: true});
    return false;
  });
  assert.deepEqual(await f.request(write), {ok: true, written: false});
  assert.equal(readFileSync(join(f.root, f.path), 'utf8'), '# 原文');
  f.approve(async () => {
    writeFileSync(join(f.root, f.path), 'external edit');
    return true;
  });
  await assert.rejects(f.request(write), /obsidian_note_changed/);
  assert.equal(readFileSync(join(f.root, f.path), 'utf8'), 'external edit');
  const updated = await f.request({action: 'read', revision, path: f.path});
  assert.ok('version' in updated);
  f.approve(async () => true);
  assert.deepEqual(await f.request({...write, expectedVersion: updated.version}), {ok: true, written: true});
  assert.equal(readFileSync(join(f.root, f.path), 'utf8'), text);
  await assert.rejects(f.request({...write, expectedVersion: updated.version}), /obsidian_note_changed/);
  const create = {...write, path: 'new.md', expectedVersion: null};
  f.approve(async () => false);
  assert.deepEqual(await f.request(create), {ok: true, written: false});
  assert.equal(existsSync(join(f.root, 'new.md')), false);
  f.approve(async review => {
    assert.equal(review.overwrite, false);
    return true;
  });
  assert.deepEqual(await f.request(create), {ok: true, written: true});
  assert.equal(readFileSync(join(f.root, 'new.md'), 'utf8'), text);
  await assert.rejects(f.request(create), /obsidian_note_changed/);
});

test('one pending write, revocation during approval, and explicit reconnect', async t => {
  const f = fixture(t);
  await f.request({action: 'connect', revision: null});
  const {revision} = f.vault.view();
  let resolve!: (approved: boolean) => void;
  let signal!: AbortSignal;
  f.approve(async (_review, value) => {signal = value; return new Promise(done => {resolve = done;});});
  const write = {action: 'write' as const, revision, path: 'new.md', text: 'draft', expectedVersion: null};
  const pending = f.request(write);
  await assert.rejects(f.request(write), /obsidian_busy/);
  await f.request({action: 'disconnect', revision});
  assert.equal(signal.aborted, true);
  await f.request({action: 'connect', revision: null});
  resolve(true);
  assert.deepEqual(await pending, {ok: true, written: false});
  assert.equal(existsSync(join(f.root, 'new.md')), false);
  f.approve(async () => true);
  assert.deepEqual(await f.request({...write, revision: f.vault.view().revision}), {ok: true, written: true});
});

test('the host claims one read for the exact member, private conversation and note', async t => {
  const f = fixture(t);
  const host = new ObsidianMemberReads();
  t.after(() => host.close());
  await f.request({action: 'connect', revision: null});
  const member = {botId: 'member', roomId: 'private', path: f.path};
  await f.request({action: 'member', revision: f.vault.view().revision, member});
  const grant = f.vault.memberGrant()!;
  assert.throws(() => f.vault.readForMember({...grant, path: 'notes/other.md'}), /obsidian_denied/);
  assert.throws(() => f.vault.readForMember({...grant, roomId: 'other'}), /obsidian_denied/);
  host.exchange({grant});
  const controller = new AbortController();
  const guard = async () => {};
  assert.equal(host.tool('other', member.roomId, controller.signal, guard), undefined);
  assert.equal(host.tool(member.botId, 'other', controller.signal, guard), undefined);
  const tool = host.tool(member.botId, member.roomId, controller.signal, guard)!;
  const reading = tool.execute();
  await setImmediate();
  const request = host.exchange({grant}).request!;
  assert.deepEqual(host.exchange({grant}), {});
  host.exchange({grant, completed: {id: request.id, text: f.vault.readForMember(request.grant)}});
  assert.deepEqual(JSON.parse(await reading), {path: f.path, text: '# 原文'});

  const pending = tool.execute();
  const rejected = assert.rejects(pending, /obsidian_read_unavailable/);
  await setImmediate();
  const revoked = host.exchange({grant}).request!;
  await f.request({action: 'disconnect', revision: f.vault.view().revision});
  assert.throws(() => f.vault.readForMember(revoked.grant), /obsidian_denied/);
  host.exchange({grant: null, completed: {id: revoked.id, text: 'stale response'}});
  await rejected;
  await assert.rejects(tool.execute(), /obsidian_denied/);
});
