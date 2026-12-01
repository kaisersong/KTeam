import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {setImmediate} from 'node:timers/promises';
import {test} from 'node:test';
import {MacPersonalConnector, type NativeCall} from '../src/service/mac-personal-connector.js';
import {MacPersonalMember} from '../src/service/mac-personal-member.js';
import {macPersonalSupported, type Capability, type Command, type Grant, type Review} from '../src/service/mac-personal-contract.js';

const scope = {botId: 'member', roomId: 'private'};
const start = '2026-12-01T01:00:00Z';
const end = '2026-12-01T02:00:00Z';
const eventContent = {kind: 'event' as const, title: '评审', notes: '完整备注', location: '', start, end};
const eventWithPlace = {...eventContent, location: '苹果园区，库比蒂诺'};

function fixture() {
  let saved: Grant | undefined;
  const permissions: Record<Capability, 'granted' | 'denied' | 'undetermined'> = {
    event: 'undetermined', reminder: 'undetermined', location: 'undetermined',
  };
  const calls: {operation: string; capability: Capability; command?: Command}[] = [];
  let approve = async (_review: Review, _signal: AbortSignal) => false;
  const items = {
    events: [{id: 'evt-1', title: '已有会议', start, end, calendar: '工作'}],
    reminders: [{id: 'rem-1', title: '已有提醒', due: end, calendar: '提醒事项'}],
    places: [{name: '苹果园区', address: '苹果园区，库比蒂诺'}],
  };
  const writes: object[] = [];
  const native: NativeCall = async (operation, input, signal) => {
    signal?.throwIfAborted();
    calls.push({operation, capability: input.capability, command: input.command});
    if (operation === 'status') return permissions[input.capability];
    if (operation === 'request') return permissions[input.capability];
    if (permissions[input.capability] !== 'granted') {
      const error = Object.assign(new Error('mac_personal_denied'), {code: 'mac_personal_denied'});
      throw error;
    }
    const command = input.command;
    if (operation === 'run' && command?.action === 'events') return {items: items.events, hasMore: false};
    if (operation === 'run' && command?.action === 'reminders') return {items: items.reminders, hasMore: false};
    if (operation === 'run' && command?.action === 'read') {
      const list = command.kind === 'event' ? items.events : items.reminders;
      const found = list.find(row => row.id === command.id);
      if (!found) throw Object.assign(new Error('mac_personal_missing'), {code: 'mac_personal_missing'});
      return {...found, notes: '正文', location: '', version: 'a'.repeat(64)};
    }
    if (operation === 'run' && command?.action === 'places') return items.places;
    if ((operation === 'prepare' || operation === 'commit') && command?.action === 'write') {
      const target = {
        calendar: '工作', calendarId: 'cal-1',
        id: command.id ?? null, version: command.expectedVersion ?? null,
      };
      if (operation === 'prepare') return target;
      writes.push({target, content: command.content});
      return {id: command.id ?? 'evt-new', version: 'b'.repeat(64)};
    }
    throw Object.assign(new Error('mac_personal_invalid'), {code: 'mac_personal_invalid'});
  };
  const connector = new MacPersonalConnector({
    platform: 'darwin', arch: 'arm64', native,
    load: () => saved, save: value => {saved = value;},
    approve: (review, signal) => approve(review, signal),
  });
  return {
    connector, permissions, calls, writes,
    approve: (fn: typeof approve) => {approve = fn;},
    request: (input: unknown, source: 'user' | 'agent' = 'user') => connector.control(input, source),
  };
}

test('macPersonalSupported is limited to Apple silicon Macs', () => {
  assert.equal(macPersonalSupported('darwin', 'arm64'), true);
  assert.equal(macPersonalSupported('darwin', 'x64'), false);
  assert.equal(macPersonalSupported('win32', 'x64'), false);
  assert.equal(macPersonalSupported('linux', 'arm64'), false);
});

test('unsupported platforms are refused and never call the native bridge', async () => {
  const calls: string[] = [];
  const connector = new MacPersonalConnector({
    platform: 'linux', arch: 'x64',
    native: async operation => {calls.push(operation); return 'granted';},
    load: () => undefined, save() {}, approve: async () => false,
  });
  assert.deepEqual(await connector.view(), {supported: false, grant: null, permissions: {}});
  await assert.rejects(connector.control({action: 'request', capability: 'event', revision: null}, 'user'), /mac_personal_unsupported/);
  assert.deepEqual(calls, []);
});

test('denied system permission is explained and can be requested again', async () => {
  const f = fixture();
  f.permissions.event = 'denied';
  await assert.rejects(f.request({action: 'request', capability: 'event', revision: null}), /mac_personal_denied/);
  assert.equal((await f.connector.view()).grant, null);
  f.permissions.event = 'granted';
  const view = await f.request({action: 'request', capability: 'event', revision: null});
  assert.equal(view.supported, true);
  assert.ok(view.grant?.enabled.includes('event'));
  assert.equal(view.permissions.event, 'granted');
});

test('authorized users can list calendar events and reminders', async () => {
  const f = fixture();
  f.permissions.event = 'granted';
  f.permissions.reminder = 'granted';
  await f.request({action: 'request', capability: 'event', revision: null});
  await f.request({action: 'request', capability: 'reminder', revision: f.connector.grant()!.revision});
  await f.request({action: 'scope', scope, revision: f.connector.grant()!.revision});
  const revision = f.connector.grant()!.revision;
  const events = await f.connector.member({
    id: randomUUID(), revision, scope, command: {action: 'events', start, end},
  }, new AbortController().signal, async () => {});
  const reminders = await f.connector.member({
    id: randomUUID(), revision, scope, command: {action: 'reminders'},
  }, new AbortController().signal, async () => {});
  assert.deepEqual(events, {items: [{id: 'evt-1', title: '已有会议', start, end, calendar: '工作'}], hasMore: false});
  assert.deepEqual(reminders, {items: [{id: 'rem-1', title: '已有提醒', due: end, calendar: '提醒事项'}], hasMore: false});
});

