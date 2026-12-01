import {randomUUID} from 'node:crypto';
import {KTeamError} from '../errors.js';
import {
  controlSchema, permission, requestSchema, reviewSchema, macPersonalSupported,
  type Capability, type Command, type Grant, type MacPersonalCode, type Review,
} from './mac-personal-contract.js';

export type NativeCall = (
  operation: 'status' | 'request' | 'run' | 'prepare' | 'commit',
  input: {capability: Capability; command?: Command; target?: Omit<Review, 'content'>},
  signal?: AbortSignal,
) => Promise<unknown>;
interface Options {
  platform: string;
  arch: string;
  native: NativeCall;
  load(): Grant | undefined;
  save(grant: Grant | undefined): void;
  approve(review: Review, signal: AbortSignal): Promise<boolean>;
}
const fail = (code: MacPersonalCode): never => {throw new KTeamError(code);};
const capabilities = ['event', 'reminder', 'location'] as const;
export class MacPersonalConnector {
  readonly supported: boolean;
  private active?: AbortController;
  constructor(private readonly options: Options) {
    this.supported = macPersonalSupported(options.platform, options.arch);
  }
  private requirePlatform() {
    if (!this.supported) fail('mac_personal_unsupported');
  }
  private operation<T>(run: (signal: AbortSignal) => Promise<T>) {
    if (this.active) fail('mac_personal_busy');
    const controller = new AbortController();
    this.active = controller;
    return run(controller.signal).finally(() => {this.active = undefined;});
  }
  cancel() {this.active?.abort(new KTeamError('mac_personal_cancelled'));}
  grant() {return this.supported ? this.options.load() : undefined;}
  private save(enabled: Capability[], scope: Grant['scope']) {
    this.options.save(enabled.length ? {enabled, scope, revision: randomUUID()} : undefined);
  }
  private async status(cap: Capability, signal?: AbortSignal) {
    const state = permission.parse(await this.options.native('status', {capability: cap}, signal));
    const grant = this.grant();
    if (state !== 'granted' && grant?.enabled.includes(cap)) {
      this.save(grant.enabled.filter(value => value !== cap), grant.scope);
      this.cancel();
    }
    return state;
  }
  async view() {
    if (!this.supported) return {supported: false, grant: null, permissions: {}};
    const permissions: Partial<Record<Capability, string>> = {};
    for (const cap of capabilities) permissions[cap] = await this.status(cap);
    return {supported: true, grant: this.grant() ?? null, permissions};
  }
  async control(raw: unknown, source: 'user' | 'agent') {
    this.requirePlatform();
    if (source !== 'user') fail('mac_personal_disconnected');
    const parsed = controlSchema.safeParse(raw);
    if (!parsed.success) throw new KTeamError('mac_personal_invalid');
    const input = parsed.data;
    const grant = this.grant();
    if (input.revision !== (grant?.revision ?? null)) fail('mac_personal_changed');
    if (input.action === 'disconnect' || input.action === 'scope') {
      this.cancel();
      this.save(input.action === 'disconnect' ? grant?.enabled.filter(cap => cap !== input.capability) ?? [] :
        grant?.enabled ?? [], input.action === 'scope' ? input.scope : grant?.scope ?? null);
      return this.view();
    }
    return this.operation(async signal => {
      const cap = input.capability;
      await this.options.native('request', {capability: cap}, signal);
      const state = await this.status(cap, signal);
      if (state !== 'granted') fail('mac_personal_denied');
      signal.throwIfAborted();
      this.save([...new Set([...(grant?.enabled ?? []), cap])], grant?.scope ?? null);
      return this.view();
    });
  }
  async member(raw: unknown, hostSignal: AbortSignal, guard: () => Promise<void>) {
    this.requirePlatform();
    const parsed = requestSchema.safeParse(raw);
    if (!parsed.success) throw new KTeamError('mac_personal_invalid');
    const {scope, revision, command} = parsed.data;
    const cap = command.action === 'events' ? 'event' : command.action === 'reminders' ? 'reminder' :
      command.action === 'places' ? 'location' : command.action === 'write' ? command.content.kind : command.kind;
    const required: Capability[] = [cap];
    if (command.action === 'write' && command.content.location) required.push('location');
    if (command.action === 'events' || (command.action === 'write' && command.content.kind === 'event')) {
      const dates = command.action === 'events' ? command : command.content;
      if ('start' in dates) {
        const duration = Date.parse(dates.end) - Date.parse(dates.start);
        if (!(duration > 0) || (command.action === 'events' && duration > 31 * 86400000)) fail('mac_personal_invalid');
      }
    }
    return this.operation(async localSignal => {
      const signal = AbortSignal.any([localSignal, hostSignal]);
      const current = () => {
        signal.throwIfAborted();
        const grant = this.grant();
        if (grant?.revision !== revision || grant.scope?.roomId !== scope.roomId ||
            grant.scope.botId !== scope.botId || required.some(capability => !grant.enabled.includes(capability))) {
          fail('mac_personal_disconnected');
        }
      };
      const check = async () => {
        current();
        await guard();
        for (const capability of required) {
          if (await this.status(capability, signal) !== 'granted') fail('mac_personal_denied');
        }
        current();
      };
      try {
        await check();
        if (command.action !== 'write') {
          const result = await this.options.native('run', {capability: cap, command}, signal);
          await check();
          return result;
        }
        if (Boolean(command.id) !== Boolean(command.expectedVersion)) fail('mac_personal_invalid');
        const target = reviewSchema.parse(await this.options.native('prepare', {capability: cap, command}, signal));
        if (target.id !== (command.id ?? null) || target.version !== (command.expectedVersion ?? null)) fail('mac_personal_changed');
        current();
        if (!await this.options.approve({...target, content: command.content}, signal)) {
          signal.throwIfAborted();
          fail('mac_personal_declined');
        }
        await check();
        current();
        return await this.options.native('commit', {capability: cap, command, target}, signal);
      } catch (error) {
        if ((error as {code?: string}).code === 'mac_personal_denied' && this.grant()?.revision === revision) {
          for (const capability of required) await this.status(capability).catch(() => {});
        }
        throw error;
      }
    });
  }
}
