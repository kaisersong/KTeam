import {execFile} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {readFileSync, renameSync, rmSync, writeFileSync} from 'node:fs';
import {join} from 'node:path';
import type {BrowserWindow} from 'electron';
import {KTeamError} from '../src/errors.js';
import {MacPersonalConnector, type NativeCall} from '../src/service/mac-personal-connector.js';
import {grantSchema, macPersonalCode, macPersonalVersion, requestSchema} from '../src/service/mac-personal-contract.js';
import {approveMacPersonal} from './mac-personal-approval.js';

export function macPersonalDesktop(root: string, owner: () => BrowserWindow | undefined) {
  const file = join(root, 'mac-personal-connection.json');
  const helper = join(process.resourcesPath, '..', 'Helpers', 'KTeam Mac Connector.app', 'Contents', 'MacOS', 'KTeamMacConnector');
  const native: NativeCall = async (operation, input, signal) => {
    signal?.throwIfAborted();
    return new Promise((resolve, reject) => {
      const child = execFile(helper, [], {
        signal, timeout: operation === 'request' ? 100000 : 25000,
        maxBuffer: 384 * 1024, killSignal: 'SIGKILL',
      }, (error, stdout) => {
        try {
          if (error) throw new Error('native_error');
          const reply = JSON.parse(stdout);
          if (reply.version !== macPersonalVersion) throw new Error('native_version');
          if (typeof reply.error === 'string') {
            reject(new KTeamError(macPersonalCode({code: reply.error})));
          } else if (Object.hasOwn(reply, 'result')) resolve(reply.result);
          else throw new Error('native_response');
        } catch {
          reject(new KTeamError(operation === 'commit' ? 'mac_personal_write_unknown' :
            signal?.aborted ? 'mac_personal_cancelled' : 'mac_personal_unavailable'));
        }
      });
      child.stdin?.on('error', () => {});
      child.stdin?.end(JSON.stringify({version: macPersonalVersion, operation, ...input}));
    });
  };
  const connector = new MacPersonalConnector({
    platform: process.platform, arch: process.arch, native,
    load() {
      try {return grantSchema.parse(JSON.parse(readFileSync(file, 'utf8')));}
      catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
        throw new KTeamError('mac_personal_unavailable');
      }
    },
    save(value) {
      if (!value) {rmSync(file, {force: true}); return;}
      const temporary = file + '.' + randomUUID();
      try {
        writeFileSync(temporary, JSON.stringify(value), {flag: 'wx', mode: 0o600});
        renameSync(temporary, file);
      } finally {
        rmSync(temporary, {force: true});
      }
    },
    approve: (review, signal) => approveMacPersonal(owner(), review, signal),
  });
  return connector;
}

export function startMacPersonalMemberBridge(
  connector: MacPersonalConnector,
  available: () => boolean,
  exchange: (input: unknown) => Promise<any>,
) {
  if (!connector.supported) return () => {};
  const lifecycle = new AbortController();
  const send = (input: object) => exchange({version: macPersonalVersion, ...input});
  let active = false;
  let advertised = false;
  async function poll() {
    if (lifecycle.signal.aborted) return;
    try {
      const grant = available() ? connector.grant() : undefined;
      if (!grant && !advertised) return;
      advertised = !!grant;
      const reply = await send({action: 'poll', grant: grant ?? null});
      if (!reply.request || active || lifecycle.signal.aborted) return;
      const request = requestSchema.parse(reply.request);
      active = true;
      void run(request).finally(() => {active = false;});
    } catch {
      // Contents and native errors stay out of application logs.
    } finally {
      if (!lifecycle.signal.aborted) setTimeout(poll, 750).unref();
    }
  }
  async function run(request: ReturnType<typeof requestSchema.parse>) {
    const signal = AbortSignal.any([lifecycle.signal, AbortSignal.timeout(170000)]);
    const guard = async () => {
      signal.throwIfAborted();
      if (!available()) throw new KTeamError('mac_personal_cancelled');
      await send({action: 'check', id: request.id});
    };
    try {
      let result;
      try {
        result = {ok: true, value: await connector.member(request, signal, guard)};
      } catch (error) {
        result = {ok: false, code: macPersonalCode(error)};
      }
      await send({action: 'finish', id: request.id, result});
    } catch {
      // A lost receipt never causes the request to be delivered again.
    }
  }
  void poll();
  return () => {lifecycle.abort(); connector.cancel();};
}
