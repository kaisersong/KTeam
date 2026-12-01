import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {mkdtempSync, realpathSync, rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {test} from 'node:test';
import {hostRequest} from '../src/service/client.js';
import {initConfig} from '../src/service/config.js';
import {startHost} from '../src/service/server.js';

test('GitHub member bridge requires the authenticated desktop client and rejects extra fields', async () => {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'kteam-github-host-')));
  const upstream = {brokerUrl: 'http://127.0.0.1:1', kswarmUrl: 'http://127.0.0.1:1'};
  let host: Awaited<ReturnType<typeof startHost>> | undefined;
  const route = '/v1/app/github-member/bridge';
  const grant = {memberId: 'test-member', repository: 'example/project', revision: randomUUID()};
  try {
    initConfig(root, {version: 1, ...upstream});
    host = await startHost({root, upstream});
    await assert.rejects(hostRequest(root, 'kteam-companion', route, {grant}), /app_settings_forbidden/);
    await assert.rejects(hostRequest(root, 'kteam-main', route, {grant, requestSource: 'user'}), /github_invalid_input/);
    await assert.rejects(hostRequest(root, 'kteam-main', route, {grant: {...grant, token: 'fixture-token'}}), /github_invalid_input/);
    assert.deepEqual(await hostRequest(root, 'kteam-main', route, {grant}), {});
    assert.deepEqual(await hostRequest(root, 'kteam-main', route, {grant: null}), {});
  } finally {
    await host?.close();
    rmSync(root, {recursive: true, force: true});
  }
});