test('writes review the exact fields and are not committed when declined', async () => {
  const f = fixture();
  f.permissions.event = 'granted';
  await f.request({action: 'request', capability: 'event', revision: null});
  await f.request({action: 'scope', scope, revision: f.connector.grant()!.revision});
  const revision = f.connector.grant()!.revision;
  let reviewed: Review | undefined;
  f.approve(async review => {
    reviewed = review;
    return false;
  });
  await assert.rejects(f.connector.member({
    id: randomUUID(), revision, scope, command: {action: 'write', content: eventContent},
  }, new AbortController().signal, async () => {}), /mac_personal_declined/);
  assert.deepEqual(reviewed, {
    calendar: '工作', calendarId: 'cal-1', id: null, version: null, content: eventContent,
  });
  assert.equal(f.writes.length, 0);
  assert.equal(f.calls.some(call => call.operation === 'commit'), false);
  f.approve(async () => true);
  const written = await f.connector.member({
    id: randomUUID(), revision, scope, command: {action: 'write', content: eventContent},
  }, new AbortController().signal, async () => {});
  assert.deepEqual(written, {id: 'evt-new', version: 'b'.repeat(64)});
  assert.equal(f.writes.length, 1);
});

test('places can be queried and written onto an event only after approval', async () => {
  const f = fixture();
  f.permissions.event = 'granted';
  f.permissions.location = 'granted';
  await f.request({action: 'request', capability: 'event', revision: null});
  await f.request({action: 'request', capability: 'location', revision: f.connector.grant()!.revision});
  await f.request({action: 'scope', scope, revision: f.connector.grant()!.revision});
  const revision = f.connector.grant()!.revision;
  const places = await f.connector.member({
    id: randomUUID(), revision, scope, command: {action: 'places', query: '苹果园区'},
  }, new AbortController().signal, async () => {});
  assert.deepEqual(places, [{name: '苹果园区', address: '苹果园区，库比蒂诺'}]);
  f.approve(async review => {
    assert.equal(review.content.location, '苹果园区，库比蒂诺');
    return false;
  });
  await assert.rejects(f.connector.member({
    id: randomUUID(), revision, scope, command: {action: 'write', content: eventWithPlace},
  }, new AbortController().signal, async () => {}), /mac_personal_declined/);
  assert.equal(f.writes.length, 0);
  f.approve(async () => true);
  await f.connector.member({
    id: randomUUID(), revision, scope, command: {action: 'write', content: eventWithPlace},
  }, new AbortController().signal, async () => {});
  assert.equal(f.writes.length, 1);
});

test('revoking a capability or system permission stops reads and writes', async () => {
  const f = fixture();
  f.permissions.event = 'granted';
  await f.request({action: 'request', capability: 'event', revision: null});
  await f.request({action: 'scope', scope, revision: f.connector.grant()!.revision});
  const revision = f.connector.grant()!.revision;
  const command = {action: 'events' as const, start, end};
  await f.connector.member({id: randomUUID(), revision, scope, command}, new AbortController().signal, async () => {});
  await f.request({action: 'disconnect', capability: 'event', revision});
  assert.equal(f.connector.grant(), undefined);
  await assert.rejects(f.connector.member({
    id: randomUUID(), revision, scope, command,
  }, new AbortController().signal, async () => {}), /mac_personal_disconnected/);
  f.permissions.event = 'granted';
  await f.request({action: 'request', capability: 'event', revision: null});
  await f.request({action: 'scope', scope, revision: f.connector.grant()!.revision});
  const next = f.connector.grant()!.revision;
  f.permissions.event = 'denied';
  const view = await f.connector.view();
  assert.equal(view.grant, null);
  assert.equal(view.permissions.event, 'denied');
  await assert.rejects(f.connector.member({
    id: randomUUID(), revision: next, scope, command,
  }, new AbortController().signal, async () => {}), /mac_personal_disconnected/);
});

test('the host claims one command for the exact member and private conversation', async () => {
  const f = fixture();
  const host = new MacPersonalMember(true);
  f.permissions.event = 'granted';
  await f.request({action: 'request', capability: 'event', revision: null});
  await f.request({action: 'scope', scope, revision: f.connector.grant()!.revision});
  const grant = f.connector.grant()!;
  host.exchange({version: 1, action: 'poll', grant});
  const tools = host.tools(scope, new AbortController().signal, async () => {});
  assert.equal(host.tools({botId: 'other', roomId: scope.roomId}, new AbortController().signal, async () => {}).length, 0);
  const events = tools.find(tool => tool.definition.name === 'mac_personal_events')!;
  const reading = events.execute({start, end});
  await setImmediate();
  const request = (await host.exchange({version: 1, action: 'poll', grant})).request;
  assert.ok(request);
  assert.deepEqual(await host.exchange({version: 1, action: 'poll', grant}), {});
  const value = await f.connector.member(request, new AbortController().signal, async () => {});
  await host.exchange({version: 1, action: 'finish', id: request.id, result: {ok: true, value}});
  assert.deepEqual(JSON.parse(await reading), {ok: true, value});
  host.close();
});
